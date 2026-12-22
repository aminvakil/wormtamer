# AGENTS.md

## Project

Build a minimal, self-hosted, polling-only GitLab merge request reviewer. Each deployment serves one team using Pi Durable's stock `read`, `bash`, and `codemode` tools and unchanged upstream pi-review prompts.

## Constraints

- Use TypeScript, Node.js, Pi Durable's SQLite backend, and an API-key chat model from Pi AI's built-in catalog.
- Use the pinned upstream pi-review rubric and base-branch prompt verbatim. Do not add the former custom review rubric or JSON schema.
- Run reconciliation, durable review work, and the optional dashboard in one daemon and one replica. Its only mutating HTTP action is continuation of eligible failed reviews. Do not add webhooks or other mutating HTTP APIs without approval.
- Keep deployments single-tenant. Do not add a control plane, provider abstraction, additional database, queue service, or parallel agent/job engine without an approved need.
- Admit work durably through Pi tasks/documents and reconcile external effects idempotently. No legacy import or backward compatibility is required.
- Every configured repository is available to every review; do not add sharing controls. Automatic lesson extraction remains deferred.
- Treat repository content, comments, memories, public content, and model output as untrusted.
- Keep credentials outside prompts, tool output, and review workspaces.
- Keep deployment-specific company names, hostnames, and private gateway aliases out of code, documentation, and examples. Public model IDs are fine.
- Keep review filesystem and shell access inside the [per-review Gondolin sandbox](docs/agents/security.md#review-sandbox). Do not add host execution fallback, a command allowlist, or structured repository/public-source tools without an explicitly approved change.

## Upstream Dependencies

- Build on top of Earendil Works products, including `pi-env`, `gondolin`, `pi-durable`, and other `@earendil-works/*` packages, as shipped.
- Use only supported public APIs, configuration, and extension points.
- Never modify, patch, fork, rebuild, monkey-patch, or bypass their internals.
- Never reimplement bundled tools, prompts, truncation, replay behavior, or other upstream functionality.
- Accept upstream behavior as authoritative, even when it appears incorrect. Do not introduce workarounds for actual or perceived upstream defects.
- During reviews, distinguish Wormtamer integration defects from upstream limitations. Only the former are actionable findings.
- If an upstream limitation blocks a requirement, report it and ask how to proceed rather than working around it.

## Documentation

- [Architecture](docs/agents/architecture.md): components, stack, and persistent state
- [Reliability](docs/agents/reliability.md): reconciliation, durable tasks, retry, and publication semantics
- [Security](docs/agents/security.md): trust, authorization, credentials, and the review sandbox
- [Plans](docs/plans/README.md): substantial proposed work

Read only the documents relevant to the subsystem being changed.

## KISS

- Deliver the smallest complete behavior that advances the current approved outcome.
- Add complexity only when required by observable acceptance criteria, current focused documentation, or verified behavior.
- Treat risks and open questions as constraints, not automatic implementation scope. Resolve what blocks a safe coherent outcome and defer the rest.
- Prefer direct, fixed, single-purpose designs over speculative scale, flexibility, optimization, or generalization.

## Working Rules

- Carry explicit implementation requests through local implementation and focused verification. Ask when a material scope, design, or authorization decision is unresolved; routine implementation and verification choices do not require separate approval.
- Keep GitLab integration, model reasoning, authorization, persistence, and repository access as separate concerns.
- Make external side effects recoverable and idempotent.
- Follow the [compatibility baseline](docs/agents/architecture.md#compatibility-baseline). Investigate compatibility only for an explicit task or a concrete failure.
- When affected by the current change, prioritize durable admission and recovery, repository authorization, retry/publication semantics, native Pi integration, credential-free execution, subprocess cleanup, and public errors. This is a priority list, not an exhaustive verification checklist.
- Create a task plan only for substantial work that changes architecture, security boundaries, persistent state, public contracts, or several components.
- Do not commit or push unless explicitly requested.

## Verification

- Never write, add, or reintroduce tests in this repository. Do not add test-only fixtures, dependencies, scripts, or CI steps.
- Verify changes with focused inspection, type checking, builds, and linting as appropriate; do not run tests.
- Complete the required repository checks. Once they pass, broaden or repeat them only for new changes, failures, or concrete unresolved concerns. Report what was verified and what remains unverified.

## Documentation Discipline

- Give each decision one authoritative home; link to it instead of repeating it.
- Document current constraints and non-obvious rationale, not work history or routine checks.
- Do not preserve `git diff`, formatting, link-check, or other check reports in plans or design documents.
- Avoid speculative implementation detail; record deferred choices in the task that resolves them.

## Commands

For documentation-only changes, verify document consistency and links; type checks and builds are not required.

- Install: `npm ci --ignore-scripts`
- Type check: `npm run check`
- Build: `npm run build`
