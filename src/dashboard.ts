import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskOutcome, TaskState } from "@earendil-works/pi-durable";
import type { Config } from "./config.js";
import { Deployment, Review, type ReviewStatus } from "./state.js";
import { html, css } from "./dashboard/page.js";

export type DashboardReview = {
  key: string;
  project: string;
  mr: number;
  head: string;
  status: ReviewStatus;
  workflowStatus: ReviewStatus;
  taskStatus: TaskState<unknown, unknown>["status"] | null;
  outcome: TaskOutcome<unknown>["status"] | null;
  error: string | null;
  startedAt: number | null;
  endedAt: number | null;
  url: string;
  reviewUrl: string | null;
};
export type DashboardData = { refreshedAt: number; repositories: string[]; reviews: DashboardReview[] };

async function status(harness: Harness, config: Config, context: Context): Promise<DashboardData> {
  const deployment = await harness.snapshot(Deployment, context);
  const reviews: DashboardReview[] = [];
  for (const [key, id] of Object.entries(deployment?.jobs ?? {})) {
    const job = await harness.snapshot(Review, id, context);
    if (!job) throw new Error("Review state unavailable");
    const task = job.taskId ? await harness.getTask(job.taskId, context) : undefined;
    const outcome = task?.state.outcome?.status ?? null;
    const failed = outcome !== null && outcome !== "completed";
    const url = `${config.gitlab.base_url}/${job.projectPath.split("/").map(encodeURIComponent).join("/")}/-/merge_requests/${job.iid}`;
    // Deliberately project metadata only: never serialize a document, task diagnostic,
    // model response, workspace path, or configuration object into the HTTP response.
    reviews.push({
      key, project: job.projectPath, mr: job.iid, head: job.head,
      status: failed ? "failed" : job.status, workflowStatus: job.status,
      taskStatus: task?.state.status ?? null, outcome,
      error: job.error ?? (failed ? `task_${outcome}` : null),
      startedAt: task?.startedAt ?? null, endedAt: task?.endedAt ?? null,
      url, reviewUrl: job.noteId === null ? null : `${url}#note_${job.noteId}`,
    });
  }
  return { refreshedAt: Date.now(), repositories: config.authorized_repositories, reviews };
}

export async function startDashboard(config: Config, harness: Harness, context: Context) {
  const script = await readFile(new URL("./dashboard/browser.js", import.meta.url), "utf8");
  // Share simultaneous refreshes without keeping a second state store or a stale cache.
  let pending: Promise<DashboardData> | undefined;
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const send = (code: number, type: string, body: string) => {
      response.writeHead(code, { "Content-Type": `${type}; charset=utf-8` });
      response.end(request.method === "HEAD" ? undefined : body);
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      send(405, "text/plain", "Method not allowed");
      return;
    }
    const path = request.url?.split("?")[0];
    if (path === "/") send(200, "text/html", html);
    else if (path === "/dashboard.css") send(200, "text/css", css);
    else if (path === "/dashboard.js") send(200, "text/javascript", script);
    else if (path === "/api/status") {
      pending ??= status(harness, config, context).finally(() => { pending = undefined; });
      void pending.then(
        (data) => send(200, "application/json", JSON.stringify(data)),
        () => send(503, "application/json", JSON.stringify({ error: "Review state unavailable" })),
      );
    } else send(404, "text/plain", "Not found");
  });
  await new Promise<void>((resolve, reject) => {
    const failed = () => reject(new Error("Cannot bind dashboard listen_address"));
    server.once("error", failed);
    server.listen(config.listen_address!, () => {
      server.removeListener("error", failed);
      resolve();
    });
  });
  return {
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
