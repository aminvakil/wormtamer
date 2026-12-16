# Security

## Trust and authorization

Each installation serves one team. Repository contents, review guidelines, model output, public content, and tool results are untrusted evidence. Unrestricted model-directed shell execution is intentional; prompt injection is not prevented by a command filter.

The configured project list bounds trusted GitLab discovery and preparation. Every listed repository is available in every review by default, without sharing controls. Trusted operations verify exact project paths and numeric identities. The PAT must have `api` scope and Reporter access to each project; administrator access is unnecessary.

## Credentials and application state

The GitLab PAT and model key are loaded by the trusted application from the configuration file. Startup reads and parses this file first and checks readability of existing SQLite state and sidecars, without enforcing file or parent-directory ownership or permission modes. Workspace overlap with configuration and state is still rejected. Filesystem protection of credentials and state is operator-managed.

Credentials are not placed in model instructions, repository URLs, command arguments, retained Git configuration, or helper environments. Configured-secret matches in prompts/transcripts are rejected before model requests, and matches in final output are rejected before publication. These checks do not identify arbitrary secrets committed to repositories.

Pi Durable persists prompts, responses, tool results, and its own diagnostics. Protect the database, review workspaces, and backups as sensitive source-bearing data. The service's structured logs contain operational identifiers and bounded failure categories, not model/tool transcripts or credentials. Debug increases operational detail; it does not dump model content.

The configured model endpoint is trusted with private review content and the model API key. The application exposes only the selected model to Pi Durable. It supplies the key through Pi's provider-scoped in-memory credential store, disables ambient credential lookup in Pi's auth context, and passes a redirect-rejecting HTTP transport to the provider. GitLab API requests also reject redirects, bound response size/time, and omit response bodies from reported errors. Plain HTTP is allowed only as an operator-managed local-network choice.

## Dashboard access

The optional dashboard has no built-in authentication or TLS. Anyone who can reach it is authorized to continue eligible failed reviews, potentially spending model quota and publishing GitLab comments. The operator chooses its listening address and is responsible for network exposure, access controls, and transport protection, including container port publishing. Loopback is a binding choice, not an authorization boundary against local review tools, which retain network access.

Anyone able to reach the listener can read repository/MR identifiers, commit SHAs, review/task statuses, task timestamps, bounded failure categories, and GitLab links. Treat that metadata as private. The dashboard exposes no configuration, review text, transcripts, raw task errors, or filesystem browsing. Its only state-changing action is [failed-review continuation](reliability.md#manual-continuation). Untrusted display values are inserted as text, and review content is viewed on GitLab rather than rendered locally.

Continuation requires a POST with a non-simple task-identity header; the server serves no CORS permissions and rejects cross-origin/site browser requests. These checks prevent drive-by browser submissions, not direct access by network clients. Reverse proxies must preserve the public Host header. The review identity has network access and can reach an exposed dashboard too; this is part of the accepted reachability-based authorization boundary.

## Local review agent

The credential-holding service runs as root so that it can prepare private files and launch helpers as UID/GID `65532`. The model never receives a root shell. Do not run the service and review tools under the same identity.

Pi Durable's built-in read, Bash, and codemode implementations and prompts are unchanged. Pi's `RemoteExecutionEnv` sends filesystem and shell operations over local pipes to the bundled `pi-env` helper, without SSH or a network listener. `LocalExecutionEnv` would run those operations in the service itself. The service never opens a model-selected file.

On each start or reconnect, `env -i` clears the service environment and `setpriv` drops supplementary groups and switches to the review identity before executing the helper. It receives only `PATH`, `LANG`, and the review's `HOME` and `TMPDIR`, with no credential-bearing descriptors. Pi owns file handles, streaming, cancellation, truncation, and output spills.

Codemode runs through Pi's stock QuickJS implementation and can compose only the registered read/Bash tools. The application adds no model-facing GitLab or state-administration capability. Filesystem access to its typed documents and credentials depends on the operator-managed permissions described above.

Before model execution, trusted Git processes prepare all repositories beneath a root-owned mode-0700 staging directory. Authentication is a transient environment HTTP header. Global/system Git configuration, helpers, hooks, prompts, and redirects are disabled for setup. All credentialed process groups finish before retained configuration is validated and ownership is transferred without following repository symlinks. The complete root is atomically exposed to the helper identity. A restarted preparation rebuilds only its own destination and never authenticates inside a previously exposed tree.

After handoff, repositories and Git metadata are mutable. Read accepts absolute paths, and Bash has ordinary filesystem mutation, process creation, and network access. There is no application sandbox, path confinement, command allowlist, permission UI, or network broker. Deliberately detached processes may survive native process-group cleanup; filesystem capacity and optional deployment-level restrictions are operator concerns.

Workspaces survive interruption so stock durable tools can resume against the same files. Closing a helper does not delete its home, temporary files, or workspace. Cleanup of a finished review deletes tool-mutable contents under the same credential-free UID; root only removes the empty top-level directory. Recursive root deletion is reserved for never-exposed private staging, so a surviving tool cannot redirect privileged deletion through a symlink race.

## Publication

Only trusted application code holds GitLab write credentials. It validates the target/head, accepts only a completed bounded text answer without configured secrets, and reconciles a bot-authored publication marker. Contributors cannot suppress reviews by copying a marker into their own comments.

The agreed pi-review contract is Markdown. Wormtamer preserves that formatting, including suggestions and human callouts, and relies on GitLab's Markdown rendering rather than a custom escape/formatting layer. Treat the resulting content as untrusted review advice, not executable instructions or proof of correctness.

## Operator setup

The optional `/etc/wormtamer/setup.sh` is trusted operator code, run as root before the service. Never source it from reviewed repositories or allow the review identity to modify it. See [deployment](../deployment.md#optional-startup-setup).

Automatic learning and review memories are not enabled. Their future trust and evidence rules belong to the [deferred task](../plans/automatic-review-lessons.md).
