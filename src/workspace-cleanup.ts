import { readdir, rm } from "node:fs/promises";

// Started in the protected workspace entry under the review identity. Contents
// may race or redirect traversal, but never with the service's permissions.
try {
  for (const name of await readdir(".")) {
    await rm(name, { recursive: true, force: true });
  }
} catch {
  // The parent reports only a fixed cleanup failure, never filesystem details.
  process.exitCode = 1;
}
