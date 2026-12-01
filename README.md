# Wormtamer

A small, self-hosted GitLab merge request reviewer built on **Pi Durable**.

Wormtamer polls configured projects, reviews ready MR revisions with Gemini, and posts one Markdown review. An optional dashboard shows the queue and review history and can continue eligible failed reviews. There are no webhooks or external queues.

## What it does

- Reconciles open, non-draft MRs at startup and every five minutes after a scan.
- Optionally waits for successful CI, without blocking other eligible reviews.
- Gives every review access to every configured repository, with the current repository checked out at the exact MR head.
- Uses Pi Durable's unmodified `read`, `bash`, and `codemode` tools and their supplied instructions.
- Uses the [pi-review rubric and base-branch prompt verbatim](vendor/pi-review/README.md), including its verdict and human-reviewer callouts.
- Resumes agent work and durable waits from SQLite after restart; retains unfinished workspaces.
- Reconciles publication markers after interrupted GitLab writes and suppresses equivalent patches within retained deployment state.

Automatic lesson extraction is [deferred](docs/plans/automatic-review-lessons.md). This is a fresh-deployment stack: it imports no previous database, comments, or memories.

## Configure and run

Requirements: Docker, a GitLab 17+ bot PAT with `api` scope and Reporter access to each configured repository, and a Gemini API key. The configured model must be available in Pi's Google catalog and support the configured thinking level.

1. Copy `config.example.json` to a private configuration file and replace credentials, model name, GitLab URL, and repository paths.
2. Make that file readable by the service; do not put real credentials in version control.
3. Run one container with separate persistent state and review-workspace volumes:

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

The default deployment needs no published ports. `compose.yml` provides the same deployment with a local `config.json` mount.

For `gemini.base_url`, use the endpoint root (for example `https://gemini.example`), not an OpenAI-compatible URL. See [deployment](docs/deployment.md) for Pi's native Gemini endpoint requirements, permissions, startup setup, operations, and backups.

## Observe

For browser-based queue and history views, enable the [optional dashboard](docs/deployment.md#dashboard).

```sh
docker logs wormtamer
docker exec wormtamer node /app/dist/src/main.js --config /etc/wormtamer/config.json status
```

Status is read-only. The dashboard's **Continue** action resumes eligible failed reviews without starting investigation over; see [continuation semantics](docs/agents/reliability.md#manual-continuation). The separate offline retry command can start fresh investigation and must run **with the service stopped**, as described in [deployment](docs/deployment.md#retry-a-failed-or-incomplete-review).

Pi Durable stores conversations and tool results. Protect the database and backups as private source data. Tools run under a separate credential-free identity but have unrestricted local shell and network capabilities; see [security](docs/agents/security.md).

## Development

Node.js 24 or newer, Bash, and Git:

```sh
npm ci --ignore-scripts
npm run check
npm run build
```

The service entrypoint is `dist/src/main.js`. See [verification policy](AGENTS.md#verification). No upstream package is patched or forked.

- [Architecture](docs/agents/architecture.md)
- [Reliability](docs/agents/reliability.md)
- [Security](docs/agents/security.md)
- [Deployment](docs/deployment.md)

## License

[GNU GPL v3.0](LICENSE). The unchanged pi-review prompts retain their upstream [MIT license](vendor/pi-review/LICENSE).
