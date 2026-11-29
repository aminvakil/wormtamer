import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { parseConfig, graceMilliseconds } from "../src/config.js";
import { createModelAccess } from "../src/model.js";
import { reviewPrompt } from "../src/prompts.js";
import { validateReview } from "../src/safety.js";

const values = {
  database_path: "state/reviews.sqlite", review_workspace_path: "work",
  gitlab: { base_url: "https://gitlab.example", personal_access_token: "test-private-gitlab-token" },
  gemini: { model: "gemini-3.8-flash", api_key: "test-private-model-token", thinking_level: "medium" },
  authorized_repositories: ["team/app", "team/related"],
};
test("configuration has only polling settings, resolves paths and rejects unsafe or obsolete settings", () => {
  const c = parseConfig(values, "/etc/wormtamer/config.json");
  assert.equal(c.database_path, "/etc/wormtamer/state/reviews.sqlite");
  assert.equal(c.review_workspace_path, "/etc/wormtamer/work");
  assert.equal(c.wait_on_ci, false);
  assert.equal(graceMilliseconds(c.grace_period), 60_000);
  assert.equal(graceMilliseconds("0s"), 0);
  assert.throws(() => parseConfig({ ...values, listen_address: ":8080" }, "/etc/config.json"), /Unknown field/);
  assert.throws(() => parseConfig({ ...values, wait_on_ci: null }, "/etc/config.json"), /wait_on_ci/);
  assert.throws(() => parseConfig({ ...values, gitlab: { ...values.gitlab, base_url: "https://user:password@gitlab.example" } }, "/etc/config.json"), /base_url/);
  assert.throws(() => parseConfig({ ...values, review_workspace_path: "state/work" }, "/etc/config.json"), /separate/);
  assert.throws(() => parseConfig({ ...values, authorized_repositories: ["team/app", "team/app"] }, "/etc/config.json"), /authorized/);
});

test("vendored pi-review literal values remain exactly pinned, with no custom rubric or JSON schema", async () => {
  const rubric = await readFile(new URL("../../vendor/pi-review/rubric.txt", import.meta.url), "utf8");
  const target = await readFile(new URL("../../vendor/pi-review/base-branch.txt", import.meta.url), "utf8");
  assert.equal(createHash("sha256").update(rubric).digest("hex"), "40cf8f633a97c2ab15f4a1e72028d7d085790c7d9dbc3075b1ab5b95603dd946");
  assert.equal(createHash("sha256").update(target).digest("hex"), "1f8957d8061099d28f1918030ed0e60a126b5a36c91537e8e792e90445a2e2a8");
  assert.equal(reviewPrompt("main", "abc", "Team policy"), `${rubric}\n\n---\n\nPlease perform a code review with the following focus:\n\n${target.replaceAll("{baseBranch}", "main").replaceAll("{mergeBaseSha}", "abc")}\n\nThis project has additional instructions for code reviews:\n\nTeam policy`);
  const markdown = "## Findings\n\n[P1] A concrete issue in `src/app.ts:5`.\n\n## Human Reviewer Callouts (Non-Blocking)\n\n- (none)";
  assert.equal(validateReview(markdown, []), markdown);
  assert.throws(() => validateReview("private credential", ["credential"]), /sensitive_content/);
});

test("stock Google provider uses the configured v1 endpoint, model, medium thinking and native streaming", async (t) => {
  let received: { path: string; key: string | string[] | undefined; body: Record<string, any> } | undefined;
  let redirect = false;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    received = { path: req.url!, key: req.headers["x-goog-api-key"], body: JSON.parse(Buffer.concat(chunks).toString()) };
    if (redirect) { res.writeHead(302, { location: "/unexpected" }).end(); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "The code looks good." }] }, finishReason: "STOP" }] })}\n\n`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); return new Promise<void>((done) => server.close(() => done())); });
  const port = (server.address() as { port: number }).port;
  const c = parseConfig({ ...values, gemini: { ...values.gemini, base_url: `http://127.0.0.1:${port}` } }, "/etc/config.json");
  const models = createModelAccess(c);
  const model = models.getModel("google", c.gemini.model)!;
  const request = { messages: [{ role: "user" as const, content: "Review this change", timestamp: Date.now() }] };
  const answer = await models.completeSimple(model, request, { reasoning: "medium", maxRetries: 0 });
  assert.equal(answer.stopReason, "stop", JSON.stringify(answer));
  assert.equal(received!.path, "/v1/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
  assert.equal(received!.key, c.gemini.api_key);
  assert.equal(received!.body.generationConfig.thinkingConfig.thinkingLevel, "MEDIUM");
  redirect = true;
  const rejected = await models.completeSimple(model, request, { reasoning: "medium", maxRetries: 0 });
  assert.equal(rejected.stopReason, "error");
  assert.ok(!JSON.stringify(rejected).includes(c.gemini.api_key));
});
