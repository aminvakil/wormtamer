import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { MergeRequest, Project } from "./gitlab.js";

// Pi persists guest paths. Host volume paths never enter the VM.
export const guestWorkspaces = "/workspace";
export const workspaceArchive = "workspace.tar";
export const workspaceArchiveSize = "archive-size";
export const workspaceSize = "rootfs-size";

export interface PreparedWorkspace {
  cwd: string;
  mergeBase: string;
  repositories: Array<{ path: string; cwd: string; head: string }>;
}

export class WorkspaceError extends Error {
  constructor(readonly category: string, readonly retryable: boolean, options?: ErrorOptions) {
    super("Workspace operation failed", options);
    this.name = "WorkspaceError";
  }
}

interface WorkspaceOptions {
  root: string;
  gitlabBaseURL: string;
  gitlabToken: string;
}

const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const failed = (cause?: unknown) => new WorkspaceError("repository_preparation_failed", true, { cause });
const invalid = () => new WorkspaceError("repository_preparation_invalid", false);

export class Workspace {
  private readonly root: string;
  private readonly baseURL: string;
  private readonly token: string;

  constructor(options: WorkspaceOptions) {
    try {
      const base = new URL(options.gitlabBaseURL);
      if (!["http:", "https:"].includes(base.protocol) || base.username || base.password ||
          base.search || base.hash || !options.gitlabToken || !options.root) throw invalid();
      this.root = resolve(options.root);
      this.baseURL = base.href.replace(/\/+$/, "");
      this.token = options.gitlabToken;
    } catch {
      throw invalid();
    }
  }

  async prepare(key: string, project: Project, mr: MergeRequest, projects: Project[],
    { signal, restore, createArchive }: { signal?: AbortSignal; restore?: PreparedWorkspace; createArchive: boolean }): Promise<PreparedWorkspace> {
    this.validateKey(key);
    const deadline = AbortSignal.timeout(120_000);
    const stopped = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const check = () => {
      if (stopped.aborted) {
        throw new WorkspaceError(deadline.aborted ? "repository_preparation_timeout" : "repository_preparation_cancelled", true);
      }
    };
    const directory = join(this.root, key);
    const stage = join(directory, "staging");
    const root = join(guestWorkspaces, key);
    let preparing = false;
    try {
      check();
      const ids = new Set<number>();
      const paths = new Set<string>();
      for (const entry of projects) {
        if (!Number.isSafeInteger(entry.id) || entry.id <= 0 || ids.has(entry.id) || paths.has(entry.path) ||
            entry.path.split("/").length < 2 || !entry.path.split("/").every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part))) throw invalid();
        ids.add(entry.id);
        paths.add(entry.path);
      }
      if (!projects.some(entry => entry.id === project.id && entry.path === project.path && entry.defaultBranch === project.defaultBranch) ||
          mr.projectId !== project.id || !Number.isSafeInteger(mr.iid) || mr.iid <= 0 || !revision.test(mr.head)) throw invalid();
      if (restore && (restore.cwd !== join(root, `repo-${project.id}`) || !revision.test(restore.mergeBase) ||
          restore.repositories.length !== projects.length || new Set(restore.repositories.map(repo => repo.path)).size !== projects.length ||
          projects.some(entry => {
            const saved = restore.repositories.find(repo => repo.path === entry.path);
            return !saved || saved.cwd !== join(root, `repo-${entry.id}`) || !revision.test(saved.head) ||
              (entry.id === project.id && saved.head !== mr.head);
          }))) throw new WorkspaceError("repository_restore_invalid", false);

      // Rebuild only this key, including any staging left by an interrupted preparation.
      await this.remove(key, stopped);
      await mkdir(directory, { mode: 0o700 });
      preparing = true;
      await mkdir(stage, { mode: 0o700 });
      const setupHome = join(directory, ".setup");
      await mkdir(setupHome, { mode: 0o700 });
      const env: NodeJS.ProcessEnv = {
        PATH: "/usr/bin:/bin", HOME: setupHome, XDG_CONFIG_HOME: setupHome, TMPDIR: setupHome,
        LANG: "C", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "/bin/false", SSH_ASKPASS: "/bin/false",
      };
      const config = [
        ["http.followRedirects", "false"], ["http.proxy", ""], ["credential.helper", ""],
        ["core.hooksPath", "/dev/null"], ["core.askPass", "/bin/false"],
        ["protocol.allow", "never"], ["protocol.http.allow", "always"], ["protocol.https.allow", "always"],
        ["gc.auto", "0"], ["maintenance.auto", "false"], ["submodule.recurse", "false"],
      ];
      config.forEach(([name, value], index) => {
        env[`GIT_CONFIG_KEY_${index}`] = name;
        env[`GIT_CONFIG_VALUE_${index}`] = value;
      });
      env.GIT_CONFIG_COUNT = String(config.length);
      const authEnv = {
        ...env, GIT_CONFIG_COUNT: String(config.length + 1),
        [`GIT_CONFIG_KEY_${config.length}`]: "http.extraHeader",
        [`GIT_CONFIG_VALUE_${config.length}`]: `Authorization: Basic ${Buffer.from(`oauth2:${this.token}`).toString("base64")}`,
      };
      const git = async (cwd: string, args: string[], authenticated = false) => {
        check();
        return runCommand("git", cwd, args, stopped, authenticated ? authEnv : env);
      };
      const ensureCommit = async (cwd: string, head: string) => {
        try { await git(cwd, ["cat-file", "-e", `${head}^{commit}`]); }
        catch { await git(cwd, ["fetch", "--no-tags", "origin", head], true); }
        if ((await git(cwd, ["rev-parse", "--verify", `${head}^{commit}`])).trim() !== head) throw invalid();
      };
      const repositories: PreparedWorkspace["repositories"] = [];
      const remotes: Array<{ cwd: string; url: string }> = [];
      let mergeBase = restore?.mergeBase ?? "";
      for (const entry of projects) {
        const cwd = join(stage, `repo-${entry.id}`);
        const url = `${this.baseURL}/${entry.path.split("/").map(encodeURIComponent).join("/")}.git`;
        await git(stage, ["check-ref-format", `refs/heads/${entry.defaultBranch}`]);
        if (entry.id === project.id) await git(stage, ["check-ref-format", `refs/heads/${mr.targetBranch}`]);
        // No shallow or single-branch clone: all branch histories remain available to the agent.
        await git(stage, ["clone", "--no-checkout", "--template=", "--", url, cwd], true);
        this.validateConfig(await git(cwd, ["config", "--local", "--no-includes", "--null", "--list"]), url);
        let ref = `refs/remotes/origin/${entry.defaultBranch}`;
        if (entry.id === project.id) {
          ref = `refs/merge-requests/${mr.iid}/head`;
          await git(cwd, ["fetch", "--no-tags", "origin", `+${ref}:${ref}`], true);
        }
        let head = (await git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
        if (!revision.test(head)) throw failed();
        if (entry.id === project.id && head !== mr.head) throw new WorkspaceError("repository_head_mismatch", false);
        if (restore) {
          head = restore.repositories.find(repo => repo.path === entry.path)!.head;
          await ensureCommit(cwd, head);
        }
        await git(cwd, ["checkout", "--detach", head, "--"]);
        if (entry.id === project.id) {
          if (restore) {
            await ensureCommit(cwd, mergeBase);
            await git(cwd, ["merge-base", "--is-ancestor", mergeBase, "HEAD"]);
          } else {
            mergeBase = (await git(cwd, ["merge-base", "HEAD", `refs/remotes/origin/${mr.targetBranch}`])).trim();
            if (!revision.test(mergeBase)) throw failed();
          }
        }
        remotes.push({ cwd, url });
        repositories.push({ path: entry.path, cwd: join(root, `repo-${entry.id}`), head });
      }
      // All credentialed process groups have exited. Inspect what will actually be handed off.
      for (const remote of remotes) {
        this.validateConfig(await git(remote.cwd, ["config", "--local", "--no-includes", "--null", "--list"]), remote.url);
      }
      const prepared = { cwd: join(root, `repo-${project.id}`), mergeBase, repositories };
      if (!createArchive) {
        // Tool-free wrap-up needs only the verified revisions. Finally removes staging.
        check();
        return prepared;
      }
      await mkdir(join(stage, ".home"), { mode: 0o700 });
      await mkdir(join(stage, ".tmp"), { mode: 0o700 });
      // Include Git metadata and symlinks as-is, never the setup home or credentials.
      const archive = join(directory, "preparing.tar");
      await runCommand("tar", directory, ["-cf", archive, "-C", stage, "."], stopped);
      const archiveBytes = (await lstat(archive)).size;
      if (!Number.isSafeInteger(archiveBytes) || archiveBytes < 1) throw invalid();
      // Measure before deleting staging so reconnects can reuse the disk budget.
      const allocated = Number((await runCommand("du", stage, ["-s", "--block-size=1", "."], stopped)).split("\t")[0]);
      const entries = Number((await runCommand("du", stage, ["-s", "--inodes", "."], stopped)).split("\t")[0]);
      if (!Number.isSafeInteger(allocated) || allocated < 0 || !Number.isSafeInteger(entries) || entries < 1) throw invalid();
      // Allow 16 KiB per inode for ext4, double the larger of allocated and tar
      // bytes for block rounding and metadata, and reserve 2 GiB for OS and tools.
      const bytes = Math.max(entries * 16384, 2 * allocated, 2 * archiveBytes);
      const size = `${2 + Math.ceil(bytes / 1024 ** 3)}G`;
      await writeFile(join(directory, workspaceArchiveSize), String(archiveBytes), { flag: "wx", mode: 0o400 });
      await writeFile(join(directory, workspaceSize), size, { flag: "wx", mode: 0o400 });
      await runCommand("rm", directory, ["-r", "--", stage, setupHome], stopped);
      await chmod(archive, 0o400);
      await rename(archive, join(directory, workspaceArchive));
      check();
      preparing = false;
      return prepared;
    } catch (error) {
      // Translate subprocess and filesystem errors at the preparation boundary.
      check();
      throw error instanceof WorkspaceError ? error : failed(error);
    } finally {
      // A cancelled traversal resumes with the next preparation or terminal cleanup budget.
      if (preparing && !stopped.aborted) await this.remove(key, stopped);
    }
  }

  async remove(key: string, signal = AbortSignal.timeout(30_000)): Promise<void> {
    this.validateKey(key);
    try {
      await this.checkRoot();
      const path = join(this.root, key);
      const entry = await lstat(path).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (!entry) return;
      // Only service-private staging and archives, never a guest-writable tree.
      if (!entry.isDirectory() || entry.uid !== process.geteuid!() || (entry.mode & 0o077) !== 0) throw invalid();
      await runCommand("rm", this.root, ["-r", "--", path], signal);
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError("repository_cleanup_failed", true, { cause: error });
    }
  }

  private validateKey(key: string): void {
    if (!/^[a-f0-9]{64}$/.test(key)) throw invalid();
  }

  private async checkRoot(): Promise<void> {
    const root = await lstat(this.root);
    if (!root.isDirectory() || root.uid !== process.geteuid!() || (root.mode & 0o022) !== 0) throw invalid();
  }

  private validateConfig(config: string, url: string): void {
    const unsafe = () => new WorkspaceError("repository_configuration_unsafe", false);
    if (config.includes(this.token) || config.includes(Buffer.from(`oauth2:${this.token}`).toString("base64"))) throw unsafe();
    let origin = false;
    for (const record of config.split("\0").filter(Boolean)) {
      const separator = record.indexOf("\n");
      const key = record.slice(0, separator).toLowerCase();
      const value = record.slice(separator + 1);
      // Fresh clone configuration only: includes, helpers, headers, proxies, hooks and rewrites are never retained.
      if (key === "remote.origin.url" && value === url) { origin = true; continue; }
      if (key === "remote.origin.fetch" && value === "+refs/heads/*:refs/remotes/origin/*") continue;
      if (/^core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode)$/.test(key)) continue;
      if (key === "extensions.objectformat" && value === "sha256") continue;
      if (/^branch\..+\.remote$/.test(key) && value === "origin") continue;
      if (/^branch\..+\.merge$/.test(key) && value.startsWith("refs/heads/")) continue;
      throw unsafe();
    }
    if (!origin) throw unsafe();
  }
}

function runCommand(command: string, cwd: string, args: string[], signal: AbortSignal,
  env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", LANG: "C" }): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let unsuccessful = false;
    let spawnError: Error | undefined;
    const killGroup = () => {
      if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) {
          // An exited group is already gone. Report other signal failures at close.
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") unsuccessful = true;
        }
      }
    };
    const cancel = () => { unsuccessful = true; killGroup(); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    child.on("error", error => { spawnError = error; killGroup(); });
    // EMFILE and ENFILE can fail the spawn before Node creates stdout.
    child.once("spawn", () => {
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1024 * 1024) cancel();
        else chunks.push(chunk);
      });
    });
    // Kill descendants even after a successful leader exit, before inspecting retained state.
    child.on("exit", killGroup);
    child.on("close", code => {
      signal.removeEventListener("abort", cancel);
      if (spawnError) reject(spawnError);
      else if (unsuccessful || signal.aborted || code !== 0) reject(new Error(`${command} failed`));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}
