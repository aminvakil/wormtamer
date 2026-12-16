import { resolve } from "node:path";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";

/** One local pi-env connection per checkout, closed before workspace removal. */
export class EnvironmentPool {
  private readonly daemon = localDaemon();
  private readonly environments = new Map<string, RemoteExecutionEnv>();
  private closing?: Promise<void>;

  constructor() {
    if (process.getuid?.() === 65532 || process.getgid?.() === 65532) {
      throw new Error("The service must run under a different identity from review helpers");
    }
  }

  env(cwd: string): ExecutionEnv {
    if (this.closing) throw new Error("Environment pool is closed");
    const path = resolve(cwd);
    let environment = this.environments.get(path);
    if (!environment) {
      // Connection spawns this argv directly on every start. Clear the service
      // environment before dropping privileges; only pi-env enters the checkout.
      const connection = new Connection({
        command: [
          "/usr/bin/env", "-i", "--chdir=/", "PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8",
          `HOME=${resolve(path, "..", ".home")}`, `TMPDIR=${resolve(path, "..", ".tmp")}`,
          "/usr/bin/setpriv", "--reuid=65532", "--regid=65532", "--clear-groups", "--", this.daemon,
        ],
      });
      environment = new RemoteExecutionEnv({ id: "wormtamer:local", cwd: path, connection });
      this.environments.set(path, environment);
    }
    return environment;
  }

  async release(cwd: string): Promise<void> {
    const path = resolve(cwd);
    const environment = this.environments.get(path);
    if (!environment) return;
    // Closing the connection stops the helper and its commands, then waits for exit.
    await environment.connection.close();
    if (this.environments.get(path) === environment) this.environments.delete(path);
  }

  close(): Promise<void> {
    return this.closing ??= Promise.all(
      [...this.environments.values()].map(environment => environment.connection.close()),
    ).then(() => { this.environments.clear(); });
  }
}
