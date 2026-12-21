import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { aborted } from "node:util";
import { getNativeBinaryPath, nativeMounts, spawnNativeConnection, VM } from "@earendil-works/gondolin";
import { Connection, RemoteError, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { containsPath } from "./config.js";
import { ReviewError } from "./safety.js";

function reviewVM(root: string): VM {
  const arch = process.arch;
  if (arch !== "x64" && arch !== "arm64") throw new ReviewError("review_vm_unsupported_arch");
  const daemon = getNativeBinaryPath({ platform: "linux", arch });
  if (!daemon) throw new ReviewError("review_vm_daemon_missing");
  return new VM({
    sandbox: { debug: false },
    native: {
      remote: false,
      connect: () => spawnNativeConnection([
        "/usr/bin/setpriv", "--reuid=65532", "--regid=65532", "--clear-groups", "--", daemon.path, ...daemon.args,
      ], { cwd: "/", env: { PATH: "/usr/bin:/bin", HOME: "/home/wormtamer-review" } }),
    },
    // Bind at Pi's persisted path, never beneath Gondolin's synthetic tree.
    vfs: {
      fuseMount: containsPath("/data", root) ? "/mnt" : undefined,
      mounts: { [root]: nativeMounts.host(root) },
    },
    env: {
      HOME: join(root, ".home"), TMPDIR: join(root, ".tmp"), LANG: "C.UTF-8",
      // Guest root sees the native mount's host ownership (65532).
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: `${root}/*`,
    },
  });
}

// Pi can return these diagnostics to the model. Never forward host error text or argv.
const publicCodes = new Set([
  "ENOENT", "EACCES", "EPERM", "ENOSPC", "ENOMEM", "ENOEXEC", "EIO",
  "vm_start_timeout", "vm_start_cancelled", "start_failed", "invalid_request", "invalid_state", "image_unavailable",
]);
function failure(step: string, cause: unknown): string {
  if (cause instanceof ReviewError) return cause.category;
  const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
  return typeof code === "string" && publicCodes.has(code) ? `${step} failed (${code})` : `${step} failed`;
}

function reviewEnvironment(cwd: string, root: string): RemoteExecutionEnv {
  const connection = new Connection({
    transport: async (token, events, signal) => {
      let pendingVM: VM | undefined;
      let step = "Review workspace validation";
      try {
        // Only mount an existing, handed-off directory, never a symlink.
        const entry = await lstat(root);
        signal.throwIfAborted();
        if (!entry.isDirectory() || entry.uid !== 65532) throw new ReviewError("review_workspace_invalid");

        step = "Gondolin VM configuration";
        const vm = reviewVM(root);
        pendingVM = vm;
        // Pi's handshake watchdog starts when this transport returns, not during boot.
        step = "Gondolin VM startup";
        await Promise.race([vm.start(), aborted(signal, vm)]);
        signal.throwIfAborted();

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
        const end = (message: string) => {
          if (state === "closed" || signal.aborted) return;
          events.end(state === "ready" ? message : new RemoteError({ code: "spawn_error", lost: true, message }));
        };
        void helper.result.then(
          ({ exitCode, signal }) => end(`pi-env exited with code ${exitCode}${signal === undefined ? "" : ` (signal ${signal})`}`),
          (cause: unknown) => end(failure("pi-env execution", cause)),
        );
        return {
          write: bytes => stdin.write(bytes),
          close() {
            state = "closed";
            stdin.end();
            return vm.close();
          },
        };
      } catch (cause) {
        // A failed boot or launch leaves no transport for Pi to close. Report
        // both stages if stopping the partial VM also fails, without host details.
        const message = failure(step, cause);
        try {
          await pendingVM?.close();
        } catch (cleanup) {
          throw new Error(`${message}; ${failure("Gondolin VM cleanup", cleanup)}`, { cause: cleanup });
        }
        signal.throwIfAborted();
        throw new Error(message, { cause });
      }
    },
  });
  return new RemoteExecutionEnv({ id: `wormtamer:gondolin:${basename(root)}`, cwd, connection });
}

export class EnvironmentPool {
  private readonly environments = new Map<string, RemoteExecutionEnv>();
  private closing?: Promise<void>;

  constructor(private readonly workspaceRoot: string) {
    if (process.getuid?.() === 65532 || process.getgid?.() === 65532) {
      throw new Error("The service must run under a different identity from review helpers");
    }
  }

  env(cwd: string): RemoteExecutionEnv {
    if (this.closing) throw new Error("Environment pool is closed");
    const root = dirname(cwd);
    if (dirname(root) !== this.workspaceRoot || !/^[a-f0-9]{64}$/.test(basename(root)) || !/^repo-[1-9]\d*$/.test(basename(cwd))) {
      throw new ReviewError("review_workspace_invalid");
    }
    let env = this.environments.get(root);
    if (!env) {
      env = reviewEnvironment(cwd, root);
      this.environments.set(root, env);
    }
    return env;
  }

  async release(cwd: string) {
    const root = dirname(cwd);
    const env = this.environments.get(root);
    if (!env) return;
    await env.connection.close();
    this.environments.delete(root);
  }

  close(): Promise<void> {
    return this.closing ??= Promise.all([...this.environments.values()].map(env => env.connection.close()))
      .then(() => { this.environments.clear(); });
  }
}
