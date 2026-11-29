import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { GitLab, GitLabError, type MergeRequest, type Project } from "../src/gitlab.js";

const token = "private-test-token";
const head = "a".repeat(40);
const generated = "b".repeat(40);
const project: Project = { id: 42, path: "group/project", defaultBranch: "main" };
const mr: MergeRequest = {
  projectId: 42, iid: 7, head, targetBranch: "main", title: "Review this", state: "opened", draft: false,
};
const rawProject = { id: 42, path_with_namespace: project.path, default_branch: "main" };
const rawMR = {
  id: 8, project_id: 42, iid: 7, sha: head, diff_refs: { head_sha: head },
  target_branch: "main", title: mr.title, state: "opened", draft: false,
};
const mrPath = "/gitlab/api/v4/projects/42/merge_requests/7";
const marker = "<!-- wormtamer:revision=exact-new-marker -->";

function json(response: ServerResponse, value: unknown): void {
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(value));
}

function note(id: number, body: string, author = 77): object {
  return { id, body, author: { id: author } };
}

async function payload(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function fixture(
  t: TestContext,
  handler: (request: IncomingMessage, response: ServerResponse, url: URL) => boolean | Promise<boolean>,
): Promise<{ client: GitLab; baseURL: string }> {
  const errors: unknown[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      assert.equal(request.headers["private-token"], token);
      assert.equal(request.headers.accept, "application/json");
      const url = new URL(request.url!, "http://localhost");
      if (await handler(request, response, url)) return;
      switch (url.pathname) {
        case "/gitlab/api/v4/projects/group%2Fproject":
        case "/gitlab/api/v4/projects/42": json(response, rawProject); break;
        case "/gitlab/api/v4/user": json(response, { id: 77 }); break;
        case mrPath: json(response, rawMR); break;
        default: assert.fail(`Unexpected request: ${request.method} ${url.pathname}`);
      }
    })().catch((error: unknown) => {
      errors.push(error);
      response.statusCode = 500;
      response.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.deepEqual(errors, []);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseURL = `http://127.0.0.1:${address.port}/gitlab`;
  return { client: new GitLab({ baseURL, token }), baseURL };
}

function failure(category: string, retryable = false, retryAfterMs = 0): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof GitLabError);
    assert.equal(error.category, category);
    assert.equal(error.retryable, retryable);
    assert.equal(error.retryAfterMs, retryAfterMs);
    assert.equal(error.message, category);
    assert.equal(error.cause, undefined);
    assert.ok(!String(error).includes(token));
    return true;
  };
}

test("exact project resolution, paginated open MRs, and rename authorization", async (t) => {
  let renamed = false;
  const pages: string[] = [];
  const { client } = await fixture(t, (_request, response, url) => {
    if (url.pathname === "/gitlab/api/v4/projects/group%2Fproject" || url.pathname === "/gitlab/api/v4/projects/42") {
      json(response, { ...rawProject, path_with_namespace: renamed ? "group/renamed" : project.path });
      return true;
    }
    if (url.pathname === "/gitlab/api/v4/projects/42/merge_requests") {
      assert.equal(url.searchParams.get("state"), "opened");
      assert.equal(url.searchParams.get("per_page"), "100");
      const page = url.searchParams.get("page")!;
      pages.push(page);
      if (page === "1") {
        response.setHeader("X-Next-Page", "2");
        json(response, [{ ...rawMR, sha: head.toUpperCase() }]);
      } else {
        response.setHeader("X-Next-Page", "");
        json(response, [{ ...rawMR, iid: 9, draft: true }]);
      }
      return true;
    }
    return false;
  });
  assert.deepEqual(await client.project(project.path), project);
  assert.deepEqual(await client.openMergeRequests(project), [mr, { ...mr, iid: 9, draft: true }]);
  assert.deepEqual(await client.mergeRequest(project, 7), mr);
  assert.deepEqual(pages, ["1", "2"]);
  renamed = true;
  await assert.rejects(client.project(project.path), failure("repository_unauthorized"));
  await assert.rejects(client.openMergeRequests(project), failure("repository_unauthorized"));
  assert.deepEqual(pages, ["1", "2"]);
});

test("pagination fails closed at bounds and for malformed cursors", async (t) => {
  for (const mode of ["mrs", "notes", "bad cursor", "missing cursor"] as const) {
    await t.test(mode, async (t) => {
      let pages = 0;
      const { client } = await fixture(t, (_request, response, url) => {
        if (!url.pathname.endsWith("/notes") && !url.pathname.endsWith("/merge_requests")) return false;
        pages++;
        const page = Number(url.searchParams.get("page"));
        if (mode !== "missing cursor") response.setHeader("X-Next-Page", mode === "bad cursor" ? "4" : String(page + 1));
        json(response, mode === "notes" ? [note(page, "unrelated")] :
          mode === "missing cursor" ? Array.from({ length: 100 }, (_, i) => ({ ...rawMR, iid: (page - 1) * 100 + i + 1 })) : [rawMR]);
        return true;
      });
      const call = mode === "notes" ? client.findNote(project, mr, marker) : client.openMergeRequests(project);
      await assert.rejects(call, failure(mode === "notes" ? "note_search_limit_exceeded" :
        mode === "bad cursor" ? "malformed_gitlab_pagination" : "merge_request_list_page_limit_exceeded"));
      assert.equal(pages, mode === "bad cursor" ? 1 : 10);
    });
  }
});

test("note lookup requires the authenticated author and exact marker line across pages", async (t) => {
  let present = true;
  const pages: number[] = [];
  const { client } = await fixture(t, (_request, response, url) => {
    if (!url.pathname.endsWith("/notes")) return false;
    assert.equal(url.searchParams.get("order_by"), "created_at");
    assert.equal(url.searchParams.get("sort"), "desc");
    assert.equal(url.searchParams.get("per_page"), "100");
    const page = Number(url.searchParams.get("page"));
    pages.push(page);
    if (page === 1) {
      response.setHeader("X-Next-Page", "2");
      json(response, [note(100, marker, 66), note(99, `prefix ${marker}`), note(98, `${marker} suffix`),
        note(97, "<!-- wormtamer:review=legacy -->")]);
    } else {
      json(response, present ? [note(96, `Review body\r\n\r\n${marker}\r\n`)] : []);
    }
    return true;
  });
  assert.equal(await client.findNote(project, mr, marker), 96);
  present = false;
  assert.equal(await client.findNote(project, mr, marker), null);
  assert.deepEqual(pages, [1, 2, 1, 2]);
});

test("a lost POST is not repeated and its note can be recovered", async (t) => {
  const body = `Review body\n\n${marker}`;
  let posts = 0;
  const { client } = await fixture(t, async (request, response, url) => {
    if (!url.pathname.endsWith("/notes")) return false;
    if (request.method === "POST") {
      posts++;
      assert.equal(request.headers["content-type"], "application/json");
      assert.deepEqual(await payload(request), { body });
      response.destroy();
    } else {
      json(response, [note(123, body)]);
    }
    return true;
  });
  await assert.rejects(client.publishNote(project, mr, body), failure("gitlab_network_failure", true));
  assert.equal(posts, 1);
  assert.equal(await client.findNote(project, mr, marker), 123);
  assert.equal(posts, 1);
});

test("publication verifies returned authors and never repeats failed POSTs", async (t) => {
  let mode = "success";
  let posts = 0;
  const { client } = await fixture(t, async (request, response, url) => {
    if (mode === "changed head" && url.pathname === mrPath) {
      json(response, { ...rawMR, sha: generated, diff_refs: { head_sha: generated } });
      return true;
    }
    if (!url.pathname.endsWith("/notes")) return false;
    assert.equal(request.method, "POST");
    assert.deepEqual(await payload(request), { body: marker });
    posts++;
    if (mode === "failure") {
      response.statusCode = 503;
      response.end(`sensitive body ${token}`);
    } else {
      json(response, note(123, marker, mode === "wrong author" ? 66 : 77));
    }
    return true;
  });
  assert.equal(await client.publishNote(project, mr, marker), 123);
  mode = "wrong author";
  await assert.rejects(client.publishNote(project, mr, marker), failure("malformed_gitlab_response"));
  mode = "failure";
  await assert.rejects(client.publishNote(project, mr, marker), failure("gitlab_server_failure", true));
  assert.equal(posts, 3);
  await assert.rejects(client.publishNote(project, mr, "x".repeat(64 * 1024 + 1)), failure("note_body_limit_exceeded"));
  mode = "changed head";
  await assert.rejects(client.publishNote(project, mr, marker), failure("merge_request_head_changed"));
  assert.equal(posts, 3);
});

test("redirected POSTs never reach the target", async (t) => {
  let targetCalls = 0;
  const target = await fixture(t, (_request, response) => {
    targetCalls++;
    json(response, {});
    return true;
  });
  const { client } = await fixture(t, (_request, response, url) => {
    if (!url.pathname.endsWith("/notes")) return false;
    response.writeHead(307, { Location: target.baseURL });
    response.end(`sensitive redirect ${token}`);
    return true;
  });
  await assert.rejects(client.publishNote(project, mr, marker), failure("gitlab_redirect_rejected"));
  assert.equal(targetCalls, 0);
});

test("HTTP errors are sanitized and carry retry decisions", async (t) => {
  for (const row of [
    { status: 401, category: "gitlab_invalid_credentials" },
    { status: 404, category: "gitlab_authorization_failed" },
    { status: 422, category: "gitlab_request_rejected" },
    { status: 408, category: "gitlab_request_timeout", retryable: true, after: "360", ms: 360_000 },
    { status: 429, category: "gitlab_rate_limited", retryable: true, after: "invalid" },
    { status: 503, category: "gitlab_server_failure", retryable: true },
    { status: 429, category: "retry_after_exceeds_limit", after: "90000" },
  ]) {
    await t.test(`${row.status} ${row.after ?? ""}`, async (t) => {
      const { client } = await fixture(t, (_request, response) => {
        response.statusCode = row.status;
        if (row.after) response.setHeader("Retry-After", row.after);
        response.end(`sensitive body ${token}`);
        return true;
      });
      await assert.rejects(client.project(project.path), failure(row.category, row.retryable, row.ms));
    });
  }
});

test("rate limiting gates subsequent operations and remains cancellable", async (t) => {
  let requests = 0;
  const { client } = await fixture(t, (_request, response) => {
    requests++;
    response.statusCode = 429;
    response.end();
    return true;
  });
  await assert.rejects(client.project(project.path), failure("gitlab_rate_limited", true));
  await assert.rejects(client.mergeRequest(project, 7, AbortSignal.timeout(20)), failure("gitlab_request_aborted", true));
  assert.equal(requests, 1);
});

test("response limits, malformed metadata, and cancellation never expose response details", async (t) => {
  for (const mode of ["oversized", "json", "shape", "author", "slow body"] as const) {
    await t.test(mode, async (t) => {
      const { client } = await fixture(t, (_request, response, url) => {
        if (mode === "author" && !url.pathname.endsWith("/notes")) return false;
        if (mode === "oversized") response.end("x".repeat(256 * 1024 + 1));
        if (mode === "json") response.end(`not JSON ${token}`);
        if (mode === "shape") json(response, { ...rawProject, id: "42" });
        if (mode === "author") json(response, [{ id: 99, body: marker }]);
        if (mode === "slow body") response.write("{");
        return true;
      });
      const call = mode === "author" ? client.findNote(project, mr, marker) :
        client.project(project.path, mode === "slow body" ? AbortSignal.timeout(30) : undefined);
      await assert.rejects(call, failure(mode === "oversized" ? "gitlab_response_limit_exceeded" :
        mode === "slow body" ? "gitlab_request_aborted" : "malformed_gitlab_response", mode === "slow body"));
    });
  }
});

test("CI follows the selected current-head pipeline and validates generated-commit association", async (t) => {
  const pipeline = (sha = head, status = "success") => ({ id: 91, project_id: 42, sha, status });
  const confirmed = {
    id: "gid://gitlab/MergeRequest/8", state: "opened", diffHeadSha: head,
    headPipeline: { id: "gid://gitlab/Ci::Pipeline/91", sha: generated },
  };
  const rows: {
    name: string; pipeline?: unknown; graphqlMR?: object; graphqlProject?: string;
    graphqlErrors?: unknown[]; lookupFailure?: boolean; currentHead?: string;
    ready?: boolean; category?: string; retryable?: boolean;
  }[] = [
    { name: "explicit absence", pipeline: null, ready: true },
    { name: "same-head success", pipeline: pipeline(), ready: true },
    { name: "failed CI waits", pipeline: pipeline(head, "failed"), ready: false },
    { name: "skipped waits", pipeline: pipeline(head, "skipped"), ready: false },
    { name: "waiting for callback", pipeline: pipeline(head, "waiting_for_callback"), ready: false },
    { name: "merged results", pipeline: pipeline(generated), graphqlMR: confirmed, ready: true },
    { name: "stale success", pipeline: pipeline(generated), graphqlMR: { ...confirmed, headPipeline: null }, category: "merge_request_pipeline_identity_unresolved", retryable: true },
    { name: "replaced pipeline", pipeline: pipeline(generated), graphqlMR: { ...confirmed, headPipeline: { id: "gid://gitlab/Ci::Pipeline/92", sha: generated } }, category: "merge_request_pipeline_identity_unresolved", retryable: true },
    { name: "wrong project", pipeline: pipeline(generated), graphqlProject: "gid://gitlab/Project/99", category: "malformed_gitlab_response" },
    { name: "wrong MR", pipeline: pipeline(generated), graphqlMR: { ...confirmed, id: "gid://gitlab/MergeRequest/9" }, category: "malformed_gitlab_response" },
    { name: "changed diff head", pipeline: pipeline(generated), graphqlMR: { ...confirmed, diffHeadSha: generated }, category: "merge_request_head_changed" },
    { name: "closed during confirmation", pipeline: pipeline(generated), graphqlMR: { ...confirmed, state: "closed" }, category: "merge_request_not_open" },
    { name: "GraphQL partial error", pipeline: pipeline(generated), graphqlErrors: [{ message: token }], category: "gitlab_graphql_error" },
    { name: "unexposed field", category: "malformed_gitlab_response" },
    { name: "invalid SHA", pipeline: pipeline("malformed"), category: "malformed_gitlab_response" },
    { name: "unknown status", pipeline: pipeline(head, "future"), category: "unknown_merge_request_pipeline_status" },
    { name: "API failure is not absence", lookupFailure: true, category: "gitlab_server_failure", retryable: true },
    { name: "obsolete head before CI", pipeline: null, currentHead: generated, category: "merge_request_head_changed" },
  ];
  for (const row of rows) {
    await t.test(row.name, async (t) => {
      let graphqlCalls = 0;
      const { client } = await fixture(t, async (request, response, url) => {
        if (url.pathname === mrPath) {
          if (row.lookupFailure) {
            response.statusCode = 503;
            response.end(token);
          } else {
            const currentHead = row.currentHead ?? head;
            json(response, { ...rawMR, sha: currentHead, diff_refs: { head_sha: currentHead }, head_pipeline: row.pipeline });
          }
          return true;
        }
        if (url.pathname === "/gitlab/api/graphql") {
          graphqlCalls++;
          assert.equal(request.method, "POST");
          const body = await payload(request) as { query: string; variables: object };
          assert.deepEqual(body.variables, { project: project.path, iid: "7" });
          assert.match(body.query, /diffHeadSha headPipeline/);
          json(response, { errors: row.graphqlErrors ?? [], data: { project: {
            id: row.graphqlProject ?? "gid://gitlab/Project/42", mergeRequest: row.graphqlMR ?? confirmed,
          } } });
          return true;
        }
        return false;
      });
      if (row.category) await assert.rejects(client.ciReady(project, mr), failure(row.category, row.retryable));
      else assert.equal(await client.ciReady(project, mr), row.ready);
      assert.equal(graphqlCalls, (row.pipeline as { sha?: string } | undefined)?.sha === generated ? 1 : 0);
    });
  }
});

test("CI refreshes a replacement pipeline on the same MR head", async (t) => {
  let ready = false;
  const { client } = await fixture(t, (_request, response, url) => {
    if (url.pathname !== mrPath) return false;
    json(response, { ...rawMR, head_pipeline: { id: ready ? 92 : 91, project_id: 42, sha: head, status: ready ? "success" : "failed" } });
    return true;
  });
  assert.equal(await client.ciReady(project, mr), false);
  ready = true;
  assert.equal(await client.ciReady(project, mr), true);
});

test("patch identity uses the current-head version and distinguishes pending, unavailable, and errors", async (t) => {
  const patch = "C".repeat(64);
  const version = { id: 2, merge_request_id: 8, head_commit_sha: head, state: "collected", patch_id_sha: patch };
  for (const row of [
    { name: "current version", versions: [{ ...version, id: 1, head_commit_sha: generated }, version], want: patch.toLowerCase() },
    { name: "terminal unavailable", versions: [{ ...version, state: "empty", patch_id_sha: null }], want: null },
    { name: "pending", versions: [{ ...version, patch_id_sha: null }], category: "merge_request_patch_id_pending", retryable: true },
    { name: "current version absent", versions: [{ ...version, head_commit_sha: generated }], category: "merge_request_patch_id_pending", retryable: true },
    { name: "unsearched versions", versions: [], more: true, category: "merge_request_diff_version_limit_exceeded" },
    { name: "missing patch field", versions: [{ ...version, patch_id_sha: undefined }], category: "malformed_gitlab_response" },
    { name: "wrong MR", versions: [{ ...version, merge_request_id: 9 }], category: "malformed_gitlab_response" },
    { name: "unknown state", versions: [{ ...version, state: "collecting" }], category: "unknown_merge_request_diff_state" },
    { name: "failed lookup", versions: [], failed: true, category: "gitlab_server_failure", retryable: true },
  ]) {
    await t.test(row.name, async (t) => {
      const { client } = await fixture(t, (_request, response, url) => {
        if (!url.pathname.endsWith("/versions")) return false;
        assert.equal(url.searchParams.get("page"), "1");
        assert.equal(url.searchParams.get("per_page"), "100");
        if (row.more) response.setHeader("X-Next-Page", "2");
        if (row.failed) response.statusCode = 503;
        json(response, row.versions);
        return true;
      });
      if (row.category) await assert.rejects(client.patchId(project, mr), failure(row.category, row.retryable));
      else assert.equal(await client.patchId(project, mr), row.want);
    });
  }
});
