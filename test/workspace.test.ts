import assert from "node:assert/strict";
import childProcess, { ChildProcess, execFileSync, type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { appendFile, chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { MergeRequest, Project } from "../src/gitlab.js";
import { Workspace, WorkspaceError } from "../src/workspace.js";

const key = "a".repeat(64);
const otherKey = "b".repeat(64);
const token = "fixture-private-gitlab-token";
const authorization = `Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`;
const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", LC_ALL: "C" };

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "wormtamer-workspace-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "reviews");
  const repositories = join(directory, "repositories");
  const work = join(directory, "source");
  const outside = join(directory, "outside");
  await mkdir(root, { mode: 0o711 });
  await chmod(root, 0o711);
  await mkdir(join(repositories, "group"), { recursive: true });
  await mkdir(work);
  await writeFile(outside, "outside workspace\n");
  git(work, "init", "-b", "main", "--template=");
  await writeFile(join(work, "base.txt"), "history\n");
  await symlink(outside, join(work, "linked"));
  git(work, "add", ".");
  git(work, "commit", "-m", "initial");
  await appendFile(join(work, "base.txt"), "common base\n");
  git(work, "commit", "-am", "base");
  const base = git(work, "rev-parse", "HEAD");
  git(work, "switch", "-c", "release/stable");
  await writeFile(join(work, "target.txt"), "target branch\n");
  git(work, "add", ".");
  git(work, "commit", "-m", "target");
  const target = git(work, "rev-parse", "HEAD");
  git(work, "switch", "-c", "develop", "main");
  await writeFile(join(work, "related.txt"), "related default branch\n");
  git(work, "add", ".");
  git(work, "commit", "-m", "related");
  const relatedHead = git(work, "rev-parse", "HEAD");
  git(work, "switch", "main");
  const currentRemote = join(repositories, "group", "current.git");
  const relatedRemote = join(repositories, "group", "related.git");
  git(directory, "clone", "--bare", "--template=", work, currentRemote);
  git(directory, "clone", "--bare", "--template=", work, relatedRemote);
  // The MR commit is not reachable from any branch; fetching its exact ref is required.
  git(work, "checkout", "--detach", base);
  await writeFile(join(work, "mr.txt"), "merge request\n");
  git(work, "add", ".");
  git(work, "commit", "-m", "MR");
  const head = git(work, "rev-parse", "HEAD");
  git(work, "push", currentRemote, "HEAD:refs/merge-requests/7/head");
  git(currentRemote, "update-server-info");
  git(relatedRemote, "update-server-info");
  const project: Project = { id: 42, path: "group/current", defaultBranch: "main" };
  const related: Project = { id: 9, path: "group/related", defaultBranch: "develop" };
  const mr: MergeRequest = { projectId: 42, iid: 7, head, targetBranch: "release/stable", state: "opened", draft: false };
  return { directory, root, repositories, outside, base, target, relatedHead, project, mr, projects: [related, project] };
}

// Real Git uses the dumb HTTP protocol against these bare repositories.
async function serve(t: TestContext, repositories: string, intercept?: (request: IncomingMessage, response: ServerResponse) => Promise<boolean>) {
  const headers: Array<string | undefined> = [];
  const server = createServer(async (request, response) => {
    try {
      headers.push(request.headers.authorization);
      if (request.headers.authorization !== authorization) { response.writeHead(401).end(); return; }
      if (await intercept?.(request, response)) return;
      const path = new URL(request.url!, "http://localhost").pathname;
      const content = await readFile(join(repositories, decodeURIComponent(path)));
      response.setHeader("Content-Type", "application/octet-stream");
      response.end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { url: `http://127.0.0.1:${address.port}`, headers };
}

function workspace(root: string, url: string): Workspace {
  return new Workspace({ root, gitlabBaseURL: url, gitlabToken: token, uid: process.geteuid!(), gid: process.getegid!() });
}

function failure(category: string, retryable: boolean) {
  return (error: unknown) => {
    assert.ok(error instanceof WorkspaceError);
    assert.equal(error.category, category);
    assert.equal(error.retryable, retryable);
    assert.equal(error.message, "Workspace operation failed");
    assert.equal(error.cause, undefined);
    assert.ok(!String(error.stack).includes(token));
    assert.ok(!JSON.stringify(error).includes(token));
    return true;
  };
}

async function assertUnexposed(root: string) {
  await assert.rejects(lstat(join(root, key)), { code: "ENOENT" });
  assert.deepEqual(await readdir(join(root, ".staging")), []);
}

test("prepares every repository, exact MR head and target merge base, then hands off without credentials", async t => {
  const f = await fixture(t);
  const stagingModes: number[] = [];
  const publicDuringSetup: boolean[] = [];
  const server = await serve(t, f.repositories, async () => {
    stagingModes.push((await lstat(join(f.root, ".staging"))).mode & 0o777);
    publicDuringSetup.push(await lstat(join(f.root, key)).then(() => true, () => false));
    return false;
  });
  const manager = workspace(f.root, server.url);
  await mkdir(join(f.root, otherKey));
  await writeFile(join(f.root, otherKey, "resuming"), "durable run");
  // A resumed PREPARATION must rebuild, not authenticate inside this tool-mutable checkout.
  const staleGit = join(f.root, key, "repo-42", ".git");
  await mkdir(staleGit, { recursive: true });
  await writeFile(join(staleGit, "config"), '[http]\n extraHeader = Authorization: stale-workspace\n');

  const ambient = join(f.directory, "ambient.gitconfig");
  const trace = join(f.directory, "trace");
  await writeFile(ambient, '[url "http://127.0.0.1:1/"]\n insteadOf = http://127.0.0.1:\n[credential]\n helper = !exit 99\n');
  const inherited = {
    GIT_CONFIG_GLOBAL: ambient, GIT_TRACE: trace, GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: "Authorization: inherited",
    NODE_OPTIONS: "--require=/must-not-be-inherited.cjs", WORMTAMER_TEST_CREDENTIAL: token,
  };
  const saved = Object.fromEntries(Object.keys(inherited).map(name => [name, process.env[name]]));
  Object.assign(process.env, inherited);
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const outsideBefore = await stat(f.outside, { bigint: true });
  const prepared = await manager.prepare(key, f.project, f.mr, f.projects);
  assert.equal(prepared.cwd, join(f.root, key, "repo-42"));
  assert.equal(prepared.mergeBase, f.base);
  assert.deepEqual(prepared.repositories, [
    { path: "group/related", cwd: join(f.root, key, "repo-9"), head: f.relatedHead },
    { path: "group/current", cwd: prepared.cwd, head: f.mr.head },
  ]);
  assert.equal(git(prepared.cwd, "rev-parse", "refs/remotes/origin/release/stable"), f.target);
  assert.equal(git(prepared.cwd, "rev-parse", "refs/merge-requests/7/head"), f.mr.head);
  assert.equal(git(prepared.cwd, "rev-list", "--count", "refs/remotes/origin/develop"), "3");
  for (const repository of prepared.repositories) {
    assert.equal(git(repository.cwd, "rev-parse", "HEAD"), repository.head);
    assert.equal(git(repository.cwd, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
    const config = await readFile(join(repository.cwd, ".git", "config"), "utf8");
    assert.ok(!config.includes(token) && !config.includes(authorization));
    assert.doesNotMatch(config, /extraheader|credential|proxy|askpass/i);
    assert.equal(await readlink(join(repository.cwd, "linked")), f.outside);
    assert.equal((await lstat(join(repository.cwd, "linked"))).uid, process.geteuid!());
  }
  assert.equal((await stat(f.outside, { bigint: true })).ctimeNs, outsideBefore.ctimeNs);
  for (const name of ["", ".home", ".tmp"]) {
    const info = await lstat(join(f.root, key, name));
    assert.equal(info.uid, process.geteuid!());
    assert.equal(info.gid, process.getegid!());
    assert.equal(info.mode & 0o777, 0o700);
  }
  assert.deepEqual(await readdir(join(f.root, key)), [".home", ".tmp", "repo-42", "repo-9"]);
  assert.ok(server.headers.length > 0);
  assert.ok(server.headers.every(value => value === authorization));
  assert.ok(stagingModes.every(mode => mode === 0o700));
  assert.ok(publicDuringSetup.every(visible => !visible));
  await assert.rejects(lstat(trace), { code: "ENOENT" });
  assert.deepEqual(await readdir(join(f.root, ".staging")), []);
  await manager.remove(key);
  await manager.remove(key);
  assert.equal(await readFile(join(f.root, otherKey, "resuming"), "utf8"), "durable run");
  assert.equal(await readFile(f.outside, "utf8"), "outside workspace\n");
  await assertUnexposed(f.root);
});

test("rejects a different exact MR ref even when the requested SHA exists locally", async t => {
  const f = await fixture(t);
  const server = await serve(t, f.repositories);
  await assert.rejects(workspace(f.root, server.url).prepare(key, f.project, { ...f.mr, head: f.base }, f.projects), failure("repository_head_mismatch", false));
  await assertUnexposed(f.root);
});

test("validates retained configuration after all Git processes finish and exposes nothing unsafe", async t => {
  const f = await fixture(t);
  let injected = false;
  const server = await serve(t, f.repositories, async request => {
    if (!injected && request.url?.startsWith("/group/current.git/info/refs")) {
      const [stage] = await readdir(join(f.root, ".staging"));
      await appendFile(join(f.root, ".staging", stage!, "repo-9", ".git", "config"), "\n[http]\n extraHeader = Authorization: unexpected-retained-credential\n");
      injected = true;
    }
    return false;
  });
  await assert.rejects(workspace(f.root, server.url).prepare(key, f.project, f.mr, f.projects), failure("repository_configuration_unsafe", false));
  assert.ok(injected);
  await assertUnexposed(f.root);
});

test("does not follow authenticated Git HTTP redirects", async t => {
  const f = await fixture(t);
  const destination = await serve(t, f.repositories);
  const initial = await serve(t, f.repositories, async (_request, response) => {
    response.writeHead(302, { Location: `${destination.url}/leak` }).end(token);
    return true;
  });
  await assert.rejects(workspace(f.root, initial.url).prepare(key, f.project, f.mr, f.projects), failure("repository_preparation_failed", true));
  assert.equal(initial.headers.length, 1);
  assert.deepEqual(destination.headers, []);
  await assertUnexposed(f.root);
});

test("cancellation kills the credentialed Git process group and removes private staging", async t => {
  const f = await fixture(t);
  let requested!: () => void;
  let disconnected!: () => void;
  const requestSeen = new Promise<void>(resolve => { requested = resolve; });
  const connectionClosed = new Promise<void>(resolve => { disconnected = resolve; });
  const server = await serve(t, f.repositories, async (_request, response) => {
    response.on("close", disconnected);
    requested();
    return true; // Deliberately leave the HTTP response pending.
  });
  const abort = new AbortController();
  const preparing = workspace(f.root, server.url).prepare(key, f.project, f.mr, f.projects, abort.signal);
  t.after(() => abort.abort());
  await requestSeen;
  async function children(pid: number): Promise<number[]> {
    const contents = await readFile(`/proc/${pid}/task/${pid}/children`, "utf8");
    return contents.trim().split(/\s+/).filter(Boolean).map(Number);
  }
  const direct = await children(process.pid);
  const leader = (await Promise.all(direct.map(async pid => ({ pid, cwd: await readlink(`/proc/${pid}/cwd`).catch(() => "") }))))
    .find(child => child.cwd.startsWith(join(f.root, ".staging")))?.pid;
  assert.ok(leader);
  const group = [leader];
  for (let index = 0; index < group.length; index++) group.push(...await children(group[index]!));
  assert.ok(group.length > 1, "HTTP transport runs as a Git descendant");
  for (const pid of group) {
    const argv = await readFile(`/proc/${pid}/cmdline`, "utf8");
    assert.ok(!argv.includes(token) && !argv.includes(authorization));
    const env = await readFile(`/proc/${pid}/environ`, "utf8");
    assert.ok(env.includes(`Authorization: ${authorization}`));
  }
  abort.abort(new Error(token)); // Caller-provided abort reasons must not become diagnostics.
  await assert.rejects(preparing, failure("repository_preparation_cancelled", true));
  await connectionClosed;
  for (const pid of group) {
    let status = "";
    for (let attempt = 0; attempt < 100; attempt++) {
      status = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
      if (!status || /^\d+ \(.+\) Z /.test(status)) break;
      await delay(10);
    }
    assert.ok(!status || /^\d+ \(.+\) Z /.test(status), `Git process ${pid} still running`);
  }
  await assertUnexposed(f.root);
});

test("cleanup declares the production boundary and never falls back to service-side recursive removal", async t => {
  const root = await mkdtemp(join(tmpdir(), "wormtamer-cleanup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const exposed = join(root, key);
  await mkdir(exposed);
  const retained = join(exposed, "retained");
  await writeFile(retained, "must remain");
  let spawnError = false;
  let invocation: { command: string; args: string[]; options: SpawnOptions } | undefined;
  // Inspect the production launch contract without attempting a local UID switch.
  const launch = t.mock.method(childProcess, "spawn", (command: string, args: string[], options: SpawnOptions) => {
    invocation = { command, args, options };
    const child = new ChildProcess();
    queueMicrotask(() => {
      if (spawnError) child.emit("error", new Error(token));
      child.emit("close", spawnError ? -1 : 0, null);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { launch.mock.restore(); syncBuiltinESMExports(); });
  const manager = new Workspace({ root, gitlabBaseURL: "https://gitlab.example", gitlabToken: token });
  // Even a successful helper exit cannot authorize the parent to traverse
  // contents that a surviving process left or recreated before rmdir.
  await assert.rejects(manager.remove(key), failure("repository_cleanup_failed", true));
  assert.equal(await readFile(retained, "utf8"), "must remain");
  assert.ok(invocation);
  const { command, args, options } = invocation;
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [fileURLToPath(new URL("../src/workspace-cleanup.js", import.meta.url))]);
  assert.equal(options.cwd, exposed);
  assert.equal(options.uid, 65532);
  assert.equal(options.gid, 65532);
  assert.deepEqual(options.env, {
    PATH: "/usr/local/bin:/usr/bin:/bin", HOME: join(exposed, ".home"),
    TMPDIR: join(exposed, ".tmp"), LANG: "C.UTF-8",
  });
  assert.equal(options.stdio, "ignore");
  assert.ok(Number.isFinite(options.timeout) && options.timeout! > 0);
  assert.equal(options.killSignal, "SIGKILL");
  spawnError = true;
  await assert.rejects(manager.remove(key), failure("repository_cleanup_failed", true));
  assert.equal(await readFile(retained, "utf8"), "must remain");
});

test("remove is confined to a validated key and unlinks static non-directory entries", async t => {
  const directory = await mkdtemp(join(tmpdir(), "wormtamer-remove-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "work");
  await mkdir(root);
  const outside = join(directory, "outside");
  await writeFile(outside, "outside workspace\n");
  const manager = workspace(root, "https://gitlab.example");
  await assert.rejects(manager.remove("../outside"), failure("repository_preparation_invalid", false));
  await symlink(directory, join(root, key));
  await manager.remove(key);
  assert.equal(await readFile(outside, "utf8"), "outside workspace\n");
  await assert.rejects(lstat(join(root, key)), { code: "ENOENT" });
  await writeFile(join(root, key), "not a directory");
  await manager.remove(key);
  await assert.rejects(lstat(join(root, key)), { code: "ENOENT" });
});
