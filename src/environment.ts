import { randomUUID } from "node:crypto";
import { constants, lstat, open, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { aborted } from "node:util";
import { getNativeBinaryPath, spawnNativeConnection, VM } from "@earendil-works/gondolin";
import { Connection, RemoteError, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { guestWorkspaces, workspaceArchive, workspaceArchiveSize, workspaceSize } from "./workspace.js";
import { ReviewError } from "./safety.js";

function reviewVM(root: string, size: string): VM {
  const arch = process.arch;
  if (arch !== "x64" && arch !== "arm64") throw new ReviewError("review_vm_unsupported_arch");
  const daemon = getNativeBinaryPath({ platform: "linux", arch });
  if (!daemon) throw new ReviewError("review_vm_daemon_missing");
  return new VM({
    sandbox: { debug: false },
    rootfs: { mode: "cow", size },
    native: {
      remote: false,
      connect: () => spawnNativeConnection([
        "/usr/bin/setpriv", "--reuid=65532", "--regid=65532", "--clear-groups", "--", daemon.path, ...daemon.args,
      ], { cwd: "/", env: { PATH: "/usr/bin:/bin", HOME: "/home/wormtamer-review" } }),
    },
    env: { HOME: join(root, ".home"), TMPDIR: join(root, ".tmp"), LANG: "C.UTF-8" },
  });
}

// Pi can return these diagnostics to the model. Never forward host error text or argv.
const transientCodes = new Set([
  "vm_start_timeout", "ETIMEDOUT", "EAGAIN", "EBUSY", "EMFILE", "ENFILE", "ENOSPC", "ENOMEM", "EIO",
]);
const publicCodes = new Set([
  ...transientCodes, "ENOENT", "EACCES", "EPERM", "ENOEXEC",
  "vm_start_cancelled", "start_failed", "invalid_request", "invalid_state", "image_unavailable",
  "review_vm_unsupported_arch", "review_vm_daemon_missing", "review_workspace_invalid", "review_workspace_import_failed",
]);
function failure(step: string, cause: unknown, timedOut = false): RemoteError {
  const code = cause instanceof ReviewError ? cause.category : cause instanceof Error && "code" in cause ? cause.code : undefined;
  const startupCode = timedOut ? "vm_start_timeout" : typeof code === "string" && publicCodes.has(code) ? code : undefined;
  const message = startupCode ? `${step} failed (${startupCode})` : `${step} failed`;
  // Pi Env preserves RemoteError fields, but flattens other exceptions to a message.
  return new RemoteError({ code: "spawn_error", lost: true, message, startupCode });
}

function reviewEnvironment(cwd: string, root: string, directory: string) {
  const connection = new Connection({
    transport: async (token, events, signal) => {
      let pendingVM: VM | undefined;
      let step = "Review workspace validation";
      const startup = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
      try {
        const parent = await lstat(directory);
        if (!parent.isDirectory() || parent.uid !== 0 || (parent.mode & 0o077) !== 0) {
          throw new ReviewError("review_workspace_invalid");
        }
        await using archive = await open(join(directory, workspaceArchive), constants.O_RDONLY | constants.O_NOFOLLOW);
        const file = await archive.stat();
        if (!file.isFile() || file.uid !== 0 || file.nlink !== 1 || (file.mode & 0o777) !== 0o400) {
          throw new ReviewError("review_workspace_invalid");
        }
        // tar can accept a truncated archive ending at a member boundary.
        const expectedBytes = await readFile(join(directory, workspaceArchiveSize), "utf8");
        if (!Number.isSafeInteger(file.size) || file.size < 1 || expectedBytes !== String(file.size)) {
          throw new ReviewError("review_workspace_invalid");
        }
        const size = await readFile(join(directory, workspaceSize), "utf8");
        startup.throwIfAborted();
        step = "Gondolin VM configuration";
        const vm = reviewVM(root, size);
        pendingVM = vm;
        // Pi's handshake timer starts only after transport setup. Bound boot and
        // extraction separately from the lifetime of the connected helper.
        step = "Gondolin VM startup";
        await Promise.race([vm.start(), aborted(startup, vm)]);
        startup.throwIfAborted();

        step = "Review workspace extraction";
        const result = await vm.exec([
          "/bin/sh", "-ec", 'mkdir -p "$1" && exec /bin/tar -xf - -C "$1"', "prepare", root,
        ], { cwd: "/", stdin: archive.createReadStream({ autoClose: false }), signal: startup, stdout: "ignore", stderr: "ignore" });
        if (result.exitCode !== 0) throw new ReviewError("review_workspace_import_failed");
        startup.throwIfAborted();

        step = "pi-env launch";
        const stdin = new PassThrough();
        const helper = vm.exec(["/usr/bin/pi-env", "serve", "--token", token], {
          cwd, signal, stdin, stdout: "pipe", stderr: "pipe",
        });
        helper.stdout!.on("data", events.data);
        helper.stderr!.setEncoding("utf8").on("data", events.log);

        // Observe the pending hello without awaiting it here. Pi reports a failed
        // handshake to its caller; helper teardown must not report another failure.
        let state: "starting" | "ready" | "closed" = "starting";
        void connection.session().then(
          () => { state = "ready"; },
          () => { state = "closed"; },
        );
        const end = (error: RemoteError) => {
          if (state === "closed" || signal.aborted) return;
          events.end(state === "ready" ? error.message : error);
        };
        void helper.result.then(
          ({ exitCode, signal }) => end(new RemoteError({
            code: "spawn_error", lost: true, message: `pi-env exited with code ${exitCode}${signal === undefined ? "" : ` (signal ${signal})`}`,
          })),
          (cause: unknown) => end(failure("pi-env execution", cause)),
        );
        return {
          write: bytes => stdin.write(bytes),
          close() {
            // Reserve the next generation on disconnect: Pi can render context
            // before the first tool lazily boots its replacement.
            if (state === "ready") {
              entry.restored = true;
              entry.generation = randomUUID();
            }
            state = "closed";
            stdin.end();
            return vm.close();
          },
        };
      } catch (cause) {
        // A timed-out exec reports a generic abort. Capture the deadline before
        // closing the partial VM; caller cancellation still takes precedence.
        const error = failure(step, cause, startup.aborted && !signal.aborted);
        try {
          await pendingVM?.close();
        } catch (cleanup) {
          // An unconfirmed shutdown is not a retryable boot failure.
          throw new Error(`${error.message}; ${failure("Gondolin VM cleanup", cleanup).message}`, { cause: cleanup });
        }
        signal.throwIfAborted();
        throw error;
      }
    },
  });
  const entry = {
    env: new RemoteExecutionEnv({ id: `wormtamer:gondolin:${basename(root)}`, cwd, connection }),
    // Only initial submission marks a workspace fresh. After restart Pi can
    // resume directly in a model request or tool call, without that submission.
    restored: true,
    generation: randomUUID(),
  };
  return entry;
}

export class EnvironmentPool {
  private readonly environments = new Map<string, ReturnType<typeof reviewEnvironment>>();
  private closing?: Promise<void>;

  constructor(private readonly workspaceRoot: string) {
    if (process.getuid?.() === 65532 || process.getgid?.() === 65532) {
      throw new Error("The service must run under a different identity from review helpers");
    }
  }

  env(cwd: string): RemoteExecutionEnv {
    if (this.closing) throw new Error("Environment pool is closed");
    const root = dirname(cwd);
    if (dirname(root) !== guestWorkspaces || !/^[a-f0-9]{64}$/.test(basename(root)) || !/^repo-[1-9]\d*$/.test(basename(cwd))) {
      throw new ReviewError("review_workspace_invalid");
    }
    let entry = this.environments.get(root);
    if (!entry) {
      entry = reviewEnvironment(cwd, root, join(this.workspaceRoot, basename(root)));
      this.environments.set(root, entry);
    }
    return entry.env;
  }

  async start(cwd: string, signal: AbortSignal) {
    const env = this.env(cwd);
    try {
      await env.connection.info(signal);
    } catch (cause) {
      // A failed boot or import must stop admission, not look like absent guidelines.
      signal.throwIfAborted();
      const code = cause instanceof RemoteError ? cause.fields.startupCode : undefined;
      const category = typeof code === "string" && publicCodes.has(code) ? code : "review_environment_start_failed";
      throw new ReviewError(category, transientCodes.has(category), { cause });
    }
    this.environments.get(dirname(cwd))!.restored = false;
  }

  restorationId(cwd: string, continued = false) {
    const entry = this.environments.get(dirname(cwd));
    return entry && (continued || entry.restored) ? entry.generation : undefined;
  }

  async release(cwd: string) {
    const root = dirname(cwd);
    const entry = this.environments.get(root);
    if (!entry) return;
    await entry.env.connection.close();
    this.environments.delete(root);
  }

  close(): Promise<void> {
    return this.closing ??= Promise.all([...this.environments.values()].map(entry => entry.env.connection.close()))
      .then(() => { this.environments.clear(); });
  }
}
