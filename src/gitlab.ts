import { setTimeout as delay } from "node:timers/promises";

export interface Project {
  id: number;
  path: string;
  defaultBranch: string;
}

export interface MergeRequest {
  projectId: number;
  iid: number;
  head: string;
  targetBranch: string;
  title: string;
  state: string;
  draft: boolean;
}

export class GitLabError extends Error {
  constructor(
    public readonly category: string,
    public readonly retryable = false,
    public readonly retryAfterMs = 0,
  ) {
    super(category);
    this.name = "GitLabError";
  }
}

const metadataLimit = 256 * 1024;
const listLimit = 2 * 1024 * 1024;
const maxPages = 10;
const perPage = 100;
const maxRetryAfterMs = 24 * 60 * 60 * 1000;
const shaPattern = /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/;
const waitingStatuses = new Set([
  "created", "waiting_for_resource", "preparing", "pending", "running", "failed",
  "canceling", "canceled", "skipped", "manual", "scheduled", "waiting_for_callback",
]);
const finalDiffStates = new Set([
  "collected", "empty", "overflow", "without_files", "timeout",
  "overflow_commits_safe_size", "overflow_diff_files_limit", "overflow_diff_lines_limit",
]);

type ObjectValue = Record<string, unknown>;

function malformed(): never {
  throw new GitLabError("malformed_gitlab_response");
}

function object(value: unknown): ObjectValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) malformed();
  return value as ObjectValue;
}

function id(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) malformed();
  return value;
}

function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) malformed();
  return value;
}

function sha(value: unknown): string {
  const result = string(value);
  if (!shaPattern.test(result)) malformed();
  return result.toLowerCase();
}

function pageValues(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > perPage) malformed();
  return value;
}

function nextPage(headers: Headers, page: number, count: number): boolean {
  const next = headers.get("x-next-page");
  // A full page without pagination metadata cannot establish absence.
  if (next === null) return count === perPage;
  if (next === "") return false;
  if (next !== String(page + 1)) throw new GitLabError("malformed_gitlab_pagination");
  return true;
}

function parseMR(value: unknown, project: Project, detail: boolean): MergeRequest {
  const raw = object(value);
  if (id(raw.project_id) !== project.id) malformed();
  const state = string(raw.state);
  if (!["opened", "closed", "merged", "locked"].includes(state)) malformed();
  if (typeof raw.draft !== "boolean" ||
      (raw.work_in_progress !== undefined && typeof raw.work_in_progress !== "boolean")) malformed();
  const head = detail ? sha(object(raw.diff_refs).head_sha) : sha(raw.sha);
  if (detail && raw.sha !== undefined && sha(raw.sha) !== head) malformed();
  return {
    projectId: project.id, iid: id(raw.iid), head,
    targetBranch: string(raw.target_branch), title: string(raw.title), state,
    draft: raw.draft || raw.work_in_progress === true,
  };
}

function requireCurrent(actual: MergeRequest, expected: MergeRequest): void {
  if (actual.state !== "opened") throw new GitLabError("merge_request_not_open");
  if (actual.head !== expected.head.toLowerCase()) throw new GitLabError("merge_request_head_changed");
}

function mrPath(project: Project, mr: Pick<MergeRequest, "projectId" | "iid">): string {
  if (id(mr.projectId) !== id(project.id)) throw new GitLabError("review_identity_mismatch");
  return `/api/v4/projects/${project.id}/merge_requests/${id(mr.iid)}`;
}

export class GitLab {
  readonly #baseURL: string;
  readonly #token: string;
  #notBefore = 0;

  constructor({ baseURL, token }: { baseURL: string; token: string }) {
    let url: URL;
    try {
      url = new URL(baseURL);
    } catch {
      throw new GitLabError("gitlab_configuration_invalid");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || !token || /[\r\n]/.test(token)) {
      throw new GitLabError("gitlab_configuration_invalid");
    }
    this.#baseURL = url.href.replace(/\/+$/, "");
    this.#token = token;
  }

  async project(path: string, signal?: AbortSignal): Promise<Project> {
    if (!path || path.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new GitLabError("repository_unauthorized");
    }
    const { data } = await this.request(`/api/v4/projects/${encodeURIComponent(path)}`, signal);
    return this.parseProject(data, path);
  }

  async openMergeRequests(project: Project, signal?: AbortSignal): Promise<MergeRequest[]> {
    await this.checkProject(project, signal);
    const result: MergeRequest[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const { data, headers } = await this.request(
        `/api/v4/projects/${project.id}/merge_requests?state=opened&per_page=${perPage}&page=${page}`,
        signal, undefined, listLimit,
      );
      const entries = pageValues(data);
      for (const entry of entries) {
        const mr = parseMR(entry, project, false);
        if (mr.state !== "opened") malformed();
        result.push(mr);
      }
      if (!nextPage(headers, page, entries.length)) return result;
    }
    throw new GitLabError("merge_request_list_page_limit_exceeded");
  }

  async mergeRequest(project: Project, iid: number, signal?: AbortSignal): Promise<MergeRequest> {
    return (await this.loadMR(project, iid, signal)).mr;
  }

  async ciReady(project: Project, mr: MergeRequest, signal?: AbortSignal): Promise<boolean> {
    mrPath(project, mr);
    const current = await this.loadMR(project, mr.iid, signal);
    requireCurrent(current.mr, mr);
    if (current.raw.head_pipeline === null) return true;
    const pipeline = object(current.raw.head_pipeline);
    const pipelineID = id(pipeline.id);
    id(pipeline.project_id);
    const pipelineSHA = sha(pipeline.sha);
    if (pipelineSHA !== current.mr.head) {
      // GraphQL's source-SHA-aware diff_head_pipeline association is authoritative
      // for generated merged-results commits. REST alone cannot confirm these.
      const { data } = await this.request("/api/graphql", signal, {
        query: `query($project: ID!, $iid: String!) {
          project(fullPath: $project) {
            id
            mergeRequest(iid: $iid) { id state diffHeadSha headPipeline { id sha } }
          }
        }`,
        variables: { project: project.path, iid: String(mr.iid) },
      });
      const response = object(data);
      if (response.errors !== undefined) {
        if (!Array.isArray(response.errors)) malformed();
        if (response.errors.length !== 0) throw new GitLabError("gitlab_graphql_error");
      }
      const confirmedProject = object(object(response.data).project);
      const confirmedMR = object(confirmedProject.mergeRequest);
      if (confirmedProject.id !== `gid://gitlab/Project/${project.id}` ||
          confirmedMR.id !== `gid://gitlab/MergeRequest/${id(current.raw.id)}`) malformed();
      const confirmedHead = sha(confirmedMR.diffHeadSha);
      const confirmedState = string(confirmedMR.state);
      if (!["opened", "closed", "merged", "locked"].includes(confirmedState)) malformed();
      requireCurrent({ ...current.mr, state: confirmedState, head: confirmedHead }, mr);
      if (confirmedMR.headPipeline === null) {
        throw new GitLabError("merge_request_pipeline_identity_unresolved", true);
      }
      const confirmedPipeline = object(confirmedMR.headPipeline);
      if (confirmedPipeline.id !== `gid://gitlab/Ci::Pipeline/${pipelineID}` ||
          sha(confirmedPipeline.sha) !== pipelineSHA) {
        throw new GitLabError("merge_request_pipeline_identity_unresolved", true);
      }
    }
    if (pipeline.status === "success") return true;
    if (waitingStatuses.has(string(pipeline.status))) return false;
    throw new GitLabError("unknown_merge_request_pipeline_status");
  }

  async patchId(project: Project, mr: MergeRequest, signal?: AbortSignal): Promise<string | null> {
    const path = mrPath(project, mr);
    const current = await this.loadMR(project, mr.iid, signal);
    requireCurrent(current.mr, mr);
    const { data, headers } = await this.request(`${path}/versions?per_page=${perPage}&page=1`, signal);
    const versions = pageValues(data).map(object);
    const more = nextPage(headers, 1, versions.length);
    let selected: ObjectValue | undefined;
    for (const version of versions) {
      id(version.id);
      if (id(version.merge_request_id) !== id(current.raw.id)) malformed();
      if (sha(version.head_commit_sha) === current.mr.head &&
          (!selected || id(version.id) > id(selected.id))) selected = version;
    }
    if (!selected) {
      if (more) throw new GitLabError("merge_request_diff_version_limit_exceeded");
      throw new GitLabError("merge_request_patch_id_pending", true);
    }
    if (!finalDiffStates.has(string(selected.state))) throw new GitLabError("unknown_merge_request_diff_state");
    if (selected.patch_id_sha !== null) return sha(selected.patch_id_sha);
    if (selected.state === "collected") throw new GitLabError("merge_request_patch_id_pending", true);
    return null;
  }

  async findNote(project: Project, mr: MergeRequest, marker: string, signal?: AbortSignal): Promise<number | null> {
    const path = mrPath(project, mr);
    if (!marker || Buffer.byteLength(marker) > 256 || /[\r\n]/.test(marker)) {
      throw new GitLabError("invalid_publication_marker");
    }
    await this.checkProject(project, signal);
    const userID = await this.userID(signal);
    for (let page = 1; page <= maxPages; page++) {
      const { data, headers } = await this.request(
        `${path}/notes?order_by=created_at&sort=desc&per_page=${perPage}&page=${page}`,
        signal, undefined, listLimit,
      );
      const entries = pageValues(data);
      for (const entry of entries) {
        const note = object(entry);
        const noteID = id(note.id);
        const authorID = id(object(note.author).id);
        if (typeof note.body !== "string") malformed();
        if (authorID === userID && note.body.split(/\r?\n/).includes(marker)) return noteID;
      }
      if (!nextPage(headers, page, entries.length)) return null;
    }
    throw new GitLabError("note_search_limit_exceeded");
  }

  async publishNote(project: Project, mr: MergeRequest, body: string, signal?: AbortSignal): Promise<number> {
    const path = mrPath(project, mr);
    if (!body || Buffer.byteLength(body) > 64 * 1024) throw new GitLabError("note_body_limit_exceeded");
    const current = await this.loadMR(project, mr.iid, signal);
    requireCurrent(current.mr, mr);
    const userID = await this.userID(signal);
    // Never retry a POST here: a lost response must be reconciled through findNote.
    const { data } = await this.request(`${path}/notes`, signal, { body });
    const note = object(data);
    if (id(object(note.author).id) !== userID || note.body !== body) malformed();
    return id(note.id);
  }

  private parseProject(data: unknown, path: string): Project {
    const raw = object(data);
    const project = { id: id(raw.id), path: string(raw.path_with_namespace), defaultBranch: string(raw.default_branch) };
    if (project.path !== path) throw new GitLabError("repository_unauthorized");
    return project;
  }

  private async checkProject(project: Project, signal?: AbortSignal): Promise<void> {
    const { data } = await this.request(`/api/v4/projects/${id(project.id)}`, signal);
    if (this.parseProject(data, project.path).id !== project.id) throw new GitLabError("review_identity_mismatch");
  }

  private async loadMR(project: Project, iid: number, signal?: AbortSignal): Promise<{ raw: ObjectValue; mr: MergeRequest }> {
    id(iid);
    await this.checkProject(project, signal);
    const { data } = await this.request(mrPath(project, { projectId: project.id, iid }), signal);
    const raw = object(data);
    id(raw.id);
    const mr = parseMR(raw, project, true);
    if (mr.iid !== iid) malformed();
    return { raw, mr };
  }

  private async userID(signal?: AbortSignal): Promise<number> {
    const { data } = await this.request("/api/v4/user", signal);
    return id(object(data).id);
  }

  private async request(
    path: string, signal?: AbortSignal, body?: object, limit = metadataLimit,
  ): Promise<{ data: unknown; headers: Headers }> {
    try {
      while (this.#notBefore > Date.now()) {
        await delay(this.#notBefore - Date.now(), undefined, { signal });
      }
    } catch {
      throw new GitLabError("gitlab_request_aborted", true);
    }
    const timeout = AbortSignal.timeout(30_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response | undefined;
    try {
      response = await fetch(this.#baseURL + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "PRIVATE-TOKEN": this.#token,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual", signal: combined,
      });
      if (response.status >= 300 && response.status < 400) throw new GitLabError("gitlab_redirect_rejected");
      if (!response.ok) throw this.statusError(response);
      if (!response.body) malformed();
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > limit) throw new GitLabError("gitlab_response_limit_exceeded");
        chunks.push(chunk);
      }
      let data: unknown;
      try {
        data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length)));
      } catch {
        malformed();
      }
      return { data, headers: response.headers };
    } catch (error) {
      if (error instanceof GitLabError) throw error;
      if (signal?.aborted) throw new GitLabError("gitlab_request_aborted", true);
      if (timeout.aborted) throw new GitLabError("gitlab_request_timeout", true);
      throw new GitLabError(response ? "gitlab_response_read_failed" : "gitlab_network_failure", true);
    } finally {
      await response?.body?.cancel().catch(() => {});
    }
  }

  private statusError(response: Response): GitLabError {
    const status = response.status;
    if (status === 401) return new GitLabError("gitlab_invalid_credentials");
    if (status === 403 || status === 404) return new GitLabError("gitlab_authorization_failed");
    if (status !== 408 && status !== 429 && status < 500) return new GitLabError("gitlab_request_rejected");
    const header = response.headers.get("retry-after");
    const now = Date.now();
    let retryAfterMs = 0;
    let valid = false;
    if (header !== null) {
      if (/^\d+$/.test(header)) {
        retryAfterMs = Number(header) * 1000;
        valid = true;
      } else if (/^[A-Za-z]{3}, /.test(header)) {
        const when = Date.parse(header);
        if (Number.isFinite(when)) {
          retryAfterMs = Math.max(0, when - now);
          valid = true;
        }
      }
    }
    if (retryAfterMs > maxRetryAfterMs) return new GitLabError("retry_after_exceeds_limit");
    const gateDelay = valid ? retryAfterMs : status === 429 ? 5 * 60 * 1000 : 0;
    this.#notBefore = Math.max(this.#notBefore, now + gateDelay);
    return new GitLabError(
      status === 408 ? "gitlab_request_timeout" : status === 429 ? "gitlab_rate_limited" : "gitlab_server_failure",
      true, retryAfterMs,
    );
  }
}
