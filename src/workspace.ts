import { spawn } from "node:child_process";
import { lchown, lstat, mkdir, mkdtemp, readdir, rename, rm, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MergeRequest, Project } from "./gitlab.js";

export interface PreparedWorkspace {
  cwd: string;
  mergeBase: string;
  repositories: Array<{ path: string; cwd: string; head: string }>;
}

export class WorkspaceError extends Error {
  constructor(readonly category: string, readonly retryable: boolean) {
    super("Workspace operation failed");
    this.name = "WorkspaceError";
  }
}

interface WorkspaceOptions {
  root: string;
  gitlabBaseURL: string;
  gitlabToken: string;
}

const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const failed = () => new WorkspaceError("repository_preparation_failed", true);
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

  async prepare(key: string, project: Project, mr: MergeRequest, projects: Project[], signal?: AbortSignal, restore?: PreparedWorkspace): Promise<PreparedWorkspace> {
    this.validateKey(key);
    const deadline = AbortSignal.timeout(120_000);
    const stopped = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const check = () => {
      if (stopped.aborted) {
        throw new WorkspaceError(deadline.aborted ? "repository_preparation_timeout" : "repository_preparation_cancelled", true);
      }
    };
    let stage: string | undefined;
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
      if (restore && (restore.cwd !== join(this.root, key, `repo-${project.id}`) || !revision.test(restore.mergeBase) ||
          restore.repositories.length !== projects.length || new Set(restore.repositories.map(repo => repo.path)).size !== projects.length ||
          projects.some(entry => {
            const saved = restore.repositories.find(repo => repo.path === entry.path);
            return !saved || saved.cwd !== join(this.root, key, `repo-${entry.id}`) || !revision.test(saved.head) ||
              (entry.id === project.id && saved.head !== mr.head);
          }))) throw new WorkspaceError("repository_restore_invalid", false);

      await this.checkRoot();
      const staging = join(this.root, ".staging");
      await mkdir(staging, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
      const privateParent = await lstat(staging);
      if (!privateParent.isDirectory() || privateParent.uid !== process.geteuid!() || (privateParent.mode & 0o777) !== 0o700) throw invalid();
      // Only this attempt's destination may be rebuilt; durable agent runs at other keys survive.
      await this.remove(key);
      stage = await mkdtemp(join(staging, `${key}-`));
      const setupHome = join(stage, ".setup");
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
        try {
          return await runGit(cwd, args, authenticated ? authEnv : env, stopped);
        } catch {
          check();
          throw failed();
        }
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
        repositories.push({ path: entry.path, cwd: join(this.root, key, `repo-${entry.id}`), head });
      }
      // All credentialed process groups have exited. Inspect what will actually be handed off.
      for (const remote of remotes) {
        this.validateConfig(await git(remote.cwd, ["config", "--local", "--no-includes", "--null", "--list"]), remote.url);
      }
      await rm(setupHome, { recursive: true, force: true });
      await mkdir(join(stage, ".home"), { mode: 0o700 });
      await mkdir(join(stage, ".tmp"), { mode: 0o700 });
      await this.handoff(stage, check);
      check();
      await rename(stage, join(this.root, key));
      stage = undefined;
      return { cwd: join(this.root, key, `repo-${project.id}`), mergeBase, repositories };
    } catch (error) {
      throw error instanceof WorkspaceError ? error : failed();
    } finally {
      if (stage) {
        try { await rm(stage, { recursive: true, force: true }); } catch { throw failed(); }
      }
    }
  }

  async remove(key: string): Promise<void> {
    this.validateKey(key);
    try {
      await this.checkRoot();
      const path = join(this.root, key);
      const entry = await lstat(path).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (!entry) return;
      // The service-owned parent protects this fixed entry, not its contents.
      if (!entry.isDirectory()) {
        await unlink(path);
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(new URL("./workspace-cleanup.js", import.meta.url))], {
          cwd: path, uid: 65532, gid: 65532,
          env: {
            PATH: "/usr/local/bin:/usr/bin:/bin", HOME: join(path, ".home"),
            TMPDIR: join(path, ".tmp"), LANG: "C.UTF-8",
          },
          stdio: "ignore", timeout: 30_000, killSignal: "SIGKILL",
        });
        let failed = false;
        child.once("error", () => { failed = true; });
        child.once("close", code => {
          if (failed || code !== 0) reject(new WorkspaceError("repository_cleanup_failed", true));
          else resolve();
        });
      });
      // Never traverse a tool-owned tree as the service, even if cleanup races
      // surviving tool processes. A nonempty root fails rather than escalating.
      await rmdir(path);
    } catch (error) {
      throw error instanceof WorkspaceError ? error : new WorkspaceError("repository_cleanup_failed", true);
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

  private async handoff(path: string, check: () => void): Promise<void> {
    check();
    const info = await lstat(path);
    if (info.isDirectory()) {
      for (const name of await readdir(path)) await this.handoff(join(path, name), check);
    }
    // A repository symlink must never transfer ownership of its target.
    await lchown(path, 65532, 65532);
  }
}

function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(failed()); return; }
    const child = spawn("git", args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let unsuccessful = false;
    const killGroup = () => {
      if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ }
      }
    };
    const cancel = () => { unsuccessful = true; killGroup(); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) cancel();
      else chunks.push(chunk);
    });
    child.on("error", () => { unsuccessful = true; killGroup(); });
    // Kill descendants even after a successful leader exit, before inspecting retained state.
    child.on("exit", killGroup);
    child.on("close", code => {
      signal.removeEventListener("abort", cancel);
      if (unsuccessful || signal.aborted || code !== 0) reject(failed());
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}
