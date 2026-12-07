import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
  AssistantEntry, configure, defineTask, SubmissionSettled,
  type AgentChange, type Harness, type NextTaskState, type PhaseHandler,
  type RunningTask, type Storage, type SubmissionRecord, type TaskRuntime, type Tx,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Config } from "./config.js";
import { GitLabError, type GitLab, type Project, type MergeRequest } from "./gitlab.js";
import { WorkspaceError, type Workspace } from "./workspace.js";
import { ReviewError, rejectSecrets, validateReview } from "./safety.js";
import { projectGuidelines, reviewPrompt, wrapUpPrompt } from "./prompts.js";
import { Deployment, Review, Repositories, type Job, type ReviewStatus } from "./state.js";
import { failedReview, findContinuation, unchangedContinuation } from "./continuation.js";
import { createRequestTiming, MODEL_LATENCY_THRESHOLD_MS, type Investigation } from "./review-budget.js";

export type Log = (level: "debug" | "info" | "warn" | "error", event: string, fields?: Record<string, string | number>) => void;
type Phase = "gate" | "prepare" | "restore" | "continue" | "generate" | "answer" | "extended_answer" | "wrap_up" | "wrap_up_answer" | "publish" | "finish";
type Checkpoint = { phase: Phase; attempt: number; patchWaited?: boolean; outcome?: ReviewStatus; investigation?: Investigation };
type Input = null | "continue";
type Runtime = TaskRuntime<Input, Checkpoint, null, object>;
type Running = RunningTask<Input, Checkpoint, null>;
export type WorkflowDependencies = {
  config: Config;
  gitlab: Pick<GitLab, "project" | "openMergeRequests" | "mergeRequest" | "ciReady" | "patchId" | "findNote" | "publishNote">;
  workspace: Pick<Workspace, "prepare" | "remove">;
  environments: { env(cwd: string): ExecutionEnv; release(cwd: string): Promise<void> };
  agent: AgentChange;
  log: Log;
};
const mrKey = (job: Job) => `${job.projectId}/${job.iid}`;

export function createWorkflow(deps: WorkflowDependencies, storage: Storage) {
  const { config, gitlab, workspace, environments, log } = deps;
  const timing = { ci: 60_000, slot: 5_000, retry: 5_000, review: 10 * 60_000, answerPoll: 5_000, wrapUp: 2 * 60_000 };
  const requests = createRequestTiming(storage);
  const secrets = [config.gitlab.personal_access_token, config.gemini.api_key];
  const jobOf = async (runtime: Runtime, context: Context) => {
    const job = await runtime.snapshot(Review, runtime.conversationId, context);
    if (!job) throw new ReviewError("review_state_missing");
    return job as Job;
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
  async function finish(runtime: Runtime, outcome: ReviewStatus, context: Context) {
    await runtime.commit(() => ({ status: "running", checkpoint: { phase: "finish", attempt: 0, outcome } }), context);
  }
  async function pauseDraft(task: Running, runtime: Runtime, context: Context, mr: MergeRequest): Promise<boolean> {
    if (!mr.draft) return false;
    await runtime.commit(async (tx) => {
      const deployment = await tx.doc(Deployment);
      const job = await tx.doc(Review, runtime.conversationId);
      if (deployment.active === runtime.conversationId) deployment.active = null;
      job.status = job.body === null ? "queued" : "publishing";
      return { status: "sleeping", until: runtime.now() + timing.ci, checkpoint: task.state.checkpoint };
    }, context);
    return true;
  }
  async function acquireSlot(task: Running, runtime: Runtime, context: Context): Promise<boolean> {
    let acquired = false;
    await runtime.commit(async (tx) => {
      const deployment = await tx.doc(Deployment);
      if (deployment.active && deployment.active !== runtime.conversationId) {
        const holder = await tx.doc(Review, deployment.active);
        const holderTask = holder.taskId ? await tx.task(holder.taskId) : undefined;
        if (holderTask && holderTask.state.status !== "terminal") return {
          status: "sleeping", until: runtime.now() + timing.slot, checkpoint: task.state.checkpoint,
        };
      }
      deployment.active = runtime.conversationId;
      (await tx.doc(Review, runtime.conversationId)).status = "reviewing";
      acquired = true;
    }, context);
    return acquired;
  }
  async function saveAnswer(tx: Tx, runtime: Runtime, settled: SubmissionRecord | undefined, key: "answer" | "wrap_up_answer"): Promise<NextTaskState<Checkpoint, null> | undefined> {
    if (!settled || settled.status === "queued" || settled.status === "placed") return;
    if (settled.status !== "done" || (settled.type !== "input" && settled.type !== "continue")) {
      throw new ReviewError(key === "answer" ? "model_run_failed" : "review_wrap_up_failed");
    }
    const answer = await tx.entry(AssistantEntry, settled.answer);
    const message = answer?.model?.[0];
    if (message?.role !== "assistant" || message.stopReason !== "stop" || message.content.some((part) => part.type === "toolCall")) throw new ReviewError("incomplete_review");
    const text = message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    const record = await tx.doc(Review, runtime.conversationId);
    record.body = validateReview(text, secrets);
    record.status = "publishing";
    const deployment = await tx.doc(Deployment);
    if (deployment.active === runtime.conversationId) deployment.active = null;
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
      try {
        await body(task, runtime, context, await jobOf(runtime, context));
      } catch (error) {
        if (runtime.signal.aborted) throw error;
        if ((error instanceof ReviewError && error.category === "obsolete") ||
            (error instanceof GitLabError && ["merge_request_head_changed", "merge_request_not_open"].includes(error.category)) ||
            (error instanceof WorkspaceError && error.category === "repository_head_mismatch")) {
          await finish(runtime, "obsolete", context);
          return;
        }
        const known = error instanceof ReviewError || error instanceof GitLabError || error instanceof WorkspaceError;
        const category = known ? error.category : "review_internal_error";
        const attempt = task.state.checkpoint.attempt + 1;
        log("warn", "review_error", { key: (await jobOf(runtime, context)).key, category });
        if (known && error.retryable && attempt < 5) {
          const retryAfter = error instanceof GitLabError ? error.retryAfterMs : 0;
          await runtime.commit(async (tx) => {
            const deployment = await tx.doc(Deployment);
            if (deployment.active === runtime.conversationId) deployment.active = null;
            const job = await tx.doc(Review, runtime.conversationId);
            if (job.body === null) job.status = "queued";
            return { status: "sleeping", until: runtime.now() + Math.max(retryAfter, Math.min(timing.retry * 2 ** (attempt - 1), 300_000)), checkpoint: { ...task.state.checkpoint, attempt } };
          }, context);
          return;
        }
        await runtime.commit(async (tx) => {
          const job = await tx.doc(Review, runtime.conversationId);
          job.error = category;
          if (task.state.checkpoint.phase === "finish") {
            job.status = "failed";
            const deployment = await tx.doc(Deployment);
            if (deployment.active === runtime.conversationId) deployment.active = null;
            return { status: "terminal", outcome: { status: "failed", error: { message: category } } };
          }
          return { status: "running", checkpoint: { phase: "finish", attempt: 0, outcome: "failed" } };
        }, context);
      }
    };
  }
  const task = defineTask<Input, Checkpoint, null>({
    name: "wormtamer.review", version: 1, initial: () => ({ phase: "gate", attempt: 0 }),
    phases: {
      gate: guarded(async (task, runtime, context, job) => {
        const { project, mr } = await current(job, runtime.signal);
        if (await pauseDraft(task, runtime, context, mr)) return;
        const found = await gitlab.findNote(project, mr, await marker(job, runtime, context), runtime.signal);
        if (found !== null) {
          await runtime.commit(async (tx) => { (await tx.doc(Review, runtime.conversationId)).noteId = found; }, context);
          await finish(runtime, job.incomplete ? "incomplete" : "completed", context);
          return;
        }
        if (job.body !== null) {
          await runtime.commit(() => ({ status: "running", checkpoint: { phase: "publish", attempt: 0 } }), context);
          return;
        }
        if (config.wait_on_ci && !await gitlab.ciReady(project, mr, runtime.signal)) {
          await runtime.commit(async (tx) => {
            (await tx.doc(Review, runtime.conversationId)).status = "waiting_ci";
            return { status: "sleeping", until: runtime.now() + timing.ci, checkpoint: task.state.checkpoint };
          }, context);
          return;
        }
        if (task.input === "continue") {
          if (!await acquireSlot(task, runtime, context)) return;
          await runtime.commit(() => ({ status: "running", checkpoint: { phase: "restore", attempt: 0 } }), context);
          return;
        }
        let patchId: string | null;
        try { patchId = await gitlab.patchId(project, mr, runtime.signal); }
        catch (error) {
          if (!(error instanceof GitLabError) || error.category !== "merge_request_patch_id_pending") throw error;
          if (!task.state.checkpoint.patchWaited) {
            await runtime.sleepUntil(runtime.now() + timing.ci, { ...task.state.checkpoint, patchWaited: true }, context);
            return;
          }
          patchId = null; // Optional equivalence must not prevent a review indefinitely.
        }
        await runtime.commit(async (tx) => {
          const deployment = await tx.doc(Deployment);
          const record = await tx.doc(Review, runtime.conversationId);
          const canonicalId = deployment.published[mrKey(job)];
          const canonical = canonicalId ? await tx.doc(Review, canonicalId) : undefined;
          record.patchId = patchId;
          if (patchId && canonical?.status === "completed" && !canonical.incomplete && canonical.body !== null && canonical.patchId === patchId) {
            return { status: "running", checkpoint: { phase: "finish", attempt: 0, outcome: "equivalent" } };
          }
          if (deployment.active && deployment.active !== runtime.conversationId) {
            const active = await tx.doc(Review, deployment.active);
            const activeTask = active.taskId ? await tx.task(active.taskId) : undefined;
            if (activeTask && activeTask.state.status !== "terminal") {
              return { status: "sleeping", until: runtime.now() + timing.slot, checkpoint: task.state.checkpoint };
            }
          }
          deployment.active = runtime.conversationId;
          record.status = "reviewing";
          return { status: "running", checkpoint: { phase: "prepare", attempt: 0 } };
        }, context);
      }),
      prepare: guarded(async (task, runtime, context, job) => {
        const { project, mr } = await current(job, runtime.signal);
        if (await pauseDraft(task, runtime, context, mr) || !await acquireSlot(task, runtime, context)) return;
        const projects: Project[] = [];
        for (const path of config.authorized_repositories) projects.push(await gitlab.project(path, runtime.signal));
        const prepared = await workspace.prepare(job.key, project, mr, projects, runtime.signal);
        await runtime.commit(async (tx) => {
          const record = await tx.doc(Review, runtime.conversationId);
          record.cwd = prepared.cwd; record.mergeBase = prepared.mergeBase; record.targetBranch = mr.targetBranch;
          const child = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } });
          await configure(tx, child.id, { ...deps.agent, cwd: prepared.cwd });
          (await tx.doc(Repositories, child.id)).repositories = prepared.repositories.map((repo) => ({ ...repo }));
          record.modelConversation = child.id;
          return { status: "running", checkpoint: { phase: "generate", attempt: 0 } };
        }, context);
      }),
      restore: guarded(async (task, runtime, context, job) => {
        const { project, mr } = await current(job, runtime.signal);
        if (await pauseDraft(task, runtime, context, mr) || !await acquireSlot(task, runtime, context)) return;
        const saved = await runtime.snapshot(Repositories, job.modelConversation!, context);
        if (!saved?.repositories.length || !job.cwd || !job.mergeBase) throw new ReviewError("review_not_continuable");
        const projects: Project[] = [];
        for (const path of config.authorized_repositories) projects.push(await gitlab.project(path, runtime.signal));
        await environments.release(job.cwd);
        await workspace.prepare(job.key, project, mr, projects, runtime.signal, {
          cwd: job.cwd, mergeBase: job.mergeBase, repositories: saved.repositories.map(repo => ({ ...repo })),
        });
        await runtime.commit(async (tx) => {
          await configure(tx, job.modelConversation!, {
            ...deps.agent, cwd: job.cwd!, ...(job.incomplete ? { tools: [], maxTurns: 1 } : {}),
          });
          (await tx.doc(Repositories, job.modelConversation!)).restored = true;
          return { status: "running", checkpoint: {
            phase: job.incomplete && !job.wrapUpSubmitted ? "wrap_up" : "continue", attempt: 0,
          } };
        }, context);
      }),
      continue: guarded(async (task, runtime, context, job) => {
        const { mr } = await current(job, runtime.signal);
        if (await pauseDraft(task, runtime, context, mr) || !await acquireSlot(task, runtime, context)) return;
        const child = (await runtime.conversation(job.modelConversation!, context))!;
        const key = job.incomplete ? "wrap_up_answer" : "answer";
        await runtime.commit(async (tx) => {
          const afterEntry = await tx.latestEntryId(child.id);
          const startedAt = runtime.now();
          const deadline = startedAt + (job.incomplete ? timing.wrapUp : timing.review);
          const submission = await child.admit(tx, { type: "continue", requestId: `continue:${runtime.taskId}`,
            notify: { taskId: runtime.taskId, key } });
          (await tx.doc(Review, runtime.conversationId)).status = job.incomplete ? "wrapping_up" : "reviewing";
          return { status: "sleeping", until: deadline,
            signals: [SubmissionSettled.key(key)], checkpoint: { phase: key, attempt: 0,
              ...(!job.incomplete ? { investigation: { submission, startedAt, deadline, ...(afterEntry ? { afterEntry } : {}) } } : {}),
            } };
        }, context);
      }),
      generate: guarded(async (task, runtime, context, job) => {
        const { mr } = await current(job, runtime.signal);
        if (await pauseDraft(task, runtime, context, mr) || !await acquireSlot(task, runtime, context)) return;
        const child = (await runtime.conversation(job.modelConversation!, context))!;
        const guidelines = await projectGuidelines(environments.env(job.cwd!), context);
        const prompt = reviewPrompt(job.targetBranch!, job.mergeBase!, guidelines);
        rejectSecrets(prompt, secrets);
        // Admission, deadline, and the parent's wait checkpoint survive together.
        await runtime.commit(async (tx) => {
          const afterEntry = await tx.latestEntryId(child.id);
          const startedAt = runtime.now();
          const deadline = startedAt + timing.review;
          const submission = await child.admit(tx, { type: "input", requestId: "review", content: prompt,
            notify: { taskId: runtime.taskId, key: "answer" } });
          return { status: "sleeping", until: deadline, signals: [SubmissionSettled.key("answer")],
            checkpoint: { phase: "answer", attempt: 0,
              investigation: { submission, startedAt, deadline, ...(afterEntry ? { afterEntry } : {}) },
            } };
        }, context);
      }),
      answer: guarded(async (task, runtime, context, job) => {
        const investigation = task.state.checkpoint.investigation;
        const signal = await runtime.readSignal(SubmissionSettled, "answer", context);
        let extension: { slowModelMs: number; deadline: number } | undefined;
        await runtime.commit(async (tx) => {
          const settled = investigation ? await tx.submission(investigation.submission) : signal?.kind === "value" ? signal.value : undefined;
          if (investigation && !settled) throw new ReviewError("review_state_missing");
          const answered = await saveAnswer(tx, runtime, settled, "answer");
          if (answered) return answered;
          // A late wake cannot move the absolute twenty-minute investigation cap.
          if (investigation && runtime.now() < investigation.deadline + timing.review) {
            const slowModelMs = await requests.slowTime(tx, job.modelConversation!, investigation, runtime.now());
            if (slowModelMs >= MODEL_LATENCY_THRESHOLD_MS) {
              const deadline = investigation.deadline + timing.review;
              extension = { slowModelMs, deadline };
              // The original signal key expired. Poll the same submission without
              // aborting or resubmitting the model work, using durable sleeps.
              return { status: "sleeping", until: Math.min(runtime.now() + timing.answerPoll, deadline),
                checkpoint: { phase: "extended_answer", attempt: 0, investigation: { ...investigation, deadline } } };
            }
          }
          return beginWrapUp(tx, runtime);
        }, context);
        if (extension) log("info", "review_extended", { key: job.key, ...extension });
      }),
      extended_answer: guarded(async (task, runtime, context) => {
        const investigation = task.state.checkpoint.investigation!;
        await runtime.commit(async (tx) => {
          const settled = await tx.submission(investigation.submission);
          if (!settled) throw new ReviewError("review_state_missing");
          const answered = await saveAnswer(tx, runtime, settled, "answer");
          if (answered) return answered;
          if (runtime.now() < investigation.deadline) return {
            status: "sleeping", until: Math.min(runtime.now() + timing.answerPoll, investigation.deadline), checkpoint: task.state.checkpoint,
          };
          return beginWrapUp(tx, runtime);
        }, context);
      }),
      wrap_up: guarded(async (_task, runtime, context, job) => {
        const child = (await runtime.conversation(job.modelConversation!, context))!;
        await child.abort(context, { background: true });
        rejectSecrets(wrapUpPrompt, secrets);
        // Abort happens only before this atomic admission/checkpoint. Recovery of
        // an admitted wrap-up goes straight to its wait, never back to abort.
        await runtime.commit(async (tx) => {
          await configure(tx, child.id, { tools: [], maxTurns: 1 });
          await child.admit(tx, { type: "input", requestId: "wrap_up", content: wrapUpPrompt,
            notify: { taskId: runtime.taskId, key: "wrap_up_answer" } });
          (await tx.doc(Review, runtime.conversationId)).wrapUpSubmitted = true;
          return { status: "sleeping", until: runtime.now() + timing.wrapUp, signals: [SubmissionSettled.key("wrap_up_answer")],
            checkpoint: { phase: "wrap_up_answer", attempt: 0 } };
        }, context);
      }),
      wrap_up_answer: guarded(async (_task, runtime, context, job) => {
        const signal = await runtime.readSignal(SubmissionSettled, "wrap_up_answer", context);
        if (signal?.kind === "value") {
          await runtime.commit(tx => saveAnswer(tx, runtime, signal.value, "wrap_up_answer"), context);
          return;
        }
        const child = (await runtime.conversation(job.modelConversation!, context))!;
        await child.abort(context, { background: true });
        throw new ReviewError("review_wrap_up_deadline_exceeded");
      }),
      publish: guarded(async (task, runtime, context, job) => {
        const { project, mr } = await current(job, runtime.signal);
        if (await pauseDraft(task, runtime, context, mr)) return;
        const mark = await marker(job, runtime, context);
        const existing = await gitlab.findNote(project, mr, mark, runtime.signal);
        const notice = job.incomplete
          ? "> **Incomplete review:** The investigation reached its time limit. This review covers only the evidence gathered before it stopped and is not an approval of the changes. Other issues may remain.\n\n"
          : "";
        const body = `${notice}Review of \`${job.head}\`\n\n${validateReview(job.body!, secrets)}\n\n${mark}`;
        const noteId = existing ?? await gitlab.publishNote(project, mr, body, runtime.signal);
        await runtime.commit(async (tx) => {
          (await tx.doc(Review, runtime.conversationId)).noteId = noteId;
          return { status: "running", checkpoint: { phase: "finish", attempt: 0, outcome: job.incomplete ? "incomplete" : "completed" } };
        }, context);
      }),
      finish: guarded(async (task, runtime, context, job) => {
        const outcome = task.state.checkpoint.outcome!;
        if (job.modelConversation) {
          const child = await runtime.conversation(job.modelConversation, context);
          if (job.incomplete || outcome === "failed" || outcome === "obsolete") await child!.abort(context, { background: true });
          else await child!.waitForIdle(context);
        }
        if (job.cwd) await environments.release(job.cwd);
        await workspace.remove(job.key);
        await runtime.commit(async (tx) => {
          const deployment = await tx.doc(Deployment);
          const record = await tx.doc(Review, runtime.conversationId);
          record.status = outcome;
          if (deployment.active === runtime.conversationId) deployment.active = null;
          if (outcome === "completed" && !record.incomplete && record.body !== null && record.noteId !== null) deployment.published[mrKey(job)] = runtime.conversationId;
          return { status: "terminal", outcome: outcome === "failed" ? { status: "failed", error: { message: record.error ?? "review_failed" } } : { status: "completed", result: null } };
        }, context);
        log(outcome === "failed" ? "error" : "info", "review_finished", { key: job.key, outcome });
      }),
    },
    abort: async (_task, runtime, context) => {
      const job = await jobOf(runtime, context);
      if (job.modelConversation) await (await runtime.conversation(job.modelConversation, context))!.abort(context, { background: true });
      if (job.cwd) await environments.release(job.cwd);
      await workspace.remove(job.key);
      await runtime.commit(async (tx) => {
        const deployment = await tx.doc(Deployment);
        const record = await tx.doc(Review, runtime.conversationId);
        record.status = "failed"; record.error = "aborted";
        if (deployment.active === runtime.conversationId) deployment.active = null;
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
  }
  async function retry(harness: Harness, key: string, context: Context) {
    await harness.commit(async (tx) => {
      const deployment = await tx.doc(Deployment);
      const conversationId = deployment.jobs[key];
      if (!conversationId) throw new Error("Unknown review key");
      const job = await tx.doc(Review, conversationId);
      const previous = job.taskId ? await tx.task(job.taskId) : undefined;
      if (previous?.state.status !== "terminal") throw new Error("Review is not terminal");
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
