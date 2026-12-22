import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import {
  AssistantEntry, configure, defineTask, SubmissionSettled,
  type Cursor, type Harness, type NextTaskState, type PhaseHandler, type RunningTask, type SettledSubmissionRecord,
  type Storage, type SubmissionDraft, type TaskRuntime, type Tx,
} from "@earendil-works/pi-durable";
import type { Config } from "./config.js";
import type { EnvironmentPool } from "./environment.js";
import { GitLabError, type GitLab, type Project, type MergeRequest } from "./gitlab.js";
import { WorkspaceError, type PreparedWorkspace, type Workspace } from "./workspace.js";
import { ReviewError, rejectSecrets, validateReview } from "./safety.js";
import { projectGuidelines, reviewPrompt, wrapUpPrompt } from "./prompts.js";
import { Deployment, Review, Repositories, type Job, type ReviewStatus } from "./state.js";
import { failedReview, findContinuation, unchangedContinuation } from "./continuation.js";
import { createRequestTiming, MODEL_LATENCY_THRESHOLD_MS, type Investigation } from "./review-budget.js";

export type Log = (level: "debug" | "info" | "warn" | "error", event: string, fields?: Record<string, string | number>) => void;
type Phase = "gate" | "wait_slot" | "prepare" | "submit" | "answer" | "extended_answer" | "wrap_up" | "wrap_up_answer" | "publish" | "finish";
type Checkpoint = { phase: Phase; attempt: number; patchWaited?: boolean; outcome?: ReviewStatus; investigation?: Investigation };
type Input = null | "continue";
type Runtime = TaskRuntime<Input, Checkpoint, null, object>;
type Running = RunningTask<Input, Checkpoint, null>;
export type WorkflowDependencies = {
  config: Config;
  gitlab: GitLab;
  workspace: Workspace;
  environments: EnvironmentPool;
  log: Log;
};
const mrKey = (job: Job) => `${job.projectId}/${job.iid}`;

export function createWorkflow(deps: WorkflowDependencies, storage: Storage) {
  const { config, gitlab, workspace, environments, log } = deps;
  const timing = { ci: 60_000, slot: 5_000, retry: 5_000, review: 10 * 60_000, answerPoll: 5_000, wrapUp: 2 * 60_000 };
  const wrapUpAgent = { tools: [], maxTurns: 1 } as const;
  const requests = createRequestTiming(storage);
  const secrets = [config.gitlab.personal_access_token, config.model.api_key];
  const jobOf = async (runtime: Runtime, context: Context) => {
    const job = await runtime.snapshot(Review, runtime.conversationId, context);
    if (!job) throw new ReviewError("review_state_missing");
    return job;
  };
  async function current(job: Job, signal: AbortSignal): Promise<{ project: Project; mr: MergeRequest }> {
    if (!config.authorized_repositories.includes(job.projectPath)) throw new ReviewError("repository_unauthorized");
    const project = await gitlab.project(job.projectPath, signal);
    if (project.id !== job.projectId) throw new ReviewError("repository_identity_changed");
    const mr = await gitlab.mergeRequest(project, job.iid, signal);
    if (mr.head !== job.head || mr.state !== "opened") throw new ReviewError("obsolete");
    return { project, mr };
  }
  async function marker(job: Job, runtime: Runtime, context: Context) {
    const deployment = await runtime.snapshot(Deployment, context);
    // A fresh retry may publish another partial result, but publication recovery
    // must keep the marker of the conversation that produced the retained body.
    const partial = job.incomplete ? `:incomplete:${job.modelConversation}` : "";
    return `<!-- wormtamer:${deployment!.installation}:${job.key}${partial} -->`;
  }
  async function published(runtime: Runtime, noteId: number, context: Context) {
    await runtime.commit(async (tx) => {
      const record = await tx.doc(Review, runtime.conversationId);
      record.noteId = noteId;
      const outcome = record.incomplete ? "incomplete" : "completed";
      return { status: "running", checkpoint: { phase: "finish", attempt: 0, outcome } };
    }, context);
  }
  async function cleanup(runtime: Runtime, job: Job, outcome: ReviewStatus | "aborted", context: Context) {
    if (job.modelConversation) {
      const child = (await runtime.conversation(job.modelConversation, context))!;
      if (outcome === "completed" || outcome === "equivalent") await child.waitForIdle(context);
      else await child.abort(context, { background: true });
    }
    if (job.cwd) await environments.release(job.cwd);
    await workspace.remove(job.key);
  }
  async function releaseSlot(tx: Tx, runtime: Runtime) {
    const deployment = await tx.doc(Deployment);
    if (deployment.active === runtime.conversationId) deployment.active = null;
  }
  async function tryAcquireSlot(tx: Tx, runtime: Runtime, blocked: Checkpoint): Promise<NextTaskState<Checkpoint, null> | undefined> {
    const deployment = await tx.doc(Deployment);
    const record = await tx.doc(Review, runtime.conversationId);
    if (deployment.active && deployment.active !== runtime.conversationId) {
      const holder = await tx.doc(Review, deployment.active);
      const task = holder.taskId ? await tx.task(holder.taskId) : undefined;
      if (task && task.state.status !== "terminal") {
        record.status = "queued";
        return { status: "sleeping", until: runtime.now() + timing.slot, checkpoint: blocked };
      }
    }
    deployment.active = runtime.conversationId;
    record.status = "reviewing";
  }
  async function pause(runtime: Runtime, context: Context, checkpoint: Checkpoint, status: ReviewStatus, delay = timing.ci) {
    await runtime.commit(async (tx) => {
      await releaseSlot(tx, runtime);
      (await tx.doc(Review, runtime.conversationId)).status = status;
      return { status: "sleeping", until: runtime.now() + delay, checkpoint };
    }, context);
  }
  async function readyForWork(task: Running, runtime: Runtime, context: Context, job: Job) {
    // Draft waits and retry backoffs release the slot. Reacquire before contacting GitLab.
    let acquired = false;
    await runtime.commit(async (tx) => {
      const wait = await tryAcquireSlot(tx, runtime, task.state.checkpoint);
      acquired = !wait;
      return wait;
    }, context);
    if (!acquired) return;
    const target = await current(job, runtime.signal);
    if (!target.mr.draft) return target;
    await pause(runtime, context, task.state.checkpoint, "queued");
  }
  async function saveAnswer(tx: Tx, runtime: Runtime, settled: SettledSubmissionRecord): Promise<NextTaskState<Checkpoint, null>> {
    const record = await tx.doc(Review, runtime.conversationId);
    if (settled.status !== "done" || settled.type === "write") {
      throw new ReviewError(record.incomplete ? "review_wrap_up_failed" : "model_run_failed");
    }
    const answer = await tx.entry(AssistantEntry, settled.answer);
    const message = answer?.model?.[0];
    if (message?.role !== "assistant" || message.stopReason !== "stop" || message.content.some((part) => part.type === "toolCall")) throw new ReviewError("incomplete_review");
    record.body = validateReview(contentText(message.content), secrets);
    record.status = "publishing";
    await releaseSlot(tx, runtime);
    return { status: "running", checkpoint: { phase: "publish", attempt: 0 } };
  }
  async function beginWrapUp(tx: Tx, runtime: Runtime): Promise<NextTaskState<Checkpoint, null>> {
    const record = await tx.doc(Review, runtime.conversationId);
    record.incomplete = true;
    record.status = "wrapping_up";
    return { status: "running", checkpoint: { phase: "wrap_up", attempt: 0 } };
  }
  function guarded(body: (task: Running, runtime: Runtime, context: Context, job: Job) => Promise<void>): PhaseHandler<Input, Checkpoint, Checkpoint, null, object> {
    return async (task, runtime, context) => {
      const job = await jobOf(runtime, context);
      try {
        await body(task, runtime, context, job);
      } catch (error) {
        if (runtime.signal.aborted) throw error;
        if ((error instanceof ReviewError && error.category === "obsolete") ||
            (error instanceof GitLabError && ["merge_request_head_changed", "merge_request_not_open"].includes(error.category)) ||
            (error instanceof WorkspaceError && error.category === "repository_head_mismatch")) {
          return runtime.commit(() => ({ status: "running", checkpoint: { phase: "finish", attempt: 0, outcome: "obsolete" } }), context);
        }
        const known = error instanceof ReviewError || error instanceof GitLabError || error instanceof WorkspaceError;
        const category = known ? error.category : "review_internal_error";
        const attempt = task.state.checkpoint.attempt + 1;
        log("warn", "review_error", { key: job.key, category });
        if (known && error.retryable && attempt < 5) {
          const retryAfter = error instanceof GitLabError ? error.retryAfterMs : 0;
          const backoff = Math.min(timing.retry * 2 ** (attempt - 1), 300_000);
          return pause(runtime, context, { ...task.state.checkpoint, attempt },
            job.body === null ? "queued" : job.status, Math.max(retryAfter, backoff));
        }
        await runtime.commit(async (tx) => {
          const job = await tx.doc(Review, runtime.conversationId);
          job.error = category;
          if (task.state.checkpoint.phase === "finish") {
            job.status = "failed";
            await releaseSlot(tx, runtime);
            return { status: "terminal", outcome: { status: "failed", error: { message: category } } };
          }
          return { status: "running", checkpoint: { phase: "finish", attempt: 0, outcome: "failed" } };
        }, context);
      }
    };
  }
  const submit = guarded(async (task, runtime, context, job) => {
    const startingWrapUp = task.state.checkpoint.phase === "wrap_up";
    if (!startingWrapUp && !await readyForWork(task, runtime, context, job)) return;
    const child = (await runtime.conversation(job.modelConversation!, context))!;
    let request: SubmissionDraft;
    if (!job.incomplete) await environments.start(job.cwd!, runtime.signal);
    if (startingWrapUp) {
      // Only the transition to wrap-up interrupts the child, never a continuation.
      await child.abort(context, { background: true });
      await environments.release(job.cwd!);
      rejectSecrets(wrapUpPrompt, secrets);
      request = { type: "input", requestId: "wrap_up", content: wrapUpPrompt };
    } else if (task.input === "continue") {
      request = { type: "continue", requestId: `continue:${runtime.taskId}` };
    } else {
      const guidelines = await projectGuidelines(environments.env(job.cwd!), context);
      const prompt = reviewPrompt(job.targetBranch!, job.mergeBase!, guidelines);
      rejectSecrets(prompt, secrets);
      request = { type: "input", requestId: "review", content: prompt };
    }
    // Commit tool policy, admission, and the parent's wait together. Recovery
    // resumes the wait without aborting or resubmitting the admitted request.
    await runtime.commit(async (tx) => {
      const key = job.incomplete ? "wrap_up_answer" : "answer";
      if (job.incomplete) {
        if (startingWrapUp) await configure(tx, child.id, wrapUpAgent);
        const record = await tx.doc(Review, runtime.conversationId);
        record.status = "wrapping_up";
        record.wrapUpSubmitted = true;
      }
      const afterEntry = job.incomplete ? undefined : await tx.latestEntryId(child.id);
      const startedAt = runtime.now();
      const deadline = startedAt + (job.incomplete ? timing.wrapUp : timing.review);
      const submission = await child.admit(tx, { ...request, notify: { taskId: runtime.taskId, key } });
      const checkpoint: Checkpoint = { phase: key, attempt: 0 };
      if (!job.incomplete) {
        checkpoint.investigation = { submission, startedAt, deadline, ...(afterEntry ? { afterEntry } : {}) };
      }
      return { status: "sleeping", until: deadline, signals: [SubmissionSettled.key(key)], checkpoint };
    }, context);
  });
  const answer = guarded(async (task, runtime, context, job) => {
    const { phase, investigation } = task.state.checkpoint;
    if (phase !== "extended_answer") {
      const signal = await runtime.readSignal(SubmissionSettled, phase, context);
      if (signal?.kind === "value") return runtime.commit(tx => saveAnswer(tx, runtime, signal.value), context);
      if (phase === "wrap_up_answer") throw new ReviewError("review_wrap_up_deadline_exceeded");
    }

    // The signal key expired. Check the original submission for a late answer
    // before granting, polling, or ending the one allowed extension.
    let extension: { slowModelMs: number; deadline: number } | undefined;
    await runtime.commit(async (tx) => {
      if (!investigation) return beginWrapUp(tx, runtime);
      const settled = await tx.submission(investigation.submission);
      if (!settled) throw new ReviewError("review_state_missing");
      if (settled.status === "done" || settled.status === "unanswered") return saveAnswer(tx, runtime, settled);

      const now = runtime.now();
      const deadline = phase === "answer" ? investigation.deadline + timing.review : investigation.deadline;
      if (now >= deadline) return beginWrapUp(tx, runtime);
      if (phase === "answer") {
        const slowModelMs = await requests.slowTime(tx, job.modelConversation!, investigation, now);
        if (slowModelMs < MODEL_LATENCY_THRESHOLD_MS) return beginWrapUp(tx, runtime);
        extension = { slowModelMs, deadline };
      }
      return { status: "sleeping", until: Math.min(now + timing.answerPoll, deadline),
        checkpoint: { phase: "extended_answer", attempt: 0, investigation: { ...investigation, deadline } } };
    }, context);
    if (extension) log("info", "review_extended", { key: job.key, ...extension });
  });
  const task = defineTask<Input, Checkpoint, null>({
    name: "wormtamer.review", version: 2, initial: () => ({ phase: "gate", attempt: 0 }),
    migrate(input, checkpoint) {
      const saved = checkpoint as Omit<Checkpoint, "phase"> & { phase: Phase | "restore" | "generate" | "continue" };
      const phase = saved.phase === "restore" ? "prepare"
        : saved.phase === "generate" || saved.phase === "continue" ? "submit" : saved.phase;
      return { input: input as Input, checkpoint: { ...saved, phase } };
    },
    phases: {
      gate: guarded(async (task, runtime, context, job) => {
        const { project, mr } = await current(job, runtime.signal);
        const checkpoint = task.state.checkpoint;
        if (mr.draft) return pause(runtime, context, checkpoint, job.body === null ? "queued" : "publishing");
        const found = await gitlab.findNote(project, mr, await marker(job, runtime, context), runtime.signal);
        if (found !== null) return published(runtime, found, context);
        if (job.body !== null) {
          await runtime.commit(() => ({ status: "running", checkpoint: { phase: "publish", attempt: 0 } }), context);
          return;
        }
        if (config.wait_on_ci && !await gitlab.ciReady(project, mr, runtime.signal)) {
          return pause(runtime, context, checkpoint, "waiting_ci");
        }
        let patchId: string | null | undefined;
        if (task.input !== "continue") {
          try { patchId = await gitlab.patchId(project, mr, runtime.signal); }
          catch (error) {
            if (!(error instanceof GitLabError) || error.category !== "merge_request_patch_id_pending") throw error;
            if (!checkpoint.patchWaited) return pause(runtime, context, { ...checkpoint, patchWaited: true }, "queued");
            patchId = null; // Optional equivalence must not prevent a review indefinitely.
          }
        }
        await runtime.commit(async (tx) => {
          if (patchId !== undefined) {
            (await tx.doc(Review, runtime.conversationId)).patchId = patchId;
            const canonicalId = (await tx.doc(Deployment)).published[mrKey(job)];
            const canonical = canonicalId ? await tx.doc(Review, canonicalId) : undefined;
            if (patchId && canonical?.status === "completed" && !canonical.incomplete && canonical.body !== null && canonical.patchId === patchId) {
              return { status: "running", checkpoint: { phase: "finish", attempt: 0, outcome: "equivalent" } };
            }
          }
          return await tryAcquireSlot(tx, runtime, { ...checkpoint, phase: "wait_slot" })
            ?? { status: "running", checkpoint: { phase: "prepare", attempt: 0 } };
        }, context);
      }),
      wait_slot: guarded(async (task, runtime, context) => {
        // Only the winner repeats the eligibility checks after a wait.
        const checkpoint = task.state.checkpoint;
        await runtime.commit(async (tx) => await tryAcquireSlot(tx, runtime, checkpoint)
          ?? { status: "running", checkpoint: { ...checkpoint, phase: "gate" } }, context);
      }),
      prepare: guarded(async (task, runtime, context, job) => {
        const target = await readyForWork(task, runtime, context, job);
        if (!target) return;
        const { project, mr } = target;
        let restore: PreparedWorkspace | undefined;
        if (task.input === "continue") {
          const saved = await runtime.snapshot(Repositories, job.modelConversation!, context);
          if (!saved?.repositories.length || !job.cwd || !job.mergeBase) throw new ReviewError("review_not_continuable");
          restore = { cwd: job.cwd, mergeBase: job.mergeBase, repositories: saved.repositories.map(repo => ({ ...repo })) };
        }
        const projects: Project[] = [];
        for (const path of config.authorized_repositories) projects.push(await gitlab.project(path, runtime.signal));
        if (job.cwd) await environments.release(job.cwd);
        const prepared = await workspace.prepare(job.key, project, mr, projects, {
          signal: runtime.signal, restore, createArchive: !job.incomplete,
        });
        await runtime.commit(async (tx) => {
          const childId = restore ? job.modelConversation!
            : (await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } })).id;
          await configure(tx, childId, {
            model: { provider: config.model.provider, modelId: config.model.id },
            thinkingLevel: config.model.thinking_level, cwd: prepared.cwd,
            ...(job.incomplete ? wrapUpAgent : { tools: null }),
          });
          const repoContext = await tx.doc(Repositories, childId);
          if (restore) {
            repoContext.restored = true;
          } else {
            const record = await tx.doc(Review, runtime.conversationId);
            record.cwd = prepared.cwd; record.mergeBase = prepared.mergeBase; record.targetBranch = mr.targetBranch;
            record.modelConversation = childId;
            repoContext.repositories = prepared.repositories.map(repo => ({ ...repo }));
          }
          return { status: "running", checkpoint: {
            phase: job.incomplete && !job.wrapUpSubmitted ? "wrap_up" : "submit", attempt: 0,
          } };
        }, context);
      }),
      submit,
      answer,
      extended_answer: answer,
      wrap_up: submit,
      wrap_up_answer: answer,
      publish: guarded(async (task, runtime, context, job) => {
        // Never keep a VM running through draft waits or publication retries.
        if (job.cwd) await environments.release(job.cwd);
        const { project, mr } = await current(job, runtime.signal);
        if (mr.draft) return pause(runtime, context, task.state.checkpoint, "publishing");
        const mark = await marker(job, runtime, context);
        const existing = await gitlab.findNote(project, mr, mark, runtime.signal);
        const notice = job.incomplete
          ? "> **Incomplete review:** The investigation reached its time limit. This review covers only the evidence gathered before it stopped and is not an approval of the changes. Other issues may remain.\n\n"
          : "";
        const body = `${notice}Review of \`${job.head}\`\n\n${validateReview(job.body!, secrets)}\n\n${mark}`;
        const noteId = existing ?? await gitlab.publishNote(project, mr, body, runtime.signal);
        await published(runtime, noteId, context);
      }),
      finish: guarded(async (task, runtime, context, job) => {
        const outcome = task.state.checkpoint.outcome!;
        await cleanup(runtime, job, outcome, context);
        await runtime.commit(async (tx) => {
          await releaseSlot(tx, runtime);
          const record = await tx.doc(Review, runtime.conversationId);
          record.status = outcome;
          if (outcome === "completed" && !record.incomplete && record.body !== null && record.noteId !== null) {
            (await tx.doc(Deployment)).published[mrKey(job)] = runtime.conversationId;
          }
          return { status: "terminal", outcome: outcome === "failed" ? { status: "failed", error: { message: record.error ?? "review_failed" } } : { status: "completed", result: null } };
        }, context);
        log(outcome === "failed" ? "error" : "info", "review_finished", { key: job.key, outcome });
      }),
    },
    abort: async (_task, runtime, context) => {
      const job = await jobOf(runtime, context);
      await cleanup(runtime, job, "aborted", context);
      await runtime.commit(async (tx) => {
        await releaseSlot(tx, runtime);
        const record = await tx.doc(Review, runtime.conversationId);
        record.status = "failed"; record.error = "aborted";
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });

  async function initialize(harness: Harness, context: Context) {
    await harness.commit(async (tx) => {
      const deployment = await tx.doc(Deployment);
      if (deployment.instance && deployment.instance !== config.gitlab.base_url) throw new Error("Database belongs to another GitLab instance");
      deployment.instance = config.gitlab.base_url;
    }, context);
  }
  async function reconcile(harness: Harness, context: Context) {
    const openHeads = new Map<number, Map<number, string>>();
    for (const path of config.authorized_repositories) {
      context.abortSignal?.throwIfAborted();
      let project: Project;
      let mrs: MergeRequest[];
      try {
        project = await gitlab.project(path, context.abortSignal);
        mrs = await gitlab.openMergeRequests(project, context.abortSignal);
      } catch (error) {
        if (context.abortSignal?.aborted) throw error;
        if (!(error instanceof GitLabError)) throw error;
        log("warn", "reconciliation_failed", { project: path, category: error.category });
        if (error.retryAfterMs || error.category === "gitlab_rate_limited") break;
        continue;
      }
      openHeads.set(project.id, new Map(mrs.map(mr => [mr.iid, mr.head])));
      for (const mr of mrs) {
        if (mr.draft || mr.state !== "opened") continue;
        const key = createHash("sha256").update(`${config.gitlab.base_url}\0${project.id}\0${mr.iid}\0${mr.head}`).digest("hex");
        await harness.commit(async (tx) => {
          const deployment = await tx.doc(Deployment);
          if (deployment.jobs[key]) return;
          const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
          const job = await tx.doc(Review, conversation.id);
          Object.assign(job, { key, projectPath: path, projectId: project.id, iid: mr.iid, head: mr.head });
          job.taskId = await tx.createTask(task, null, { conversationId: conversation.id, ownership: { kind: "conversation" } });
          deployment.jobs[key] = conversation.id;
        }, context);
      }
      log("debug", "project_reconciled", { project: path, open: mrs.length });
    }

    // Only compare the current failed attempt against successfully scanned projects.
    if (!openHeads.size) return;
    let cursor: Cursor | undefined;
    do {
      cursor = await harness.commit(async (tx) => {
        const page = await tx.scanTasks({ kind: task.definition.name, status: "terminal" }, 200, cursor);
        for (const attempt of page.items) {
          if (!failedReview(attempt.state)) continue;
          const job = await tx.doc(Review, attempt.conversationId);
          const heads = openHeads.get(job.projectId);
          if (!heads || job.taskId !== attempt.id) continue;
          if (heads.get(job.iid) !== job.head) job.status = "obsolete";
          else if (job.status === "obsolete") job.status = "failed";
        }
        return page.next;
      }, context);
    } while (cursor);
  }
  async function retry(harness: Harness, key: string, context: Context) {
    await harness.commit(async (tx) => {
      const deployment = await tx.doc(Deployment);
      const conversationId = deployment.jobs[key];
      if (!conversationId) throw new Error("Unknown review key");
      const job = await tx.doc(Review, conversationId);
      const previous = job.taskId ? await tx.task(job.taskId) : undefined;
      if (previous?.state.status !== "terminal") throw new Error("Review is not terminal");
      if (job.status === "obsolete") throw new Error("Review is obsolete");
      if (job.status !== "failed" && job.status !== "incomplete" && previous.state.outcome.status === "completed") throw new Error("Review is neither failed nor incomplete");
      if (job.status === "incomplete") {
        job.body = null; job.noteId = null;
      }
      if (job.body === null) {
        delete job.incomplete; delete job.wrapUpSubmitted;
        // A fresh retry that fails before preparation must not continue the old transcript.
        job.modelConversation = null;
      }
      job.error = null; job.status = "queued";
      job.taskId = await tx.createTask(task, null, { conversationId, ownership: { kind: "conversation" } });
    }, context);
  }
  async function continueReview(harness: Harness, key: string, expectedTaskId: number, context: Context): Promise<boolean> {
    const deployment = await harness.snapshot(Deployment, context);
    const conversationId = deployment?.jobs[key];
    if (!conversationId) return false;
    const job = await harness.snapshot(Review, conversationId, context);
    if (!job || job.taskId !== expectedTaskId) return false;
    const previous = await harness.getTask(job.taskId!, context);
    const candidate = await findContinuation(harness, config, job, previous?.state, context);
    if (!candidate) return false;
    return harness.commit(async (tx) => {
      const record = await tx.doc(Review, conversationId);
      if (record.taskId !== expectedTaskId || !failedReview((await tx.task(record.taskId!))?.state) ||
          !await unchangedContinuation(tx, record, candidate)) return false;
      const taskId = await tx.createTask(task, "continue", { conversationId, ownership: { kind: "conversation" } });
      if (candidate.kind === "model") {
        // A native fork preserves Pi's context while giving the new task ownership
        // of model/tool work. The terminal predecessor cannot own its cancellation.
        const child = await tx.forkConversation(candidate.source, candidate.at, { ownership: { kind: "task", taskId } });
        (await tx.doc(Repositories, child.id)).repositories = candidate.restore.repositories;
        record.modelConversation = child.id;
      }
      record.taskId = taskId;
      record.error = null;
      record.status = "queued";
      return true;
    }, context);
  }
  return { task, initialize, reconcile, retry, continueReview, beforeRequest: requests.beforeRequest };
}
