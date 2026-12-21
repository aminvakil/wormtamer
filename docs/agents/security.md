# Security

## Trust and authorization

Each installation serves one team. Repository contents, review guidelines, model output, public content, and tool results are untrusted evidence. The model can run arbitrary commands inside its review VM. Isolation does not prevent prompt injection.

The configured project list bounds trusted GitLab discovery and preparation. Every listed repository is available in every review by default, without sharing controls. Trusted operations verify exact project paths and numeric identities. The PAT must have `api` scope and Reporter access to each project; administrator access is unnecessary.

## Credentials and application state

The GitLab PAT and model key are loaded by the trusted application from the configuration file. Startup reads and parses this file first and checks readability of existing SQLite state and sidecars, without enforcing file or parent-directory ownership or permission modes. Workspace overlap with configuration and state is still rejected. Filesystem protection of credentials and state is operator-managed.

Credentials are not placed in model instructions, repository URLs, command arguments, retained Git configuration, or helper environments. Configured-secret matches in prompts/transcripts are rejected before model requests, and matches in final output are rejected before publication. These checks do not identify arbitrary secrets committed to repositories.

Pi Durable persists prompts, responses, tool results, and its own diagnostics. Protect the database, review workspaces, and backups as sensitive source-bearing data. The service's structured logs contain operational identifiers and bounded failure categories, not model/tool transcripts or credentials. Debug increases operational detail; it does not dump model content.

The configured model endpoint is trusted with private review content and the model API key. The application exposes only the selected model to Pi Durable. It supplies the key through Pi's provider-scoped in-memory credential store, disables ambient credential lookup in Pi's auth context, and passes a redirect-rejecting HTTP transport to the provider. GitLab API requests also reject redirects, bound response size/time, and omit response bodies from reported errors. Plain HTTP is allowed only as an operator-managed local-network choice.

## Dashboard access

The optional dashboard has no built-in authentication or TLS. Anyone who can reach it is authorized to continue eligible failed reviews, potentially spending model quota and publishing GitLab comments. The operator chooses its listening address and is responsible for network exposure, access controls, and transport protection, including container port publishing.

Anyone able to reach the listener can read repository/MR identifiers, commit SHAs, review/task statuses, task timestamps, bounded failure categories, and GitLab links. Treat that metadata as private. The dashboard exposes no configuration, review text, transcripts, raw task errors, or filesystem browsing. Its only state-changing action is [failed-review continuation](reliability.md#manual-continuation). Untrusted display values are inserted as text, and review content is viewed on GitLab rather than rendered locally.

Continuation requires a POST with a non-simple task-identity header; the server serves no CORS permissions and rejects cross-origin/site browser requests. These checks prevent drive-by browser submissions, not direct access by network clients. Reverse proxies must preserve the public Host header. A dashboard exposed on a public address may be reachable from review VMs too.

## Review sandbox

The service prepares repositories, calls the model and publishes to GitLab outside the VM. Pi Durable's stock read and Bash tools use `RemoteExecutionEnv` over a binary `Connection` to the bundled `pi-env` inside the guest. The same connection reads repository guidelines. Codemode runs in Pi's stock QuickJS runtime and can compose only the registered tools. The service never runs a model-selected command or opens a model-selected file itself. There is no fallback to host tools.

Trusted Git processes prepare every configured repository under a root-owned mode-0700 staging directory. Authentication is a transient environment HTTP header. System/global Git configuration, helpers, hooks, prompts and redirects are disabled for setup. All credentialed process groups finish before the service validates retained configuration, transfers ownership without following symlinks and atomically renames the completed tree. A restarted preparation never authenticates inside a previously exposed tree.

Each investigation gets its own Gondolin VM. The only host directory mounted through Gondolin's native filesystem is that review's completed root, read-write at the same absolute path. It includes all its checkouts, Git metadata, `.home` and `.tmp`. The parent, staging, other reviews, service configuration and database are not mounted. The guest can modify its files and run as root **inside the VM**. Git trusts repositories beneath the mount despite the different host owner.

The service runs as root in the container. It clears the environment and drops supplementary groups before running Gondolin's native daemon and its selected VM backend as UID/GID `65532`. Host cleanup of exposed contents also runs as that identity; root removes only the empty directory. Recursive deletion as root is confined to never-exposed staging. Keep credentials and state inaccessible to UID `65532`. Trust the guest build, Gondolin and the hypervisor; do not rely on software emulation alone to contain a hostile guest. Resource exhaustion and hypervisor vulnerabilities remain deployment risks.

Gondolin mediates public HTTP(S) by default, including TLS interception, and blocks internal addresses and arbitrary TCP/UDP egress. No SSH credentials, port forwards or internal-host exceptions are configured. **A review can send private repository data to public services.** This sandbox does not enforce confidentiality against exfiltration. See [deployment](../deployment.md#review-vms) for runtime requirements.

## Publication

Only trusted application code holds GitLab write credentials. It validates the target/head, accepts only a completed bounded text answer without configured secrets, and reconciles a bot-authored publication marker. Contributors cannot suppress reviews by copying a marker into their own comments.

The agreed pi-review contract is Markdown. Wormtamer preserves that formatting, including suggestions and human callouts, and relies on GitLab's Markdown rendering rather than a custom escape/formatting layer. Treat the resulting content as untrusted review advice, not executable instructions or proof of correctness.

## Operator setup

The optional `/etc/wormtamer/setup.sh` is trusted operator code, run as root before the service. Never source it from reviewed repositories or allow the review identity to modify it. See [deployment](../deployment.md#optional-startup-setup).

Automatic learning and review memories are not enabled. Their future trust and evidence rules belong to the [deferred task](../plans/automatic-review-lessons.md).
