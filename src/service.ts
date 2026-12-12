// Internal entrypoint: main.ts execs this under the installation's OS writer lock.
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { loadConfig } from "./config.js";
import { startDashboard } from "./dashboard.js";
import { EnvironmentPool } from "./environment.js";
import { GitLab } from "./gitlab.js";
import { Workspace } from "./workspace.js";
import { createModelAccess } from "./model.js";
import { openReviewer } from "./runtime.js";
import type { Log } from "./workflow.js";

async function run() {
  const [path, command, key] = process.argv.slice(2);
  const config = await loadConfig(resolve(path!));
  process.umask(0o077);
  const levels = { debug: 0, info: 1, warn: 2, error: 3 };
  const log: Log = (level, event, fields = {}) => {
    if (levels[level] >= levels[config.log_level]) process.stderr.write(JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }) + "\n");
  };
  const models = await createModelAccess(config);
  const environments = new EnvironmentPool();
  const reviewer = await openReviewer(await openNodeSqliteStorage(config.database_path), models, {
    config, gitlab: new GitLab({ baseURL: config.gitlab.base_url, token: config.gitlab.personal_access_token }),
    workspace: new Workspace({ root: config.review_workspace_path, gitlabBaseURL: config.gitlab.base_url, gitlabToken: config.gitlab.personal_access_token }),
    environments, agent: { model: { provider: config.model.provider, modelId: config.model.id }, thinkingLevel: config.model.thinking_level }, log,
  });
  const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
  const stop = () => cancel();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  let dashboard: Awaited<ReturnType<typeof startDashboard>> | undefined;
  try {
    if (command === "retry") {
      await reviewer.retry(key!, context);
      log("info", "review_requeued", { key: key! });
      return;
    }
    if (config.listen_address) {
      dashboard = await startDashboard(config, reviewer.harness, reviewer.continueReview, context);
      log("info", "dashboard_listening", config.listen_address);
    }
    reviewer.harness.resume();
    log("info", "started");
    const poll = async () => {
      while (!context.abortSignal?.aborted) {
        await reviewer.reconcile(context);
        await delay(300_000, undefined, { signal: context.abortSignal });
      }
    };
    try {
      await Promise.race([
        poll(),
        reviewer.harness.closed.then((end) => { if (end.kind === "failed") throw new Error("Durable storage failed"); }),
      ]);
    } catch (error) {
      if (!context.abortSignal?.aborted) throw error;
    }
  } finally {
    cancel();
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    try { await dashboard?.close(); }
    finally {
      try { await reviewer.close(); }
      finally { await environments.close(); }
    }
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Wormtamer failed");
  process.exitCode = 1;
});
