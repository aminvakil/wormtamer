import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
  AssistantEntry, GenerationTask, LiveDoc,
  type ConversationId, type Cursor, type EntryId, type GenerationCheckpoint, type HookApi, type Storage, type SubmissionId, type Tx,
} from "@earendil-works/pi-durable";

export type Investigation = {
  submission: SubmissionId;
  startedAt: number;
  deadline: number;
  afterEntry?: EntryId;
};

export const MODEL_LATENCY_ALLOWANCE_MS = 30_000;
export const MODEL_LATENCY_THRESHOLD_MS = 120_000;

export function createRequestTiming(storage: Storage) {
  // A reopened harness must not charge an interrupted request's downtime. Old
  // memos remain durable, but only this incarnation's live request can earn credit.
  const prefix = `wormtamer.requestStarted:${randomUUID()}:`;

  const requestKey = (checkpoint: Extract<GenerationCheckpoint, { phase: "request" }>) =>
    `${prefix}${checkpoint.attempt}:${checkpoint.cutoff}`;

  async function beforeRequest(api: HookApi, context: Context) {
    const task = await storage.task(api.taskId, context);
    if (task?.kind !== GenerationTask.definition.name || task.state.status !== "running") return;
    const checkpoint = task.state.checkpoint as GenerationCheckpoint;
    // Overflow compaction can reuse an attempt number with a new context cutoff.
    if (checkpoint.phase === "request") await api.memo(requestKey(checkpoint), api.now(), context);
  }

  async function slowTime(tx: Tx, conversation: ConversationId, investigation: Investigation, now: number): Promise<number> {
    const until = Math.min(now, investigation.deadline);
    const credit = (start: number, duration: number) => {
      if (!Number.isFinite(start) || !Number.isFinite(duration) || start < investigation.startedAt) return 0;
      return Math.max(0, Math.min(duration, until - start) - MODEL_LATENCY_ALLOWANCE_MS);
    };
    let total = 0;
    let cursor: Cursor | undefined;
    do {
      // Raw entries survive compaction. The admission boundary excludes history
      // inherited by an explicit continuation's fork, regardless of timestamps.
      const page = await tx.scanEntries({ conversationId: conversation, minEntryId: investigation.afterEntry, order: "ascending" }, 200, cursor);
      for (const entry of page.items) {
        if (entry.id === investigation.afterEntry || !AssistantEntry.is(entry)) continue;
        const message = entry.model?.[0];
        if (message?.role === "assistant" && message.durationMs !== undefined) total += credit(message.timestamp, message.durationMs);
      }
      cursor = page.next;
    } while (cursor);

    const live = await tx.doc(LiveDoc, conversation);
    const task = live.run ? await tx.task(live.run.taskId) : undefined;
    if (task?.kind === GenerationTask.definition.name && task.state.status === "running" && !task.abortRequested) {
      const checkpoint = task.state.checkpoint as GenerationCheckpoint;
      if (checkpoint.phase === "request") {
        const startedAt = task.memos?.[requestKey(checkpoint)];
        // The request may not have produced even one token. Neither a missing
        // timestamp nor time in tools, compaction, or retry backoff earns credit.
        if (typeof startedAt === "number") total += credit(startedAt, now - startedAt);
      }
    }
    return total;
  }

  return { beforeRequest, slowTime };
}
