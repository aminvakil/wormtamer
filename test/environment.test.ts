import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context, withCancel } from "@earendil-works/chord/context";
import { OutputBuffer } from "@earendil-works/chord/output";
import type { ToolDiagnostic, ToolExecutionApi } from "@earendil-works/pi-durable";
import { ExecutionError, FileError, getOrThrow, type ExecutionEnv, type Result } from "@earendil-works/pi-durable/env";
import { createBashTool, createReadTool } from "@earendil-works/pi-durable/tools";
import { EnvironmentPool } from "../src/environment.js";

// Local tests never request an identity change. Production uid/gid isolation
// (including service-private files and /proc) requires the Docker CI smoke test.
const identity = { uid: process.getuid!(), gid: process.getgid!() };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "wormtamer-env-"));
  const cwd = join(root, "repo");
  await Promise.all([cwd, join(root, ".home"), join(root, ".tmp")].map((path) => mkdir(path)));
  const pool = new EnvironmentPool(identity);
  t.after(async () => {
    await pool.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, cwd, pool, env: pool.env(cwd) };
}

function errorCode<T>(result: Result<T, FileError | ExecutionError>, code: string) {
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.error instanceof FileError || result.error instanceof ExecutionError);
    assert.equal(result.error.code, code);
  }
}

// Public direct execute(): only supply the API the stock tools use. Keep output
// with Chord's real buffer rather than implementing truncation in the adapter.
function toolApi(env: ExecutionEnv) {
  const buffer = new OutputBuffer({ maxBytes: 50 * 1024, maxLines: 2000, retain: "tail" });
  const diagnostics: ToolDiagnostic[] = [];
  const api = {
    env,
    agent: async () => ({ thinkingLevel: "off", extensions: [], tools: [], callable: [], deferred: [], sections: [] }),
    output: (chunk, skipped) => { buffer.push(chunk, skipped); },
    retainedOutput: () => {
      const result = buffer.snapshot();
      return { text: result.text, truncated: result.droppedBytes > 0 || result.droppedLines > 0 };
    },
    diagnostic: (diagnostic) => { diagnostics.push(diagnostic); },
  } satisfies Partial<ToolExecutionApi>;
  return { api: api as unknown as ToolExecutionApi, diagnostics };
}

async function execText(env: ExecutionEnv, command: string | string[]) {
  let text = "";
  const result = getOrThrow(await env.exec(command, { onOutput: (chunk) => { text += chunk; } }, context));
  return { ...result, text };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function assertExited(pid: number) {
  assert.throws(() => process.kill(pid, 0), (error: NodeJS.ErrnoException) => error.code === "ESRCH");
}

test("reuses helpers with a clean environment and preserves workspaces across pool restarts", { timeout: 15_000 }, async (t) => {
  const previous = process.env.WORMTAMER_TEST_CREDENTIAL;
  const previousOptions = process.env.NODE_OPTIONS;
  process.env.WORMTAMER_TEST_CREDENTIAL = "not-a-real-service-secret";
  process.env.NODE_OPTIONS = "--require=/must-not-be-inherited.cjs";
  t.after(() => {
    if (previous === undefined) delete process.env.WORMTAMER_TEST_CREDENTIAL;
    else process.env.WORMTAMER_TEST_CREDENTIAL = previous;
    if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousOptions;
  });
  const { root, cwd, pool, env } = await fixture(t);
  assert.equal(pool.env(join(cwd, ".")), env);
  const { text } = await execText(env, [process.execPath, "-e", "console.log(JSON.stringify({env:process.env,uid:process.getuid(),gid:process.getgid(),helper:process.ppid}))"]);
  const child = JSON.parse(text);
  assert.deepEqual(child.env, {
    PATH: "/usr/local/bin:/usr/bin:/bin", HOME: join(root, ".home"), TMPDIR: join(root, ".tmp"), LANG: "C.UTF-8",
  });
  assert.equal(child.uid, identity.uid);
  assert.equal(child.gid, identity.gid);
  assert.notEqual(child.helper, process.pid);
  getOrThrow(await env.writeFile("retained", "workspace", context));
  const temporary = getOrThrow(await env.createTempFile({ prefix: "retained-" }, context));
  assert.ok(temporary.startsWith(join(root, ".tmp") + "/"));
  getOrThrow(await env.writeFile(temporary, "temp", context));
  getOrThrow(await env.writeFile(join(root, ".home", "retained"), "home", context));
  const otherCwd = join(root, "other");
  await mkdir(otherCwd);
  const other = pool.env(otherCwd);
  assert.notEqual(other, env);
  const otherHelper = Number((await execText(other, [process.execPath, "-p", "process.ppid"])).text);
  await pool.close();
  await pool.close();
  assertExited(child.helper);
  assertExited(otherHelper);
  assert.throws(() => pool.env(cwd), /closed/);
  const restarted = new EnvironmentPool(identity);
  try {
    const reopened = restarted.env(cwd);
    assert.equal(getOrThrow(await reopened.readTextFile("retained", context)), "workspace");
    assert.equal(getOrThrow(await reopened.readTextFile(temporary, context)), "temp");
    assert.equal(getOrThrow(await reopened.readTextFile(join(root, ".home", "retained"), context)), "home");
  } finally {
    await restarted.close();
  }
});

test("release closes and evicts only the finished review helper without deleting its workspace", { timeout: 10_000 }, async (t) => {
  const { root, cwd, pool, env } = await fixture(t);
  getOrThrow(await env.writeFile("retained", "review files", context));
  const pid = Number((await execText(env, [process.execPath, "-p", "process.ppid"])).text);
  const otherCwd = join(root, "other");
  await mkdir(otherCwd);
  const other = pool.env(otherCwd);
  await Promise.all([pool.release(cwd), pool.release(join(cwd, "."))]);
  assertExited(pid);
  await pool.release(cwd);
  errorCode(await env.readTextFile("retained", context), "unknown");
  assert.equal(pool.env(otherCwd), other);
  assert.equal((await execText(other, "printf still-running")).text, "still-running");
  const reopened = pool.env(cwd);
  assert.notEqual(reopened, env);
  assert.equal(getOrThrow(await reopened.readTextFile("retained", context)), "review files");
});

test("helper startup failure settles requests and allows cleanup", { timeout: 10_000 }, async (t) => {
  const { root, pool } = await fixture(t);
  const unavailable = pool.env(join(root, "missing-cwd"));
  const read = unavailable.readTextFile("file", context);
  const exec = unavailable.exec("true", undefined, context);
  errorCode(await read, "unknown");
  errorCode(await exec, "unknown");
  await pool.close();
});

test("native readers retain opened files, bounded reads, line scans, and directory pages", { timeout: 10_000 }, async (t) => {
  const { env } = await fixture(t);
  getOrThrow(await env.writeFile("source", new TextEncoder().encode("one\n😀\nlast"), context));
  const reader = getOrThrow(await env.openBinaryReader("source", undefined, context));
  getOrThrow(await env.renameFile("source", "original", context));
  getOrThrow(await env.writeFile("source", "replacement", context));
  assert.equal(getOrThrow(await reader.info(context)).size, 13);
  const bytes = getOrThrow(await reader.read(4, 4, context));
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(bytes), "😀");
  assert.deepEqual(getOrThrow(await reader.scanLines({ startLine: 1, endLine: 2 }, context)), {
    newlines: 2, start: 4, end: 8, firstLineEnd: 8, lastLineStart: 4, selectedBytes: 4, firstLineBytes: 4,
  });
  errorCode(await reader.read(-1, 1, context), "invalid");
  await reader.close(context);
  await reader.close(context);
  errorCode(await reader.info(context), "invalid");
  const lines = getOrThrow(await env.openTextLineReader("original", context));
  assert.deepEqual(getOrThrow(await lines.readLine(context)), { text: "one", terminated: true });
  assert.deepEqual(getOrThrow(await lines.readLine(context)), { text: "😀", terminated: true });
  assert.deepEqual(getOrThrow(await lines.readLine(context)), { text: "last", terminated: false });
  assert.equal(getOrThrow(await lines.readLine(context)), undefined);
  await lines.close(context);
  const directory = getOrThrow(await env.openDirReader(".", context));
  const names: string[] = [];
  for (;;) {
    const page = getOrThrow(await directory.next(1, context));
    assert.ok(page.entries.length <= 1);
    names.push(...page.entries.map((entry) => entry.name));
    if (page.done) break;
  }
  assert.deepEqual(names.sort(), ["original", "source"]);
  await directory.close(context);
});

test("stock read supports absolute paths, images, offsets and its own truncation", { timeout: 10_000 }, async (t) => {
  const { root, env } = await fixture(t);
  const tool = createReadTool();
  const { api } = toolApi(env);
  const outside = join(root, "outside.txt");
  await writeFile(outside, Array.from({ length: 2100 }, (_, i) => `line-${i + 1}`).join("\n"));
  const whole = await tool.execute({ path: outside }, api, context);
  assert.equal(whole.structuredOutput, Array.from({ length: 2000 }, (_, i) => `line-${i + 1}`).join("\n"));
  assert.ok(whole.diagnostics?.some((diagnostic) => diagnostic.code === "truncated"));
  const slice = await tool.execute({ path: outside, offset: 2050, limit: 2 }, api, context);
  assert.equal(slice.structuredOutput, "line-2050\nline-2051");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  getOrThrow(await env.writeFile("pixel.png", Buffer.from(png, "base64"), context));
  const image = await tool.execute({ path: "pixel.png" }, api, context);
  assert.deepEqual(image.structuredOutput, { type: "image", mimeType: "image/png", data: png });
});

test("file error codes and OS permissions survive IPC without path confinement", { timeout: 10_000 }, async (t) => {
  const { root, cwd, env } = await fixture(t);
  errorCode(await env.openBinaryReader("missing", undefined, context), "not_found");
  errorCode(await env.openBinaryReader(".", undefined, context), "is_directory");
  await writeFile(join(root, "target"), "outside repository");
  await symlink(join(root, "target"), join(cwd, "link"));
  errorCode(await env.openBinaryReader("link", { noFollow: true }, context), "invalid");
  assert.equal(getOrThrow(await env.readTextFile("link", context)), "outside repository");
  const cancelled = withCancel(context);
  cancelled.cancel();
  errorCode(await env.openBinaryReader("link", undefined, cancelled.context), "aborted");
  if (identity.uid === 0) {
    t.diagnostic("Permission denial needs an unprivileged test identity; Docker CI verifies production uid isolation");
    return;
  }
  const privatePath = join(root, "private");
  await writeFile(privatePath, "private", { mode: 0o000 });
  t.after(() => chmod(privatePath, 0o600).catch(() => undefined));
  const denied = await env.readBinaryFile(privatePath, context);
  errorCode(denied, "permission_denied");
  if (!denied.ok) assert.equal(denied.error.path, privatePath);
  await assert.rejects(createReadTool().execute({ path: privatePath }, toolApi(env).api, context),
    (error: unknown) => error instanceof FileError && error.code === "permission_denied");
});

test("exec streams stdout/stderr before completion and preserves argv and exit status", { timeout: 10_000 }, async (t) => {
  const { env } = await fixture(t);
  const ready = deferred<void>();
  const streams = { stdout: "", stderr: "" };
  let settled = false;
  const running = env.exec("printf ready; while [ ! -e release ]; do sleep 0.01; done; printf problem >&2; exit 7", {
    onOutput: (text, callbackContext, info) => {
      assert.equal(callbackContext, context);
      streams[info.stream] += text;
      if (streams.stdout === "ready") ready.resolve();
    },
  }, context).then((result) => { settled = true; return result; });
  await ready.promise;
  assert.equal(settled, false);
  getOrThrow(await env.writeFile("release", "", context));
  assert.equal(getOrThrow(await running).exitCode, 7);
  assert.deepEqual(streams, { stdout: "ready", stderr: "problem" });
  assert.equal((await execText(env, ["printf", "%s", "literal; $(not a shell)"])).text, "literal; $(not a shell)");
});

test("abort is per call; native timeout, callback failure and shutdown stop running commands", { timeout: 15_000 }, async (t) => {
  const { env, pool } = await fixture(t);
  const cancelled = withCancel(context);
  const ready = deferred<number>();
  const survivorReady = deferred<number>();
  const running = env.exec("echo $$; exec sleep 60", {
    onOutput: (text) => ready.resolve(Number(text.trim())),
  }, cancelled.context);
  const survivor = env.exec("echo $$; while [ ! -e finish ]; do sleep 0.01; done", {
    onOutput: (text) => survivorReady.resolve(Number(text.trim())),
  }, context);
  const [pid, survivorPid] = await Promise.all([ready.promise, survivorReady.promise]);
  cancelled.cancel();
  errorCode(await running, "aborted");
  assertExited(pid);
  assert.doesNotThrow(() => process.kill(survivorPid, 0));
  getOrThrow(await env.writeFile("finish", "", context));
  assert.equal(getOrThrow(await survivor).exitCode, 0);
  errorCode(await env.exec("exec sleep 60", { timeout: 0.05 }, context), "timeout");
  errorCode(await env.exec("printf ready; exec sleep 60", {
    onOutput: () => { throw new Error("consumer failed"); },
  }, context), "callback_error");
  getOrThrow(await env.writeFile("open", "kept", context));
  const reader = getOrThrow(await env.openBinaryReader("open", undefined, context));
  const lineReader = getOrThrow(await env.openTextLineReader("open", context));
  const directory = getOrThrow(await env.openDirReader(".", context));
  const closingReady = deferred<number>();
  const closingCommand = env.exec("echo $$; exec sleep 60", {
    onOutput: (text) => closingReady.resolve(Number(text.trim())),
  }, context);
  const closingPid = await closingReady.promise;
  await pool.close();
  assertExited(closingPid);
  errorCode(await closingCommand, "aborted");
  await Promise.all([reader.close(context), lineReader.close(context), directory.close(context)]);
  errorCode(await reader.info(context), "unknown");
});

test("stock bash retains a tail, spills complete output and reports nonzero exits", { timeout: 15_000 }, async (t) => {
  const { env } = await fixture(t);
  const { api, diagnostics } = toolApi(env);
  const result = await createBashTool().execute({ command: "for ((i=1;i<=2100;i++)); do printf 'line-%s\\n' \"$i\"; done; exit 9" }, api, context);
  assert.equal(result.isError, true);
  const output = result.structuredOutput as { output: string; truncated: boolean; fullOutputPath: string; exitCode: number };
  assert.equal(output.exitCode, 9);
  assert.equal(output.truncated, true);
  assert.equal(output.output, Array.from({ length: 2000 }, (_, i) => `line-${i + 101}\n`).join(""));
  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "full_output"));
  assert.equal(getOrThrow(await env.readTextFile(output.fullOutputPath, context)),
    Array.from({ length: 2100 }, (_, i) => `line-${i + 1}\n`).join(""));
});
