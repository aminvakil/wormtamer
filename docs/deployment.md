# Deployment

Run one container and one writable Pi Durable harness per installation. Start with empty state and workspace volumes; no database or comment import is supported. Deployment is a separate operator action, not part of local development checks.

## Configuration and permissions

Use [config.example.json](../config.example.json). Keep the real file outside version control, readable by the service, and mount it read-only at `/etc/wormtamer/config.json`. The service runs as root to prepare private state and launch Gondolin's daemon and VM backend as UID/GID `65532`. Startup file checks and operator-managed filesystem protection are described in [security](agents/security.md#credentials-and-application-state).

- `/var/lib/wormtamer`: contains `reviews.sqlite` and its sidecars; new state directories default to mode `0700`.
- `/var/lib/wormtamer-reviews`: private staging and review archives. New directories use mode `0700`; UID `65532` needs no access. Keep this volume separate from state/configuration. `review_workspace_path` selects host storage, not guest paths.

All configured repositories are available to every review. The single repository list is not a sharing policy. Keep the GitLab URL, PAT, model configuration, CI preference, and desired project list. The optional dashboard binding is described [below](#dashboard); there are no webhook-secret or sharing fields. Unknown configuration fields fail startup. Configuration defaults are documented in [architecture](agents/architecture.md#configuration).

## Custom review instructions

Set the optional top-level `review_instructions` string in `config.json` to provide deployment-wide guidance to every review, such as environment limitations or team conventions. Omit it or use `""` to add no instructions. Other values must be nonblank strings without NUL characters. Use JSON `\n` escapes for multiple lines.

For example, to set a team-wide review language:

```json
{
  "review_instructions": "Write review explanations in English. Preserve identifiers and quoted source text in their original form."
}
```

The text is supplied as a separate `review_instructions` system-context section, supplementing the unchanged upstream review prompts and repository guidelines. It is guidance, not an enforced command restriction. Keep credentials out of this field: its contents are sent to the model and retained in the private transcript.

Restart the daemon after editing configuration. Subsequent model requests, including resumed reviews, manual continuations, and timeout wrap-ups, use the current instructions. Changing them does not rerun completed reviews or alter published comments.

## Model endpoints

Set `model.provider` and `model.id` to an API-key chat model in Pi's built-in catalog. Omit `base_url` or leave it empty for the stock endpoint. For a gateway, supply the **full API base URL**, including its version path but not the operation (such as `/responses`). The endpoint must support the selected provider's streaming, tool calls/results, and thinking configuration.

If the gateway names the same model differently, set `model.request_id` to its exact alias (for example, `review-model`). Otherwise, omit it. An alias does not switch protocols or supply new model metadata. Use HTTPS unless transport is confined to a suitable private network; the endpoint receives private repository content.

**Upgrading a Gemini deployment:** replace the top-level `gemini` section with `model`, set `provider` to `google`, and rename the inner `model` field to `id`. Keep the key and thinking level. For a custom endpoint, include the API version path from Pi’s catalog in `base_url` instead of supplying just the root URL. The old configuration is rejected.

Finish active reviews before switching provider or catalog ID: unfinished Pi generations resume with their stored model reference. Recreate the service after changing the mounted configuration.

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

Alternatively use `docker compose up -d` with the supplied Compose file and a protected `config.json`. The default deployment publishes no ports. If enabling the dashboard, configure port publishing or routing yourself; none is added by the supplied Compose file. Container/process supervision and structured logs provide operational visibility.

Keep both volumes persistent. A restart resumes unfinished Pi tasks and conversations using the original review archives. Never start another writer against the same state or workspace volumes. Finish active reviews before upgrading: previous workspace formats cannot be resumed.

## Review VMs

The Linux x86-64 and ARM64 container includes QEMU and a Gondolin guest image. **No nested virtualization, privileged container, device mapping or configuration change is required.** Gondolin [selects the backend](https://github.com/earendil-works/gondolin/blob/v0.15.0/docs/backends.md#default-backend-selection) automatically. Without `/dev/kvm` it uses QEMU's slower TCG software emulation. Allow for the guest's default 1 GiB of RAM and two virtual CPUs in addition to the service.

For hardware acceleration, grant UID/GID `65532` read/write access to the mapped `/dev/kvm`. Gondolin checks for KVM as the root controller, but the VM runs as `65532`. If only root has access, omit the device mapping or set `GONDOLIN_VMM=qemu` to avoid selecting libkrun, which requires KVM.

Allow space for the checkouts and uncompressed archive together during preparation. Gondolin's [disposable overlay](https://github.com/earendil-works/gondolin/blob/v0.15.0/docs/snapshots.md#root-disk-modes) also needs space for the extracted files and tool output in the container's temporary directory (`/tmp`), not on the archive volume.

The guest includes `pi-env`, Bash, Git, GNU tar, CA certificates, curl, ripgrep, fd, Python and Node.js. The container build downloads the guest components, not each review. To add review tools, extend the Alpine packages in [src/build-guest.ts](../src/build-guest.ts) and rebuild with `docker build -t wormtamer .`. Host packages installed by the startup script are not visible in the VM.

See [security](agents/security.md#review-sandbox) for workspace and network access, and [reliability](agents/reliability.md#filesystem-and-lifecycle) for restart and cleanup behavior.

## Dashboard

Set the optional top-level `listen_address` to enable the dashboard, for example `"listen_address": "127.0.0.1:8080"`. Omit it to disable HTTP entirely. The value is a hostname or IP address plus a port from 1–65535; IPv6 addresses must be bracketed. Wildcard addresses are supported. Invalid values or failure to bind prevent daemon startup. The `status` and `retry` commands do not start a listener.

Open `/` at the configured address. Binding takes place inside the service's network namespace; for containers, choose an appropriate container interface and publish the port separately. Startup logs include the bound host and port. Authentication, TLS, firewall rules, and network exposure are operator responsibilities; see the [access boundary](agents/security.md#dashboard-access). Dashboard views and data semantics are documented in [architecture](agents/architecture.md#dashboard).

The **Continue** button queues eligible failed reviews through the running writer; no service stop is needed. It does not start a fresh review. See [manual continuation](agents/reliability.md#manual-continuation) for model and publication recovery, eligibility, and reconstructed-workspace limitations.

For a reverse proxy mounted under a path prefix, use a trailing slash on the public dashboard URL and strip that prefix when forwarding upstream. Assets and API requests use relative URLs. Preserve the public Host header so same-origin continuation requests pass the dashboard's origin check.

## Optional startup setup

Mount a trusted operator-maintained `/etc/wormtamer/setup.sh` read-only to install deployment-specific **service-container** tools. For example:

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
docker exec wormtamer node /app/dist/src/main.js --config /etc/wormtamer/config.json status
```

`status` opens a read-only harness and does not resume tasks or make external requests. It prints review keys, projects/MRs/heads, persisted workflow status, actual Pi task status/outcome, and bounded failure categories. A Pi-level fault can leave the last application status unchanged; the task outcome is authoritative. It is safe alongside the one writer.

Operational JSON logs show startup, project reconciliation, failures, and review completion. A `review_extended` event records the review key, credited excess model-request time (`slowModelMs`), and absolute extended deadline in Unix milliseconds (`deadline`); the [investigation budget](agents/reliability.md#investigation-budget) defines eligibility. With `"log_level": "debug"`, they also show successful project scans and `review_model_started` / `review_model_finished` and `review_tool_started` / `review_tool_finished` events. Activity events include the project, MR number, review key, review task, conversation, and model/tool task IDs. Tool events name `read`, `bash`, or `codemode` and include `parentTask` for nested calls; finished events report `success`, `error`, or (for model requests) `aborted`. Model events also include the response's `stopReason` and native `durationMs` when available.

Follow activity with `docker logs --follow wormtamer` (substitute your container name). The parent review task can be sleeping while these model/tool tasks run. These are best-effort hook events, not a durable audit trail: interruptions can leave unmatched events, and recovery can repeat them. Arguments, commands, file paths, prompts, responses, tool output, and raw errors are not logged. Conversations and tool diagnostics remain in Pi's private database.

### Retry a failed or incomplete review

Correct the reported problem first. Because Pi storage has one writer, stop the service before running the mutating retry command. Run/retry acquire an OS lock beside the database; a conflicting writer exits with status `75` before opening Pi storage. With Compose:

```sh
docker compose stop wormtamer
docker compose run --rm --no-deps wormtamer \
  --config /etc/wormtamer/config.json retry <review-key>
docker compose up -d wormtamer
```

Retry durably queues work and exits without starting reconciliation or model execution. For a failed task, a stored result resumes publication without another review. Retrying a published `incomplete` review starts fresh investigation; earlier partial comments remain. See [reliability](agents/reliability.md#durable-execution-and-retries) for recovery semantics. Do not run the retry command using `docker exec` against a running writer.

## Backups

Stop the service and back up both volumes together, including SQLite WAL/SHM files if present and unfinished reviews' archives with their `archive-size` and `rootfs-size` files. Restore them together while stopped and start only one container. Do not copy only a live SQLite main file, and do not restore a resumable investigation without its archive.

Protect backups as private source data: Pi stores conversations and tool results. SQLite and transcript history grow over time; no retention/pruning policy is implemented. Monitor both persistent-state and workspace capacity. The stock SQLite WAL/NORMAL durability boundary is described in [reliability](agents/reliability.md#filesystem-and-lifecycle).
