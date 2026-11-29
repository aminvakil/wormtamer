# Deployment

Run one container and one writable Pi Durable harness per installation. Start with empty state and workspace volumes; no database or comment import is supported. Deployment is a separate operator action, not part of local development checks.

## Configuration and permissions

Use [config.example.json](../config.example.json). Keep the real file outside version control, root-owned and mode `0600`, and mount it read-only at `/etc/wormtamer/config.json`. The service runs as root only to prepare private state and launch credential-free UID/GID `65532` review helpers. Startup rejects unsafe private paths or a workspace parent that tools cannot traverse.

- `/var/lib/wormtamer`: root-owned `0700`, containing `reviews.sqlite` and its sidecars.
- `/var/lib/wormtamer-reviews`: root-owned `0711`; exposed review roots are owned by `65532`.
- Configuration and state ancestors must not be replaceable by the tool identity. Root-owned sticky temporary directories are allowed; ordinary group/world-writable ancestors are not.
- Review-workspace ancestors must be traversable by the tool identity. Keep this volume separate from state/configuration.

All configured repositories are available to every review. The single repository list is not a sharing policy. Keep the GitLab URL, PAT, model configuration, CI preference, and desired project list; there are no listen-address, webhook-secret, or sharing fields. Unknown configuration fields fail startup. Configuration defaults are documented in [architecture](agents/architecture.md#configuration).

## Gemini endpoint

Leave `gemini.base_url` empty or omit it for Pi's stock Google endpoint. For an instance such as `https://gemini.example`, supply that root URL; Wormtamer appends `/v1` and Pi sends requests such as:

```text
POST /v1/models/gemini-3.8-flash:streamGenerateContent?alt=sse
x-goog-api-key: <configured key>
```

The endpoint must support native Gemini SSE streaming, function calls/results, thinking configuration, and Pi's request/response protocol. An OpenAI-compatible endpoint is not sufficient. The model must exist in Pi's Google catalog. No custom provider abstraction or protocol fallback is provided.

The endpoint receives private repository content. Use HTTPS unless transport is confined to a suitable private network; redirects are rejected. A mock endpoint verifies request integration in the test suite, not the availability or behavior of a particular production endpoint.

## Run

```sh
docker run --detach \
  --name wormtamer \
  --restart unless-stopped \
  --stop-timeout 20 \
  --mount type=bind,src=/secure/path/config.json,dst=/etc/wormtamer/config.json,readonly \
  --mount type=volume,src=wormtamer-state,dst=/var/lib/wormtamer \
  --mount type=volume,src=wormtamer-reviews,dst=/var/lib/wormtamer-reviews \
  ghcr.io/aminvakil/wormtamer:latest
```

Alternatively use `docker compose up -d` with the supplied Compose file and a protected `config.json`. There are no ports, ingress routes, reverse proxy, webhook setup, or HTTP healthcheck. Container/process supervision and structured logs provide operational visibility.

The Linux image includes Node.js, Bash, Git, CA certificates, curl, ripgrep, fd, Python, and util-linux (`flock`). Build locally with `docker build -t wormtamer .` when a Docker daemon is available. CI builds the image and checks production UID separation and service startup/shutdown inside it.

Keep both volumes persistent, including the workspace volume. A restart resumes unfinished Pi tasks and conversations; it must not delete the files those tools were using. Never start another writer against the same state or workspace volumes.

## Optional startup setup

Mount a trusted operator-maintained `/etc/wormtamer/setup.sh` read-only to install deployment-specific tools. For example:

```bash
#!/bin/bash
set -Eeuo pipefail
apt-get update
apt-get install -y --no-install-recommends ansible-core
```

The entrypoint executes it as root under a ten-minute deadline. Failure prevents service startup. It runs on every container start, so make it repeatable, do not print secrets, and do not source it from reviewed repositories. Its exported environment is not inherited by review tools.

## Observe

```sh
docker logs wormtamer
docker exec wormtamer wormtamer --config /etc/wormtamer/config.json status
```

`status` opens a read-only harness and does not resume tasks or make external requests. It prints review keys, projects/MRs/heads, persisted workflow status, actual Pi task status/outcome, and bounded failure categories. A Pi-level fault can leave the last application status unchanged; the task outcome is authoritative. It is safe alongside the one writer.

Operational JSON logs show startup, project reconciliation, failures, and review completion. At `debug`, they also show successful project scans. Conversations and tool diagnostics are retained by Pi in the private database rather than copied to stderr.

### Retry a failed review

Correct the reported problem first. Because Pi storage has one writer, stop the service before running the mutating retry command. Run/retry acquire an OS lock beside the database; a conflicting writer exits with status `75` before opening Pi storage. With Compose:

```sh
docker compose stop wormtamer
docker compose run --rm --no-deps wormtamer \
  --config /etc/wormtamer/config.json retry <review-key>
docker compose up -d wormtamer
```

Retry durably queues work and exits without starting reconciliation or model execution. A stored result resumes publication without another review. Do not run the retry command using `docker exec` against a running writer.

## Backups

Stop the service and back up both volumes together, including SQLite WAL/SHM files if present and unfinished review workspaces. Restore them together while stopped and start only one container. Do not copy only a live SQLite main file, and do not restore a resumable conversation without its workspace.

Protect backups as private source data: Pi stores conversations and tool results. SQLite and transcript history grow over time; no retention/pruning policy is implemented. Monitor both persistent-state and workspace capacity. The stock SQLite WAL/NORMAL durability boundary is described in [reliability](agents/reliability.md#filesystem-and-lifecycle).
