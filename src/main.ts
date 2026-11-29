import { chmod, lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { containsPath, loadConfig, type Config } from "./config.js";
import { Deployment, Review } from "./state.js";

async function privateFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0) throw new Error("Configuration and state files must be service-owned and mode 0600");
}
async function protectedAncestors(path: string, traversable = false) {
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.uid !== 0 || ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0)) throw new Error("Private paths require root-owned ancestors that review tools cannot replace");
    if (traversable && (stat.mode & 0o001) === 0) throw new Error("Workspace ancestors must be traversable by review tools");
    if (dirname(dir) === dir) break;
  }
}
async function preparePaths(config: Config, configPath: string) {
  if (process.getuid?.() !== 0) throw new Error("Run the service in its container: it needs UID 0 to launch credential-free UID 65532 tools");
  await privateFile(configPath);
  const state = dirname(config.database_path);
  await mkdir(state, { recursive: true, mode: 0o700 });
  const stat = await lstat(state);
  if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o077) !== 0) throw new Error("State directory must be root-owned mode 0700");
  const created = await mkdir(config.review_workspace_path, { recursive: true, mode: 0o711 });
  if (created) await chmod(config.review_workspace_path, 0o711);
  await protectedAncestors(dirname(configPath));
  await protectedAncestors(state);
  await protectedAncestors(config.review_workspace_path, true);
  const work = await lstat(config.review_workspace_path);
  if (!work.isDirectory() || work.uid !== 0 || (work.mode & 0o022) !== 0 || (work.mode & 0o111) !== 0o111) throw new Error("Workspace parent must be root-owned, traversable and not group/world-writable");
  const realState = await realpath(state);
  const realWork = await realpath(config.review_workspace_path);
  if (containsPath(realState, realWork) || containsPath(realWork, realState) || containsPath(realWork, await realpath(configPath))) throw new Error("Keep workspaces separate from private state and configuration");
  for (const suffix of ["", "-wal", "-shm"]) {
    try { await privateFile(config.database_path + suffix); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== "--config" || !args[1] || args.length > 4) throw new Error("Usage: node dist/src/main.js --config FILE [run|status|retry KEY]");
  const path = resolve(args[1]);
  const command = args[2] ?? "run";
  if (!["run", "status", "retry"].includes(command) || (command === "retry") !== (args[3] !== undefined)) throw new Error("Usage: node dist/src/main.js --config FILE [run|status|retry KEY]");
  const config = await loadConfig(path);
  process.umask(0o077);
  if (command === "status") {
    await lstat(config.database_path); // A status query must not create a fresh database.
    const harness = await Harness.open(await openNodeSqliteStorage(config.database_path), {
      models: createModels(), registry: createRegistry(), readOnly: true,
    }, BACKGROUND_CONTEXT);
    try {
      const deployment = await harness.snapshot(Deployment, BACKGROUND_CONTEXT);
      const rows = [];
      for (const [key, id] of Object.entries(deployment?.jobs ?? {})) {
        const job = (await harness.snapshot(Review, id, BACKGROUND_CONTEXT))!;
        const task = job.taskId ? await harness.getTask(job.taskId, BACKGROUND_CONTEXT) : undefined;
        rows.push({ key, project: job.projectPath, mr: job.iid, head: job.head, status: job.status,
          task_status: task?.state.status, outcome: task?.state.status === "terminal" ? task.state.outcome.status : undefined,
          error: job.error });
      }
      console.log(JSON.stringify(rows, null, 2));
    } finally { await harness.close(BACKGROUND_CONTEXT); }
    return;
  }
  await preparePaths(config, path);
  // Exec in place: the service itself retains flock's descriptor until exit, even
  // on SIGKILL. No stale PID file and no second writable harness for offline retry.
  if (!process.execve) throw new Error("This service requires Node.js 24+ on Linux");
  process.execve("/usr/bin/flock", ["flock", "--exclusive", "--nonblock", "--no-fork", "--conflict-exit-code", "75",
    `${config.database_path}.lock`, process.execPath, fileURLToPath(new URL("./service.js", import.meta.url)),
    path, command, ...(args[3] ? [args[3]] : []),
  ], Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)));
}

main().catch((error: unknown) => {
  // Application errors never include request/response bodies or configuration values.
  console.error(error instanceof Error ? error.message : "Wormtamer failed");
  process.exitCode = 1;
});
