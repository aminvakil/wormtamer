# Architecture

## System model

One deployment serves one team through one TypeScript daemon and one writable Pi Durable harness. GitLab reconciliation is the sole trigger. There is no listener, webhook ingress, panel, control plane, or external queue.

```text
GitLab reconciliation → Pi Durable review task
                         ├─ CI eligibility / durable waiting
                         ├─ private Git preparation → shared review workspace
                         ├─ Pi agent → stock read, bash, codemode
                         └─ result checkpoint → GitLab publication
```

The application owns GitLab integration, configuration, repository preparation, and the review workflow. Pi Durable owns agent execution, tool execution/replay policy, conversations, task checkpoints, sleeps, and persistence. Application state uses Pi Durable documents and tasks, not a parallel job database.

## Stack

- Node.js 24+ and TypeScript, shipped as one OCI image.
- `@earendil-works/pi-durable`, `pi-ai`, `pi-codemode`, and `chord`.
- Pi Durable's stock Node SQLite adapter, with its WAL and `synchronous=NORMAL` defaults.
- Pi's Google provider, using its bundled model metadata and native Gemini protocol.

Use only public upstream APIs. Do not patch, fork, or alter Pi Durable internals, tools, descriptions, replay policies, truncation, or codemode instructions.

## Review agent and prompts

The model receives exactly the stock `read`, `bash`, and `codemode` tools. Codemode uses its public `models: false` option so scripts compose only the selected filesystem/shell tools. No GitLab publication tool or application administration tool is exposed.

The [vendored pi-review prompts](../../vendor/pi-review/README.md) are exact literal values from a pinned upstream commit. The application substitutes the target branch and prepared merge-base SHA into the base-branch prompt and preserves upstream composition text. It does not add a review rubric, JSON schema, structured findings renderer, or tools-disabled wrap-up prompt.

The review prompt optionally includes the current repository's `REVIEW_GUIDELINES.md` when its root contains a `.pi` directory, using pi-review's suffix. It is read through the credential-free execution environment. The application does not load interactive Pi extensions or repository-local Pi system prompts. Separate context sections supply the working directory and repository paths/revisions, without modifying review or tool instructions.

The final answer is pi-review Markdown, including its verdict and non-blocking human callouts. The application accepts a completed textual answer, checks size and configured-secret exclusion, and adds only the reviewed head and a publication marker. Markdown formatting is preserved.

## Repositories

`authorized_repositories` is the single project list: every listed repository is prepared for every review. There is no sharing mode, audience policy, or per-project visibility configuration. Unlisted repositories are not fetched by trusted preparation.

Trusted preparation fetches complete branch histories. The current checkout is detached at the verified MR ref head; the others are detached at their default-branch heads. It computes the target merge base before handoff. Repository contexts identify their initial revisions; the agent may subsequently mutate its working trees with ordinary Bash.

Unfinished review roots, home directories, and command-output files survive service restart. Finished review roots are removed. There is no cross-review repository cache. See [security](security.md#local-review-agent) for credentialed staging and execution identities.

## State

The deployment document records its GitLab instance, fresh installation UUID, review-identity index, active-review slot, and last canonical publication per MR. Each revision has a workflow conversation/document and durable review task. Its agent conversation is task-owned, so Pi controls cancellation and recovery of its child work.

The review document holds immutable target identity, grace deadline, workflow status, patch identity, agent workspace/context, result, publication identity, and failure category. Pi also persists conversations, model turns, and tool results. This data is private source-bearing state, not just operational metadata.

A fresh installation deliberately does not recognize previous installations' publication markers. No import or backward compatibility is provided. Automatic lesson extraction and curated memory are [deferred](../plans/automatic-review-lessons.md); persistent conversations alone do not implement that feature.

## Compatibility baseline

GitLab 17+ and Gemini 3+ are the supported deployment baseline. Do not add hypothetical compatibility work for older models or servers. Pi's catalog must contain the configured model and support its requested thinking level.

Pi Durable is experimental; persisted-state compatibility across releases is not guaranteed. There is no migration path from previous Wormtamer implementations.

## Configuration

The explicit `--config FILE` JSON file rejects unknown fields. Relative paths resolve from its directory. Required values are the database path, review-workspace path, GitLab URL/token, model name/key, and nonempty unique repository list.

- `log_level`: `debug`, `info`, `warn`, or `error`; default `info`. Logs contain operational metadata, not transcripts.
- `grace_period`: a nonnegative duration with one `ms`, `s`, `m`, or `h` unit; default `1m`; `0s` disables it.
- `wait_on_ci`: boolean; default `false`.
- `gemini.thinking_level`: Pi thinking level; default `medium`, validated against the selected model's metadata.
- `gemini.base_url`: optional endpoint root. When supplied, `/v1` is appended and Pi sends native streaming Gemini requests; otherwise its stock Google endpoint is used.

URLs must be HTTP(S), without embedded credentials, query, or fragment. HTTPS is recommended. The local API endpoint, network, and storage are operator-managed. See [deployment](../deployment.md) for commands and filesystem permissions, and [reliability](reliability.md) for scheduling/publication semantics.
