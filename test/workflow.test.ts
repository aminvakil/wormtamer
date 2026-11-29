import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { CommitPublication } from "@earendil-works/pi-durable";
import { EnvironmentPool } from "../src/environment.js";
import { GitLabError, type MergeRequest } from "../src/gitlab.js";
import { WorkspaceError } from "../src/workspace.js";
import { parseConfig } from "../src/config.js";
import { openReviewer } from "../src/runtime.js";
import { Deployment, Review, type Job } from "../src/state.js";
import type { WorkflowDependencies } from "../src/workflow.js";

const head = "a".repeat(40);
const finalReview = "The code looks good.\n\nVerdict: correct.\n\n## Human Reviewer Callouts (Non-Blocking)\n\n- (none)";
async function until(check: () => Promise<boolean>, label: string) {
  const end = Date.now() + 5000;
  while (!await check()) {
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await delay(5);
  }
}
async function fixture(t: TestContext, waitOnCI = false) {
  const root = await mkdtemp(join(tmpdir(), "wormtamer-workflow-"));
  const config = parseConfig({
    database_path: join(root, "state", "reviews.sqlite"), review_workspace_path: join(root, "work"),
    grace_period: "0s", wait_on_ci: waitOnCI,
    gitlab: { base_url: "http://gitlab.invalid", personal_access_token: "private-test-gitlab-key" },
    gemini: { model: "gemini-3.8-flash", api_key: "private-test-gemini-key" },
    authorized_repositories: ["team/app", "team/related"],
  }, join(root, "config.json"));
  await mkdir(join(root, "state"));
  const projects = [{ id: 1, path: "team/app", defaultBranch: "main" }, { id: 2, path: "team/related", defaultBranch: "main" }];
  const mrs: MergeRequest[] = [{ projectId: 1, iid: 1, head, targetBranch: "main", title: "Change", state: "opened", draft: false }];
  const ready = new Set<number>();
  const notes = new Map<string, { id: number; body: string }>();
  let posts = 0;
  let preparations = 0;
  let ciChecks = 0;
  let patch = "b".repeat(40);
  let afterPost: (() => void) | undefined;
  const gitlab: WorkflowDependencies["gitlab"] = {
    project: async (path) => projects.find((project) => project.path === path)!,
    openMergeRequests: async (project) => mrs.filter((mr) => mr.projectId === project.id).map((mr) => ({ ...mr })),
    mergeRequest: async (_project, iid) => ({ ...mrs.find((mr) => mr.iid === iid)! }),
    ciReady: async (_project, mr) => { ciChecks++; return ready.has(mr.iid); },
    patchId: async () => patch,
    findNote: async (_project, _mr, marker) => notes.get(marker)?.id ?? null,
    publishNote: async (_project, _mr, body) => {
      const marker = body.split("\n").at(-1)!;
      const id = ++posts;
      notes.set(marker, { id, body });
      afterPost?.();
      return id;
    },
  };
  const workspace: WorkflowDependencies["workspace"] = {
    prepare: async (key, _project, _mr, all) => {
      preparations++;
      assert.equal(all.length, 2);
      const base = join(root, "work", key);
      const cwd = join(base, "repo-1");
      await Promise.all([cwd, join(base, "repo-2"), join(base, ".home"), join(base, ".tmp")].map((path) => mkdir(path, { recursive: true })));
      await writeFile(join(cwd, "evidence"), "verified evidence");
      return { cwd, mergeBase: "c".repeat(40), repositories: all.map((p) => ({ path: p.path, cwd: join(base, `repo-${p.id}`), head })) };
    },
    remove: async (key) => { await rm(join(root, "work", key), { recursive: true, force: true }); },
  };
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let pool: EnvironmentPool;
  let app: Awaited<ReturnType<typeof openReviewer>>;
  const logs: unknown[] = [];
  async function open() {
    pool = new EnvironmentPool({ uid: process.getuid!(), gid: process.getgid!() });
    app = await openReviewer(await openNodeSqliteStorage(config.database_path), models, {
      config, gitlab, workspace, environments: pool,
      agent: { model: { provider: "faux", modelId: "faux-1" } },
      timing: { ci: 200, slot: 20, retry: 200, review: 5000 },
      log: (level, event, fields) => logs.push({ level, event, fields }),
    });
  }
  async function close() { await app.close(); await pool.close(); }
  async function jobs(): Promise<Job[]> {
    const deployment = (await app.harness.snapshot(Deployment, context))!;
    return Promise.all(Object.values(deployment.jobs).map(async (id) => (await app.harness.snapshot(Review, id, context))!));
  }
  await open();
  t.after(async () => { await close(); await rm(root, { recursive: true, force: true }); });
  return {
    root, config, mrs, ready, notes, faux, logs, jobs, gitlab, workspace,
    get app() { return app; }, get posts() { return posts; }, get preparations() { return preparations; }, get ciChecks() { return ciChecks; },
    afterPost: (callback?: () => void) => { afterPost = callback; },
    patch: (value: string) => { patch = value; },
    async restart() { await close(); await open(); app.harness.resume(); },
    async scan() { await app.reconcile(context); app.harness.resume(); },
    async finished(count = 1) {
      await until(async () => { const all = await jobs(); return all.length === count && all.every((j) => ["completed", "equivalent", "obsolete", "failed"].includes(j.status)); }, JSON.stringify(logs));
    },
  };
}

test("stock read/bash/codemode and verbatim review prompt produce one durable Markdown publication", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  f.faux.setResponses([
    (request) => {
      const tools = request.messages.flatMap((m) => m.role === "system" ? m.toolsAdded ?? [] : []);
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ["bash", "codemode", "read"]);
      const user = request.messages.find((m) => m.role === "user");
      assert.ok(JSON.stringify(user).includes("# Review Guidelines"));
      assert.ok(JSON.stringify(user).includes("git diff " + "c".repeat(40)));
      assert.ok(!JSON.stringify(user).includes("response_schema"));
      return fauxAssistantMessage(fauxToolCall("codemode", { code: 'const file = await tools.read({path:"evidence"}); const shell = await tools.bash({command:"printf shell-evidence"}); text(file); text(shell.output);' }), { stopReason: "toolUse" });
    },
    (request) => {
      assert.ok(JSON.stringify(request).includes("verified evidence"));
      assert.ok(JSON.stringify(request).includes("shell-evidence"));
      return fauxAssistantMessage(finalReview);
    },
  ]);
  await f.scan();
  await f.scan();
  await f.finished();
  assert.equal((await f.jobs())[0]!.status, "completed", JSON.stringify(f.logs));
  assert.equal(f.posts, 1);
  assert.equal(f.preparations, 1);
  assert.equal(f.ciChecks, 0);
  assert.ok([...f.notes.values()][0]!.body.includes(finalReview));
  await f.restart();
  await f.scan();
  assert.equal(f.posts, 1);
});

test("CI waits survive restart without blocking another MR or resetting identity", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, true);
  f.mrs.push({ ...f.mrs[0]!, iid: 2, head: "d".repeat(40) });
  f.ready.add(2);
  f.faux.setResponses([fauxAssistantMessage(finalReview), fauxAssistantMessage(finalReview)]);
  await f.scan();
  await until(async () => (await f.jobs()).some((job) => job.iid === 2 && job.status === "completed"), "eligible MR behind CI waiter");
  const waiting = (await f.jobs()).find((job) => job.iid === 1)!;
  assert.equal(waiting.status, "waiting_ci");
  const deadline = (await f.app.harness.getTask(waiting.taskId!, context))!.state;
  assert.equal(deadline.status, "sleeping");
  await f.restart();
  await f.scan();
  const resumed = (await f.jobs()).find((job) => job.iid === 1)!;
  assert.equal(resumed.taskId, waiting.taskId);
  f.ready.add(1);
  await f.finished(2);
  assert.equal(f.posts, 2);
});

test("draft-to-ready at the same head resumes the waiting task", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, true);
  f.faux.setResponses([fauxAssistantMessage(finalReview)]);
  await f.scan();
  await until(async () => (await f.jobs())[0]?.status === "waiting_ci", "CI waiter");
  const id = (await f.jobs())[0]!.taskId;
  f.mrs[0]!.draft = true;
  f.ready.add(1);
  await until(async () => (await f.jobs())[0]?.status === "queued", "draft pause");
  assert.equal(f.faux.state.callCount, 0);
  f.mrs[0]!.draft = false;
  await f.scan(); await f.finished();
  assert.equal((await f.jobs())[0]!.taskId, id);
  assert.equal((await f.jobs())[0]!.status, "completed");
  assert.equal(f.posts, 1);
});

test("preparation backoff releases the slot for another eligible MR", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  f.mrs.push({ ...f.mrs[0]!, iid: 2, head: "d".repeat(40) });
  const prepare = f.workspace.prepare;
  f.workspace.prepare = async (key, project, mr, all, signal) => {
    if (mr.iid === 1) throw new WorkspaceError("repository_preparation_failed", true);
    return prepare(key, project, mr, all, signal);
  };
  f.faux.setResponses([fauxAssistantMessage(finalReview)]);
  await f.scan();
  await until(async () => (await f.jobs()).some((job) => job.iid === 2 && job.status === "completed"), "other review during backoff");
  assert.equal((await f.jobs()).find((job) => job.iid === 1)!.status, "queued");
  assert.equal(f.posts, 1);
});

test("grace deadlines are immutable and superseded heads do not reach the model", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  f.config.grace_period = "200ms";
  f.faux.setResponses([fauxAssistantMessage(finalReview)]);
  await f.scan();
  const first = (await f.jobs())[0]!;
  await f.scan();
  assert.equal((await f.jobs())[0]!.notBefore, first.notBefore);
  assert.equal(f.faux.state.callCount, 0);
  f.mrs[0]!.head = "d".repeat(40);
  await f.scan(); await f.finished(2);
  assert.equal((await f.jobs()).find((job) => job.head === head)!.status, "obsolete");
  assert.equal(f.faux.state.callCount, 1);
  assert.equal(f.posts, 1);
});

test("an interrupted model request resumes its conversation without replaying completed shell effects", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  const counter = join(f.root, "counter");
  let admission: CommitPublication | undefined;
  const observation = f.app.harness.observeCommits({
    advance: (publication) => {
      if (!admission && publication.changes.some((change) => change.type === "submission" && change.value.requestId === "review")) admission = publication;
    },
    end: () => {},
  });
  t.after(() => observation.detach());
  let requested = false;
  f.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("bash", { command: `printf x >> '${counter}'` }), { stopReason: "toolUse" }),
    async (_context, options) => {
      requested = true;
      await new Promise<void>((resolve) => options!.signal!.addEventListener("abort", () => resolve(), { once: true }));
      return fauxAssistantMessage("Interrupted", { stopReason: "aborted" });
    },
    fauxAssistantMessage(finalReview),
  ]);
  await f.scan();
  await until(async () => requested, "second generation");
  const before = (await f.jobs())[0]!;
  assert.ok(admission?.changes.some((change) => {
    if (change.type !== "task" || change.value.id !== before.taskId || change.value.state.status !== "sleeping") return false;
    const checkpoint = change.value.state.checkpoint;
    return checkpoint !== null && typeof checkpoint === "object" && !Array.isArray(checkpoint) && checkpoint.phase === "answer";
  }), "agent admission and the parent's answer checkpoint must be one atomic commit");
  await f.restart();
  await f.finished();
  const after = (await f.jobs())[0]!;
  assert.equal(after.status, "completed", JSON.stringify(f.logs));
  assert.equal(after.modelConversation, before.modelConversation);
  assert.equal(await readFile(counter, "utf8"), "x");
  assert.equal(f.preparations, 1);
});

test("a lost successful POST recovers after restart without regenerating or posting twice", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  f.faux.setResponses([fauxAssistantMessage(finalReview)]);
  f.afterPost(() => { throw new GitLabError("gitlab_network_failure", true); });
  await f.scan();
  await until(async () => f.posts === 1 && (await f.jobs())[0]!.body !== null, "publication checkpoint");
  await f.restart();
  f.afterPost();
  await f.finished();
  assert.equal((await f.jobs())[0]!.status, "completed", JSON.stringify(f.logs));
  assert.equal(f.posts, 1);
  assert.equal(f.faux.state.callCount, 1);
});

test("head changes before publication are obsolete; equivalent new heads reuse a completed review", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  f.faux.setResponses([fauxAssistantMessage(finalReview), () => {
    f.mrs[0]!.head = "f".repeat(40);
    return fauxAssistantMessage(finalReview);
  }]);
  await f.scan(); await f.finished();
  f.mrs[0]!.head = "d".repeat(40);
  await f.scan(); await f.finished(2);
  assert.equal((await f.jobs()).find((job) => job.head === "d".repeat(40))!.status, "equivalent");
  assert.equal(f.faux.state.callCount, 1);
  f.patch("e".repeat(40));
  f.mrs[0]!.head = "e".repeat(40);
  await f.scan(); await f.finished(3);
  assert.equal((await f.jobs()).find((job) => job.head === "e".repeat(40))!.status, "obsolete");
  assert.equal(f.posts, 1);
});

test("explicit retry of failed publication reuses its durable result", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  f.faux.setResponses([fauxAssistantMessage(finalReview)]);
  const publish = f.gitlab.publishNote;
  f.gitlab.publishNote = async () => { throw new GitLabError("gitlab_authorization_failed"); };
  await f.scan(); await f.finished();
  const failed = (await f.jobs())[0]!;
  assert.equal(failed.status, "failed");
  assert.equal(failed.body, finalReview);
  f.gitlab.publishNote = publish;
  await f.app.retry(failed.key, context);
  f.app.harness.resume();
  await f.finished();
  assert.equal((await f.jobs())[0]!.status, "completed", JSON.stringify(f.logs));
  assert.equal(f.faux.state.callCount, 1);
  assert.equal(f.posts, 1);
});
