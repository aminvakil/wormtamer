import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, chown, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { EnvironmentPool } from "../src/environment.js";

const rootOnly = { skip: process.getuid?.() !== 0, timeout: 15_000 };
test("container production identity cannot access credentials, state or service environment", rootOnly, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wormtamer-boundary-"));
  await chmod(root, 0o711);
  const privateDir = join(root, "private");
  await mkdir(privateDir, { mode: 0o700 });
  const config = join(privateDir, "config.json");
  const database = join(privateDir, "reviews.sqlite");
  await writeFile(config, "private-token", { mode: 0o600 });
  await writeFile(database, "durable-state", { mode: 0o600 });
  const paths = [join(root, "repo"), join(root, ".home"), join(root, ".tmp")];
  for (const path of paths) { await mkdir(path); await chown(path, 65532, 65532); }
  const pool = new EnvironmentPool();
  t.after(async () => { await pool.close(); await rm(root, { recursive: true, force: true }); });
  const env = pool.env(paths[0]!);
  for (const path of [config, database, `/proc/${process.pid}/environ`]) {
    const result = await env.readTextFile(path, context);
    assert.equal(result.ok, false, path);
    if (!result.ok) assert.equal(result.error.code, "permission_denied");
  }
  const mutation = await env.writeFile(database, "changed", context);
  assert.equal(mutation.ok, false);
  let output = "";
  const result = await env.exec([process.execPath, "-e", "console.log(process.getuid(),process.getgid(),JSON.stringify(process.getgroups()))"], {
    onOutput: (text) => { output += text; },
  }, context);
  assert.equal(result.ok, true);
  assert.match(output, /^65532 65532 \[65532\]/);
  assert.equal(await readFile(database, "utf8"), "durable-state");
});

test("container service starts without a listener, reconciles, persists, and shuts down cleanly", rootOnly, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wormtamer-service-"));
  await chmod(root, 0o711);
  const configPath = join(root, "config.json");
  let scanned!: () => void;
  const reconciled = new Promise<void>((resolve) => { scanned = resolve; });
  const server = createServer((request, response) => {
    assert.equal(request.headers["private-token"], "private-gitlab-token");
    response.setHeader("Content-Type", "application/json");
    if (request.url?.includes("merge_requests")) {
      response.end("[]"); scanned();
    } else response.end(JSON.stringify({ id: 1, path_with_namespace: "team/app", default_branch: "main" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await writeFile(configPath, JSON.stringify({
    database_path: join(root, "state", "reviews.sqlite"), review_workspace_path: join(root, "work"),
    gitlab: { base_url: base, personal_access_token: "private-gitlab-token" },
    gemini: { model: "gemini-3.8-flash", api_key: "private-model-token", thinking_level: "medium" },
    authorized_repositories: ["team/app"],
  }), { mode: 0o600 });
  const child = spawn(process.execPath, [new URL("../src/main.js", import.meta.url).pathname, "--config", configPath], { stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stderr.on("data", (chunk) => { logs += chunk; });
  const exit = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  t.after(async () => {
    child.kill("SIGKILL"); await exit;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  await Promise.race([reconciled, exit.then(() => { throw new Error(logs); })]);
  const contender = spawn(process.execPath, [new URL("../src/main.js", import.meta.url).pathname, "--config", configPath, "retry", "unknown"], { stdio: "ignore" });
  assert.equal(await new Promise((resolve) => contender.once("exit", resolve)), 75, "a second writer must not open Pi storage");
  child.kill("SIGTERM");
  assert.equal(await exit, 0, logs);
  assert.ok(logs.includes('"event":"started"'));
  assert.ok(!logs.includes("private-gitlab-token") && !logs.includes("private-model-token"));
  assert.ok((await readFile(join(root, "state", "reviews.sqlite"))).length > 0);
});
