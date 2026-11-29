import { fork, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  ExecutionError, FileError, err, ok,
  type BinaryReader, type DirReader, type ExecutionEnv, type Result,
  type ShellExecOptions, type ShellOutputInfo, type TextLineReader,
} from "@earendil-works/pi-durable/env";

type OpenOperation = "openBinaryReader" | "openTextLineReader" | "openDirReader";
type FileOperation = Exclude<keyof ExecutionEnv,
  "id" | "cwd" | "exec" | "cleanup" | "watch" | "listFiles" | OpenOperation>;
export type Invocation =
  | { op: FileOperation | OpenOperation | "exec"; args: unknown[] }
  | { handle: number; method: "info" | "read" | "scanLines" | "readLine" | "next" | "close"; args: unknown[] };
export type WorkerRequest =
  | { kind: "call"; id: number; cwd: string; invocation: Invocation; aborted: boolean }
  | { kind: "cancel"; id: number }
  | { kind: "shutdown" };
export type WireError =
  | { kind: "file"; code: FileError["code"]; message: string; path?: string }
  | { kind: "execution"; code: ExecutionError["code"]; message: string; spillPath?: string };
export type WorkerResponse =
  | { kind: "result"; id: number; result: Result<unknown, WireError> }
  | { kind: "output"; id: number; text: string; info: ShellOutputInfo };

type Pending = {
  finish: (result: Result<unknown, FileError | ExecutionError>) => void;
  execution: boolean;
  context: Context;
  onOutput?: ShellExecOptions["onOutput"];
  callbackError?: ExecutionError;
};

/**
 * One credential-free helper per prepared cwd. The application must prepare cwd,
 * cwd/../.home and cwd/../.tmp, accessible to the helper identity, before env().
 * Production uses uid/gid 65532; explicit overrides are for unprivileged tests.
 * Await release(cwd) before deleting a completed review's workspace. Neither
 * cleanup, release nor close deletes workspaces, homes, temp files, or spill files.
 */
export class EnvironmentPool {
  private readonly environments = new Map<string, HelperEnvironment>();
  private closing?: Promise<void>;

  constructor(private readonly identity: { uid?: number; gid?: number } = {}) {
    if ((identity.uid === undefined && process.getuid?.() === 65532) ||
        (identity.gid === undefined && process.getgid?.() === 65532)) {
      throw new Error("The service must run under a different identity from review helpers");
    }
  }

  env(cwd: string): ExecutionEnv {
    if (this.closing) throw new Error("Environment pool is closed");
    const path = resolve(cwd);
    let environment = this.environments.get(path);
    if (!environment) {
      environment = new HelperEnvironment(path, this.identity);
      this.environments.set(path, environment);
    }
    return environment;
  }

  /** Stop using this cwd while releasing it; subsequent env(cwd) starts a new helper. */
  async release(cwd: string): Promise<void> {
    const path = resolve(cwd);
    const environment = this.environments.get(path);
    if (!environment) return;
    await environment.cleanup(BACKGROUND_CONTEXT);
    if (this.environments.get(path) === environment) this.environments.delete(path);
  }

  close(): Promise<void> {
    return this.closing ??= Promise.all(
      [...this.environments.values()].map((environment) => environment.cleanup(BACKGROUND_CONTEXT)),
    ).then(() => { this.environments.clear(); });
  }
}

class HelperEnvironment implements ExecutionEnv {
  readonly id = "wormtamer:local";
  private readonly child: ChildProcess;
  private readonly exited: Promise<void>;
  private readonly pending = new Map<number, Pending>();
  private sequence = 0;
  private stopped = false;
  private closing?: Promise<void>;

  constructor(public cwd: string, identity: { uid?: number; gid?: number }) {
    this.child = fork(new URL("./environment-worker.js", import.meta.url), [], {
      cwd,
      uid: identity.uid ?? 65532,
      gid: identity.gid ?? 65532,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: resolve(cwd, "..", ".home"),
        TMPDIR: resolve(cwd, "..", ".tmp"),
        LANG: "C.UTF-8",
      },
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
    });
    this.exited = new Promise((done) => {
      this.child.once("close", () => {
        this.fail("Environment helper exited");
        done();
      });
    });
    this.child.on("error", () => this.fail("Environment helper failed"));
    this.child.on("disconnect", () => this.fail("Environment helper disconnected"));
    this.child.on("message", (message: WorkerResponse) => this.receive(message));
  }

  private fail(message: string): void {
    this.stopped = true;
    for (const call of this.pending.values()) {
      call.finish(err(call.execution
        ? new ExecutionError("unknown", message)
        : new FileError("unknown", message)));
    }
    this.pending.clear();
  }

  private send(message: WorkerRequest): void {
    if (!this.child.connected) {
      this.fail("Environment helper disconnected");
      return;
    }
    this.child.send(message, (error) => {
      if (error) this.fail("Environment helper IPC failed");
    });
  }

  private receive(message: WorkerResponse): void {
    const call = this.pending.get(message.id);
    if (!call) return;
    if (message.kind === "output") {
      if (call.callbackError) return;
      try {
        call.onOutput?.(message.text, call.context, message.info);
      } catch (error) {
        call.callbackError = new ExecutionError("callback_error", error instanceof Error ? error.message : String(error));
        this.send({ kind: "cancel", id: message.id });
      }
      return;
    }
    this.pending.delete(message.id);
    if (call.callbackError) {
      call.finish(err(call.callbackError));
    } else if (message.result.ok) {
      call.finish(message.result);
    } else {
      const wire = message.result.error;
      const error = wire.kind === "file"
        ? new FileError(wire.code, wire.message, wire.path)
        : Object.assign(new ExecutionError(wire.code, wire.message), { spillPath: wire.spillPath });
      call.finish(err(error));
    }
  }

  private request<T, E extends FileError | ExecutionError = FileError>(
    invocation: Invocation, context: Context, onOutput?: ShellExecOptions["onOutput"],
  ): Promise<Result<T, E>> {
    const execution = "op" in invocation && invocation.op === "exec";
    if (this.stopped || this.closing) {
      return Promise.resolve(err((execution
        ? new ExecutionError("unknown", "Environment is closed")
        : new FileError("unknown", "Environment is closed")) as E));
    }
    const id = ++this.sequence;
    return new Promise<Result<unknown, FileError | ExecutionError>>((finish) => {
      const abort = () => this.send({ kind: "cancel", id });
      this.pending.set(id, {
        execution, context, onOutput,
        finish: (result) => {
          context.abortSignal?.removeEventListener("abort", abort);
          finish(result);
        },
      });
      context.abortSignal?.addEventListener("abort", abort, { once: true });
      this.send({ kind: "call", id, cwd: this.cwd, invocation, aborted: context.abortSignal?.aborted ?? false });
    }) as Promise<Result<T, E>>;
  }

  private forward<K extends FileOperation>(op: K): ExecutionEnv[K] {
    return ((...args: unknown[]) => {
      const context = args.pop() as Context;
      return this.request({ op, args }, context);
    }) as ExecutionEnv[K];
  }

  absolutePath = this.forward("absolutePath");
  joinPath = this.forward("joinPath");
  readTextFile = this.forward("readTextFile");
  readTextLines = this.forward("readTextLines");
  readBinaryFile = this.forward("readBinaryFile");
  writeFile = this.forward("writeFile");
  appendFile = this.forward("appendFile");
  truncateFile = this.forward("truncateFile");
  flushFile = this.forward("flushFile");
  renameFile = this.forward("renameFile");
  fileInfo = this.forward("fileInfo");
  listDir = this.forward("listDir");
  canonicalPath = this.forward("canonicalPath");
  exists = this.forward("exists");
  createDir = this.forward("createDir");
  remove = this.forward("remove");
  createTempDir = this.forward("createTempDir");
  createTempFile = this.forward("createTempFile");

  openBinaryReader: ExecutionEnv["openBinaryReader"] = async (path, options, context) => {
    const result = await this.request<number>({ op: "openBinaryReader", args: [path, options] }, context);
    if (!result.ok) return result;
    const handle = result.value;
    return ok<BinaryReader, FileError>({
      info: (ctx) => this.request({ handle, method: "info", args: [] }, ctx),
      read: (offset, length, ctx) => this.request({ handle, method: "read", args: [offset, length] }, ctx),
      scanLines: (options, ctx) => this.request({ handle, method: "scanLines", args: [options] }, ctx),
      close: this.closeHandle(handle),
    });
  };

  openTextLineReader: ExecutionEnv["openTextLineReader"] = async (path, context) => {
    const result = await this.request<number>({ op: "openTextLineReader", args: [path] }, context);
    if (!result.ok) return result;
    const handle = result.value;
    return ok<TextLineReader, FileError>({
      readLine: (ctx) => this.request({ handle, method: "readLine", args: [] }, ctx),
      close: this.closeHandle(handle),
    });
  };

  openDirReader: ExecutionEnv["openDirReader"] = async (path, context) => {
    const result = await this.request<number>({ op: "openDirReader", args: [path] }, context);
    if (!result.ok) return result;
    const handle = result.value;
    return ok<DirReader, FileError>({
      next: (maxEntries, ctx) => this.request({ handle, method: "next", args: [maxEntries] }, ctx),
      close: this.closeHandle(handle),
    });
  };

  private closeHandle(handle: number): (context: Context) => Promise<void> {
    return async (context) => {
      if (!this.stopped && !this.closing) {
        const result = await this.request({ handle, method: "close", args: [] }, context);
        if (!result.ok && !this.stopped && !this.closing) throw result.error;
      }
    };
  }

  exec: ExecutionEnv["exec"] = (command, options, context) => {
    const { onOutput, ...portable } = options ?? {};
    return this.request({ op: "exec", args: [command, portable] }, context, onOutput);
  };

  // Not used by the review tools; no watcher protocol is needed.
  watch: ExecutionEnv["watch"] = async () => err(new FileError("not_supported", "Review environments do not support watch"));

  cleanup(_context: Context): Promise<void> {
    return this.closing ??= (async () => {
      if (this.child.connected) this.send({ kind: "shutdown" });
      const kill = setTimeout(() => this.child.kill("SIGKILL"), 5_000);
      try {
        await this.exited;
      } finally {
        clearTimeout(kill);
      }
    })();
  }
}
