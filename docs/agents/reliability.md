# Reliability

## Admission and reconciliation

The daemon scans every configured project at startup and five minutes after each completed cycle. Scans have no durable cursor: repeating them is safe because admission atomically creates the review-identity index entry, document, and Pi Durable task. Identity is GitLab instance, numeric project ID, MR IID, and head SHA. Existing jobs, including failures, are not reset by another scan.

Only open, non-draft MRs are admitted. GitLab project paths are resolved exactly; a rename requires a configuration update. Each project scan reads up to ten pages of 100 open MRs and fails rather than claiming a complete scan beyond that bound. A project failure does not erase earlier admissions or prevent scanning other projects, except application-wide rate limiting stops the cycle.

## Grace period and CI

The grace deadline is measured from local admission, once per new head. It survives restart and duplicate scans. Fresh GitLab validation discards a closed or changed-head MR before preparation and again before generation/publication. A temporarily draft MR waits without occupying the review slot; returning to ready at the same SHA resumes its existing task. Already-running model work is not interrupted merely because a later scan observes a new head.

When `wait_on_ci` is enabled, only a successful pipeline associated with the current MR head, or an explicit absence of a selected pipeline, allows new model work. Non-success statuses wait and are checked again after one minute using durable sleeps. API failures and malformed metadata are not interpreted as no pipeline. Generated merged-results commits require GitLab's GraphQL current-diff-head association; matching a target-branch pipeline is insufficient.

CI waiting does not occupy the deployment's active-review slot or consume the GitLab retry budget. Every check refreshes pipeline selection, so a successful replacement pipeline on the same head unblocks the same review. With CI waiting disabled, the application makes no CI eligibility checks.

A single durable slot permits one repository-preparation/model review at a time. Other ready tasks sleep and retry the slot. Retry backoffs release it, and preparation/generation reacquire it before doing work. A terminal task cannot strand the slot indefinitely: the next contender can reclaim it. Publication retries with a stored result do not need another model run.

## Patch equivalence

Within retained deployment state, the current head's GitLab patch ID can match the latest completed canonical review for the same MR. Such a job completes as equivalent without preparation, model work, or another comment. The canonical review must have a local result and publication; an equivalent job is never itself canonical.

If GitLab is still collecting the patch ID, wait once for a minute, then proceed without equivalence if it remains pending. Explicit unavailability also permits a normal review. Other lookup failures use normal failure handling.

Patch IDs ignore whitespace and can stay equal despite changes to target-branch context. These are accepted limitations of equivalence; exact head SHA remains the review identity.

## Durable execution and retries

Pi Durable checkpoints the agent conversation and tool work. Its own replay policy decides how interrupted tools recover: arbitrary Bash commands are not declared replay-safe by Wormtamer. Codemode's stock journal reuses finished nested calls. The application never recreates a completed agent run merely to retry publication.

A persisted ten-minute deadline bounds each review run across restarts. Expiry aborts the child conversation and fails the review; there is no replacement prompt or synthesized incomplete-review comment. Pi's native model-request retries and compaction remain unchanged. A terminal model failure is inspectable and may be explicitly retried after correction.

GitLab transport/timeouts, `408`, `429`, and server failures, and transient preparation failures, receive at most five attempts per workflow phase. Backoff starts at five seconds and caps at five minutes. A supported `Retry-After` is a minimum wait, up to 24 hours; a longer value fails instead of retrying early. The shared GitLab client gates subsequent requests, with a five-minute gate for `429` without a valid header. This request gate is process-local; task retry deadlines are durable.

Permanent configuration/authorization errors fail. Unexpected application errors do not silently degrade into successful reviews. Pi task faults are separately visible in task status and operational logs. A stopped service can requeue a failed task using the local retry command; a retained result resumes publication rather than generation.

## Publication

A fresh installation UUID and deterministic revision key form a hidden marker. The publication path searches up to 1,000 newest notes and accepts only an exact marker line authored by the authenticated bot. It fails closed when absence cannot be established. It does not import or recover another installation's comments.

Before generation, an existing marker can recover an interrupted publication. Before posting, the application searches again, rechecks the current MR head, and reuses the persisted Markdown result. GitLab note creation is never retried blindly: a failed/lost POST response returns to marker reconciliation. The note ID is checkpointed before workflow completion.

GitLab writes and local commits are not atomic; this is at-least-once execution with reconciled external effects, not a general exactly-once guarantee. GitLab cannot condition note creation atomically on a head SHA, so a push can still race the final check. Each note identifies the reviewed SHA.

The Markdown result is nonempty, at most 60 KiB, and excludes known configured secrets. The complete note, including head and marker, is bounded by 64 KiB. The application does not reinterpret pi-review output through the former structured-findings contract.

## Filesystem and lifecycle

Preparation is bounded by a two-minute deadline. It terminates credentialed Git process groups and exposes no partial root. Unfinished agent workspaces are persistent recovery inputs, not startup garbage: do not clear their volume between restarts.

Completed, obsolete, and failed review tasks close their execution helper before removing their own review root. Cleanup failure is a visible task failure rather than a successful review; operator cleanup may be needed. Workspace capacity and deliberately detached shell descendants remain operator boundaries.

SIGTERM stops reconciliation and closes Pi Durable without aborting durable work. Helpers are stopped, but unfinished workspace files remain for recovery. The SQLite adapter's default WAL/NORMAL settings protect committed work against process crashes; the newest commits may be lost on host/power failure. The CLI enforces one writer with an OS lock held by the service process until exit. Monitor disk usage, and back up both state and workspaces while stopped, as described in [deployment](../deployment.md#backups).
