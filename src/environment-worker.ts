import { BACKGROUND_CONTEXT, withCancel, type Context } from "@earendil-works/chord/context";
import {
  ExecutionError, FileError, err, ok,
  type BinaryReader, type DirReader, type Result, type ShellExecOptions, type TextLineReader,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { Invocation, WireError, WorkerRequest, WorkerResponse } from "./environment.js";

// All filesystem access and shell execution, including temporary/spill files, is
// stock NodeExecutionEnv running under the credential-free helper identity.
const env = new NodeExecutionEnv({ cwd: process.cwd() });
const handles = new Map<number, BinaryReader | TextLineReader | DirReader>();
const calls = new Map<number, { cancel: () => void; done: Promise<void> }>();
let nextHandle = 0;
let closing: Promise<void> | undefined;

function send(message: WorkerResponse): void {
  if (process.connected) process.send?.(message, (error: Error | null) => {
    if (error) void shutdown();
  });
}

function wireError(error: FileError | ExecutionError): WireError {
  return error instanceof ExecutionError
    ? { kind: "execution", code: error.code, message: error.message, spillPath: error.spillPath }
    : { kind: "file", code: error.code, message: error.message, path: error.path };
}

async function invoke(invocation: Invocation, id: number, context: Context): Promise<Result<unknown, FileError | ExecutionError>> {
  if ("handle" in invocation) {
    const handle = handles.get(invocation.handle);
    if (invocation.method === "close") {
      handles.delete(invocation.handle);
      await handle?.close(context);
      return ok(undefined);
    }
    if (!handle) return err(new FileError("invalid", "Reader is closed"));
    // Only public native reader methods cross IPC; file contents are never
    // cached in the parent or substituted for an opened file handle.
    const method = (handle as unknown as Record<string, (...args: unknown[]) => Promise<Result<unknown, FileError>>>)[invocation.method];
    if (!method) return err(new FileError("invalid", "Invalid reader operation"));
    return method.apply(handle, [...invocation.args, context]);
  }

  const { op, args } = invocation;
  switch (op) {
    case "exec": {
      const [command, options] = args as [string | string[], ShellExecOptions];
      return env.exec(command, {
        ...options,
        onOutput: (text, _context, info) => send({ kind: "output", id, text, info }),
      }, context);
    }
    case "openBinaryReader":
    case "openTextLineReader":
    case "openDirReader": {
      const method = env[op] as (...args: unknown[]) => Promise<Result<BinaryReader | TextLineReader | DirReader, FileError>>;
      const opened = await method.apply(env, [...args, context]);
      if (!opened.ok) return opened;
      const handle = ++nextHandle;
      handles.set(handle, opened.value);
      return ok(handle);
    }
    default: {
      const method = env[op] as (...args: unknown[]) => Promise<Result<unknown, FileError>>;
      return method.apply(env, [...args, context]);
    }
  }
}

function shutdown(): Promise<void> {
  return closing ??= (async () => {
    for (const call of calls.values()) call.cancel();
    await env.cleanup(BACKGROUND_CONTEXT);
    // In-flight opens can still acquire handles; wait before closing the set.
    await Promise.allSettled([...calls.values()].map((call) => call.done));
    await Promise.allSettled([...handles.values()].map((handle) => handle.close(BACKGROUND_CONTEXT)));
    handles.clear();
    await env.cleanup(BACKGROUND_CONTEXT);
    if (process.connected) process.disconnect?.();
  })();
}

process.on("message", (message: WorkerRequest) => {
  if (message.kind === "shutdown") {
    void shutdown();
    return;
  }
  if (message.kind === "cancel") {
    calls.get(message.id)?.cancel();
    return;
  }
  if (closing) return;
  const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
  if (message.aborted) cancel();
  env.cwd = message.cwd;
  const done = (async () => {
    let result: Result<unknown, FileError | ExecutionError>;
    try {
      result = await invoke(message.invocation, message.id, context);
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : String(cause);
      result = err("op" in message.invocation && message.invocation.op === "exec"
        ? new ExecutionError("unknown", text)
        : new FileError("unknown", text));
    }
    send({ kind: "result", id: message.id, result: result.ok ? result : err(wireError(result.error)) });
    calls.delete(message.id);
  })();
  calls.set(message.id, { cancel, done });
});
process.on("disconnect", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });
