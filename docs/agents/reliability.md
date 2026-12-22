# Reliability

## Admission and reconciliation

The daemon scans every configured project at startup and five minutes after each completed cycle. Scans have no durable cursor: repeating them is safe because admission atomically creates the review-identity index entry, document, and Pi Durable task. Identity is GitLab instance, numeric project ID, MR IID, and head SHA. A scan never retries an existing job.

Only open, non-draft MRs are admitted. GitLab project paths are resolved exactly; a rename requires a configuration update. Each project scan reads up to ten pages of 100 open MRs and fails rather than claiming a complete scan beyond that bound. A project failure does not erase earlier admissions or prevent scanning other projects, except application-wide rate limiting stops the cycle.

After a successful project scan, a failed review becomes `obsolete` if its MR is absent from the open list or has a different head. Drafts count as open. The failure details remain available, but Continue and retry are disabled until the same revision is current again.

## Review eligibility and CI

Fresh GitLab validation discards a closed or changed-head MR before preparation and again before generation/publication. A temporarily draft MR waits without occupying the review slot; returning to ready at the same SHA resumes its existing task. Already-running model work is not interrupted merely because a later scan observes a new head.

When `wait_on_ci` is enabled, only a successful pipeline associated with the current MR head, or an explicit absence of a selected pipeline, allows new model work. Non-success statuses wait and are checked again after one minute using durable sleeps. API failures and malformed metadata are not interpreted as no pipeline. Generated merged-results commits require GitLab's GraphQL current-diff-head association; matching a target-branch pipeline is insufficient.

CI waiting does not occupy the deployment's active-review slot or consume the GitLab retry budget. Every check refreshes pipeline selection, so a successful replacement pipeline on the same head unblocks the same review. With CI waiting disabled, the application makes no CI eligibility checks.

A single durable slot permits one repository-preparation/model review at a time, including timeout finalization. Ready tasks waiting for the slot check only local Pi state every five seconds. A terminal holder's slot can be reclaimed. Draft, CI, patch-ID and retry waits release the slot. Publication with a stored result needs neither the slot nor another model run.

Only a task that acquires the slot in `wait_slot` returns to `gate` to repeat all applicable eligibility checks. When preparation or submission resumes after a draft wait or retry backoff, it reacquires the slot and revalidates the repository and the MR's head, open state and draft status, but does not repeat CI or patch-equivalence checks.

## Patch equivalence

Within retained deployment state, the current head's GitLab patch ID can match the latest completed canonical review for the same MR. Such a job completes as equivalent without preparation, model work, or another comment. The canonical review must have a complete local result and publication; neither an incomplete review nor an equivalent job is ever canonical.

If GitLab is still collecting the patch ID, wait once for a minute, then proceed without equivalence if it remains pending. Explicit unavailability also permits a normal review. Other lookup failures use normal failure handling.

Patch IDs ignore whitespace and can stay equal despite changes to target-branch context. These are accepted limitations of equivalence; exact head SHA remains the review identity.

## Durable execution and retries

Pi Durable checkpoints the agent conversation and tool work. Its own replay policy decides how interrupted tools recover: arbitrary Bash commands are not declared replay-safe by Wormtamer. Codemode's stock journal reuses finished nested calls. The application never recreates a completed agent run merely to retry publication.

Pi's native model-request retries and compaction remain unchanged. A terminal model failure is inspectable and may be explicitly retried after correction; only investigation deadline expiry triggers wrap-up.

The workflow makes at most five attempts per phase for GitLab transport errors, timeouts, `408`, `429` and server failures, as well as transient preparation and VM startup failures. Retrying VM startup reuses the prepared archive. Backoff starts at five seconds and caps at five minutes. A supported `Retry-After` is a minimum wait, up to 24 hours; a longer value fails instead of retrying early. The shared GitLab client gates subsequent requests, with a five-minute gate for `429` without a valid header. This request gate is process-local; task retry deadlines are durable.

Permanent configuration/authorization errors fail. Unexpected application errors do not silently degrade into successful reviews. Pi task faults are separately visible in task status and operational logs. A stopped service can requeue a failed task using the local retry command; a retained result, including a partial result, resumes publication rather than generation. Explicit retry of a published `incomplete` review instead clears its result/publication pointer and starts fresh investigation. Earlier partial comments remain in GitLab.

### Manual continuation

The dashboard's Continue action requires a terminal failure with sufficient saved state. [Obsolete failures](#admission-and-reconciliation) are not eligible. It never starts fresh investigation. Admission compares the displayed task ID and rechecks eligibility atomically, so duplicate or stale requests cannot create another attempt. The new task still validates repository authorization and the open MR's head, respects draft/CI waiting and the active-review slot, and reconciles publication markers.

A saved final answer resumes publication without a model call or workspace reconstruction, preserving its publication identity. Otherwise the source conversation must be idle, have no live tasks (including compactions) or queued inputs, and Pi's derived context must end in a user message or tool results. Complete recorded checkout metadata must match the configured repository set. The dashboard uses local state only: GitLab state and commit availability are checked by the queued workflow, not guaranteed by the button.

Model continuation creates a native Pi history fork owned by the new review task, then submits `type: "continue"` after preparation. A fork keeps Pi's transcript/compaction semantics while giving the new task cancellation ownership; the previous terminal task cannot own that new work. No replacement review prompt is submitted. Preparation rebuilds clean checkouts at the recorded heads and original merge base, at the recorded paths, in private credentialed staging. Missing commits, changed repository identities, or incompatible metadata fail rather than switching to current tips or a fresh review. A tool-free wrap-up continuation runs the same checks but discards staging without creating a VM archive.

Failed workspaces remain subject to normal deletion. Reconstruction does not restore local edits, generated files, home-directory changes, temporary output, or historical remote-ref tips. A separate context notice tells the agent that earlier tool results describe the previous workspace. Each explicit continuation receives a fresh [investigation budget](#investigation-budget), without counting its inherited history; a failed wrap-up instead continues with tools disabled, its incomplete flag retained, and a fresh wrap-up deadline. If the timeout was recorded but the wrap-up request was not yet admitted, continuation submits that wrap-up prompt first. Restart never refreshes an already-admitted deadline. Failures without answerable context or a saved final answer, and successful or published incomplete reviews, have no Continue action. Fresh investigation requires the separate [offline retry command](../deployment.md#retry-a-failed-or-incomplete-review).

### Investigation budget

Investigation starts with a persisted ten-minute deadline. At that deadline, the workflow checks the original submission first: a completed answer proceeds normally and a terminal model failure remains a failure. Otherwise, it sums each generation request's elapsed time beyond a 30-second allowance. At least two minutes of accumulated excess grants one extension to twenty minutes from the original admission, leaving the conversation and any in-flight request or tool running. Many ordinary requests and slow tools do not earn credit merely by occupying the budget. The allowance and threshold are fixed heuristics, not provider performance guarantees; request time includes model generation and thinking, not just network or queue latency.

Accounting uses Pi's raw assistant entries and native durations, including failed request attempts, plus a task memo for the current unfinished request even before its first token. Only the original ten-minute window counts, even if recovery evaluates it late. Tool execution, generation retry backoff, compaction, and unknown durations earn no credit. A harness-instance-specific request memo excludes service downtime; interrupted attempts without a retained native duration are conservatively uncredited. The transcript boundary recorded at admission excludes older fork history, while raw entry reads retain evidence across compaction.

Submission identity, accounting boundary, absolute deadline, and the extension phase are durable task state. The first deadline expires its completion signal key, so the extension observes the same submission through five-second durable polling rather than resubmitting work or reusing that signal. The active-review slot remains held. Restart cannot refresh either deadline, repeat the extension, or extend an already elapsed twenty-minute cap. Exhausting the applicable investigation budget enters [timeout wrap-up](#timeout-wrap-up).

### Timeout wrap-up

When the investigation budget is exhausted, the workflow marks the review `wrapping_up` and aborts the current model/tool work, waiting for the child conversation to become idle. The application then submits a wrap-up request in that same conversation with tools disabled and at most one tool round, so an unexpected tool call cannot restart investigation. The request asks for only supported findings already established, coverage limitations, and an incomplete statement instead of a correctness verdict. It contains no time budget.

Finalization has its own persisted two-minute deadline, starting after cancellation. Model/tool cancellation and cleanup can add overhead to the investigation and finalization budgets. Configuration, wrap-up admission, and the parent's answer wait are committed together with a distinct submission/signal key. Recovery before that commit may repeat cancellation; recovery after it waits for the admitted wrap-up rather than aborting or resubmitting it. Neither deadline is refreshed by restart.

Only a completed, validated finalization answer proceeds to publication, with an application-generated notice that coverage is incomplete and the comment is not approval. Publication finishes with workflow status `incomplete` and a completed Pi task. If finalization fails, exceeds its deadline, or returns an invalid answer, the workflow fails and publishes nothing; it never substitutes transcript fragments or a fabricated summary.

## Publication

A fresh installation UUID and deterministic revision key form a hidden marker. Partial publications also include the retained model conversation ID: publication recovery reuses that marker, while fresh investigation after an explicit incomplete-review retry can publish a new partial comment without mistaking an older one for its result. The publication path searches up to 1,000 newest notes and accepts only an exact marker line authored by the authenticated bot. It fails closed when absence cannot be established. It does not import or recover another installation's comments.

Before generation, an existing marker can recover an interrupted publication. Before posting, the application searches again, rechecks the current MR head, and reuses the persisted Markdown result. GitLab note creation is never retried blindly: a failed/lost POST response returns to marker reconciliation. The note ID is checkpointed before workflow completion.

GitLab writes and local commits are not atomic; this is at-least-once execution with reconciled external effects, not a general exactly-once guarantee. GitLab cannot condition note creation atomically on a head SHA, so a push can still race the final check. Each note identifies the reviewed SHA.

The Markdown result is nonempty, at most 60 KiB, and excludes known configured secrets. The complete note, including head and marker, is bounded by 64 KiB. The application does not reinterpret pi-review output through the former structured-findings contract.

## Filesystem and lifecycle

Host preparation has a two-minute deadline covering Git, archiving and staging cleanup. It terminates subprocess groups on cancellation. The next preparation for that review or terminal cleanup removes interrupted staging. Keep unfinished reviews' archives across restarts.

Before admitting a tool-enabled investigation, the workflow opens its `pi-env` connection. Each connection starts a [fresh VM](security.md#review-sandbox) and extracts the archive before launching `pi-env`. Boot and extraction share a separate two-minute deadline. A failure stops admission; a failed optional guidelines lookup after connection does not.

Pi Durable resumes unfinished work with its normal tool replay rules. After a service restart or lost connection, the next filesystem operation reconstructs the original checkouts at the same paths without fetching from GitLab. Local edits, generated files, home changes and temporary output (including full tool output files) are lost. Each reconstruction has a distinct generation ID in the context notice so Pi reports successive resets to the model. Connection failures during tool calls surface as tool errors.

The workflow closes the connection when switching to tool-free wrap-up or before publication, so a GitLab wait does not keep guest processes alive. Terminal cleanup closes the connection before deleting the private archive. Workspace removal failures are visible task failures.

SIGTERM stops reconciliation and closes Pi Durable without aborting durable work. VMs are discarded, but unfinished reviews' archives remain for recovery. The SQLite adapter's default WAL/NORMAL settings protect committed work against process crashes; the newest commits may be lost on host/power failure. The CLI enforces one writer with an OS lock held by the service process until exit. Monitor disk usage, and back up both state and workspaces while stopped, as described in [deployment](../deployment.md#backups).
