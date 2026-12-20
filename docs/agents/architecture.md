# Architecture

## System model

One deployment serves one team through one TypeScript daemon and one writable Pi Durable harness. GitLab reconciliation discovers new reviews. An optional HTTP dashboard runs in the same daemon and can explicitly continue eligible failures; there is no webhook ingress, control plane, or external queue.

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
- `@earendil-works/pi-durable`, `pi-ai`, `pi-codemode`, `pi-env`, and `chord`.
- Pi Durable's stock Node SQLite adapter, with its WAL and `synchronous=NORMAL` defaults.
- Pi AI's built-in catalog and the selected provider's native protocol and model metadata.

Use only public upstream APIs. Do not patch, fork, or alter Pi Durable internals, tools, descriptions, replay policies, truncation, or codemode instructions.

## Review agent and prompts

During investigation, the model receives exactly the stock `read`, `bash`, and `codemode` tools. Codemode uses its public `models: false` option so scripts compose only the selected filesystem/shell tools. No GitLab publication tool or application administration tool is exposed. Timeout finalization disables tools through Pi's public agent configuration.

When codemode is available, a fixed `review_tool_workflow` context section shared by all deployments encourages small independent read-only batches, sequential dependent operations and mutations, and evidence-preserving output summaries that surface failures and truncation. This guidance targets unnecessary model round trips without changing the review rubric or stock tool instructions. No per-deployment configuration is required; timeout finalization omits this section.

The [vendored pi-review prompts](../../vendor/pi-review/README.md) are exact literal values from a pinned upstream commit. The application substitutes the target branch and prepared merge-base SHA into the base-branch prompt and preserves upstream composition text. It does not add a review rubric, JSON schema, or structured findings renderer. The only follow-up prompt is for [timeout wrap-up](reliability.md#timeout-wrap-up): it requests supported findings from existing evidence, coverage limitations, and no approval verdict, without a model-facing time budget.

The review prompt optionally includes the current repository's `REVIEW_GUIDELINES.md` when its root contains a `.pi` directory, using pi-review's suffix. It is read through the credential-free execution environment. The application does not load interactive Pi extensions or repository-local Pi system prompts. Separate context sections supply [deployment review instructions](../deployment.md#custom-review-instructions), the working directory and repository paths/revisions, and identify a reconstructed workspace on [manual continuation](reliability.md#manual-continuation), without modifying the vendored review prompts or stock tool instructions.

Normal final answers are pi-review Markdown, including the verdict and non-blocking human callouts. Timeout wrap-ups retain the finding and callout format but replace the correctness verdict with an incomplete-review statement. The application accepts only a completed textual answer, checks size and configured-secret exclusion, and adds the reviewed head and a publication marker. Partial reviews also receive an application-generated incomplete-review notice; model Markdown is otherwise preserved.

## Repositories

`authorized_repositories` is the single project list: every listed repository is prepared for every review. There is no sharing mode, audience policy, or per-project visibility configuration. Unlisted repositories are not fetched by trusted preparation.

Trusted preparation fetches complete branch histories. The current checkout is detached at the verified MR ref head; the others are detached at their default-branch heads. It computes the target merge base before handoff. Repository contexts identify their initial revisions; the agent may subsequently mutate its working trees with ordinary Bash.

Unfinished review roots, home directories, and command-output files survive service restart. Finished review roots are removed. There is no cross-review repository cache. See [security](security.md#local-review-agent) for credentialed staging and execution identities.

## State

The deployment document records its GitLab instance, fresh installation UUID, review-identity index, active-review slot, and last canonical publication per MR. Each revision has a workflow conversation/document and durable review task. Its agent conversation is task-owned, so Pi controls cancellation and recovery of its child work.

The review document holds immutable target identity, workflow status, patch identity, agent workspace/context, result, publication identity, and failure category. Its optional `incomplete` flag identifies timeout finalization and its retained result; absence denotes a normal review. `wrapUpSubmitted` distinguishes an admitted wrap-up from a timeout that still needs to submit its prompt. The review task checkpoint retains its submission, transcript boundary, and deadline for the [investigation budget](reliability.md#investigation-budget); entering its extension phase records that decision durably. Pi also persists conversations, model turns, and tool results. This data is private source-bearing state, not just operational metadata.

A fresh installation deliberately does not recognize previous installations' publication markers. No import or backward compatibility is provided. Automatic lesson extraction and curated memory are [deferred](../plans/automatic-review-lessons.md); persistent conversations alone do not implement that feature.

## Dashboard

The optional dashboard reads review documents, Pi task records, and continuation eligibility through the running harness's public APIs. It adds no separate persistence or direct GitLab requests. Queue/history views show one row per MR revision, with filters, counts, task state, available task timestamps, bounded failure categories, and links to GitLab MRs and published comments. Search and repository filters scope the totals. Selecting a status opens its queue or history view. The browser polls every ten seconds unless paused; queue display order is not a scheduling guarantee. `wrapping_up` counts as active work; published `incomplete` reviews appear in history with their own count and filter, not as completed reviews.

A failed, faulted, aborted, or orphaned Pi outcome overrides the last workflow status for display and counts. The last workflow state remains visible when it differs. Raw task diagnostics, review bodies, transcripts, workspace paths, and credentials are not served. GET/HEAD serves the page, static assets, and `/api/status`. The only mutation is `POST /api/reviews/<key>/continue`, with `X-Wormtamer-Task` identifying the displayed failed task. It returns `202` after durable admission or `409` if that attempt is no longer eligible. The panel shows Continue only for locally eligible failures; [recovery semantics](reliability.md#manual-continuation) and the [access boundary](security.md#dashboard-access) define its limits. Fresh retry remains an offline CLI action.

The listener starts only for the daemon's run command, before review execution resumes, and closes during shutdown. A bind failure fails startup. See [deployment](../deployment.md#dashboard) for configuration and [security](security.md#dashboard-access) for the access boundary.

## Compatibility baseline

Use GitLab 17+ and an API-key chat model in the pinned Pi AI catalog. For Gemini, the baseline is version 3 or later. Do not add hypothetical compatibility work for older models or servers.

Pi Durable is experimental; persisted-state compatibility across releases is not guaranteed. There is no migration path from previous Wormtamer implementations.

## Configuration

The explicit `--config FILE` JSON file rejects unknown fields. Relative paths resolve from its directory. Required values are the database path, review-workspace path, GitLab URL/token, `model.provider`, `model.id`, `model.api_key`, and a nonempty unique repository list.

- `log_level`: `debug`, `info`, `warn`, or `error`; default `info`. Logs contain operational metadata, not transcripts.
- `wait_on_ci`: boolean; default `false`.
- Optional `review_instructions` are documented under [deployment](../deployment.md#custom-review-instructions).
- Optional dashboard binding is documented under [deployment](../deployment.md#dashboard).
- `model.thinking_level`: defaults to `medium`. Pi determines the supported levels for the selected catalog model.
- Pi Durable records the catalog provider and ID. The optional [endpoint and request ID overrides](../deployment.md#model-endpoints) do not change that selection.

URLs must be HTTP(S), without embedded credentials, query, or fragment. HTTPS is recommended. The local API endpoint, network, and storage are operator-managed. See [deployment](../deployment.md) for commands and filesystem permissions, and [reliability](reliability.md) for scheduling/publication semantics.
