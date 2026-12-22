import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { InboxDoc, LiveDoc, type ConversationId, type EntryId, type Harness, type TaskState, type Tx } from "@earendil-works/pi-durable";
import type { Config } from "./config.js";
import { Repositories, type Job } from "./state.js";
import { guestWorkspaces, type PreparedWorkspace } from "./workspace.js";

export type Continuation = { kind: "publication" } | {
  kind: "model"; source: ConversationId; at: EntryId; restore: PreparedWorkspace;
};

export function failedReview(state: TaskState<unknown, unknown> | undefined): boolean {
  return state?.status === "terminal" && state.outcome.status !== "completed";
}

/** Local eligibility only; the workflow revalidates GitLab and fetches the recorded commits. */
export async function findContinuation(harness: Harness, config: Config, job: Job, state: TaskState<unknown, unknown> | undefined, context: Context): Promise<Continuation | undefined> {
  if (job.status === "obsolete" || !failedReview(state) || !config.authorized_repositories.includes(job.projectPath)) return;
  if (job.body !== null) return { kind: "publication" };
  if (!job.modelConversation || !job.cwd || !job.mergeBase || !job.targetBranch) return;
  const source = await harness.conversation(job.modelConversation, context);
  if (!source) return;
  const repositories = (await harness.snapshot(Repositories, source.id, context))?.repositories;
  const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  const root = join(guestWorkspaces, job.key);
  if (!repositories || !revision.test(job.mergeBase) || repositories.length !== config.authorized_repositories.length ||
      new Set(repositories.map(repo => repo.path)).size !== repositories.length ||
      repositories.some(repo => !config.authorized_repositories.includes(repo.path) || !revision.test(repo.head) ||
        !/^repo-[1-9][0-9]*$/.test(repo.cwd.slice(root.length + 1)) || !repo.cwd.startsWith(root + "/")) ||
      job.cwd !== join(root, `repo-${job.projectId}`) ||
      !repositories.some(repo => repo.path === job.projectPath && repo.cwd === job.cwd && repo.head === job.head)) return;
  const live = await harness.snapshot(LiveDoc, source.id, context);
  const inbox = await harness.snapshot(InboxDoc, source.id, context);
  if (live?.run || live?.compactions?.length || inbox?.items.length ||
      (await harness.inspect(context)).tasks.some(task => task.record.conversationId === source.id)) return;
  // Pi derives context, including compaction, excluded errors and missing tool results.
  const at = (await source.entries({ order: "descending" }, 1, undefined, context)).items[0]?.id;
  if (!at) return;
  const view = await source.context(context, { at });
  const last = view.messages.findLast(message => message.role !== "system");
  if (last?.role !== "user" && last?.role !== "toolResult") return;
  return { kind: "model", source: source.id, at, restore: {
    cwd: job.cwd, mergeBase: job.mergeBase, repositories: repositories.map(repo => ({ ...repo })),
  } };
}

/** Recheck the context used for eligibility before atomically admitting its successor. */
export async function unchangedContinuation(tx: Tx, job: Job, candidate: Continuation): Promise<boolean> {
  if (job.status === "obsolete") return false;
  if (candidate.kind === "publication") return job.body !== null;
  if (job.body !== null || job.modelConversation !== candidate.source ||
      await tx.latestEntryId(candidate.source) !== candidate.at) return false;
  const live = await tx.doc(LiveDoc, candidate.source);
  const inbox = await tx.doc(InboxDoc, candidate.source);
  if (live.run || live.compactions?.length || inbox.items.length) return false;
  for (const status of ["pending", "running", "waiting", "sleeping", "completing"] as const) {
    if ((await tx.scanTasks({ conversationId: candidate.source, status }, 1)).items.length) return false;
  }
  return JSON.stringify((await tx.doc(Repositories, candidate.source)).repositories) === JSON.stringify(candidate.restore.repositories);
}
