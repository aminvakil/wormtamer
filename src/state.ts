import { randomUUID } from "node:crypto";
import { defineDoc, type ConversationId, type TaskId } from "@earendil-works/pi-durable";

export const Deployment = defineDoc<{
  instance: string;
  installation: string;
  jobs: Record<string, ConversationId>;
  published: Record<string, ConversationId>;
  active: ConversationId | null;
}>({
  kind: "wormtamer.deployment", version: 1, scope: "session",
  initial: () => ({ instance: "", installation: randomUUID(), jobs: {}, published: {}, active: null }),
  checkpointWhen: () => true,
});

export type ReviewStatus = "queued" | "waiting_ci" | "reviewing" | "publishing" | "completed" | "equivalent" | "obsolete" | "failed";
export type RepositoryContext = { path: string; cwd: string; head: string };
export type Job = {
  key: string; projectPath: string; projectId: number; iid: number; head: string; notBefore: number;
  taskId: TaskId<null> | null; status: ReviewStatus; error: string | null;
  patchId: string | null; body: string | null; noteId: number | null; canonical: ConversationId | null;
  modelConversation: ConversationId | null; cwd: string | null; mergeBase: string | null; targetBranch: string | null;
  repositories: RepositoryContext[];
};
export const Review = defineDoc<Job>({
  kind: "wormtamer.review", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ key: "", projectPath: "", projectId: 0, iid: 0, head: "", notBefore: 0, taskId: null,
    status: "queued", error: null, patchId: null, body: null, noteId: null, canonical: null,
    modelConversation: null, cwd: null, mergeBase: null, targetBranch: null, repositories: [] }),
  checkpointWhen: () => true,
});
export const Repositories = defineDoc<{ repositories: RepositoryContext[] }>({
  kind: "wormtamer.repositories", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ repositories: [] }), checkpointWhen: () => true,
});
