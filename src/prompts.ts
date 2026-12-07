import { readFile } from "node:fs/promises";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Context } from "@earendil-works/chord/context";

// Copied as literal values, not rewritten; provenance and license live beside the files.
// Compiled files live under dist/src; vendor files remain at the application root.
const vendor = new URL("../../vendor/pi-review/", import.meta.url);
const rubric = await readFile(new URL("rubric.txt", vendor), "utf8");
const target = await readFile(new URL("base-branch.txt", vendor), "utf8");

export function reviewPrompt(baseBranch: string, mergeBaseSha: string, projectGuidelines?: string): string {
  const prompt = target.replace(/{baseBranch}/g, () => baseBranch).replace(/{mergeBaseSha}/g, () => mergeBaseSha);
  let fullPrompt = `${rubric}\n\n---\n\nPlease perform a code review with the following focus:\n\n${prompt}`;
  if (projectGuidelines) fullPrompt += `\n\nThis project has additional instructions for code reviews:\n\n${projectGuidelines}`;
  return fullPrompt;
}

export const toolWorkflowPrompt = `Batch small, independent read-only checks with tools.read/tools.bash in codemode using Promise.allSettled, rather than taking a separate model round trip for each check. For example, read related files or run independent symbol searches together. Keep dependent operations and mutations sequential; use direct read/bash for an isolated check.
Inspect each settled result and Bash exitCode; a fulfilled promise alone does not mean the command succeeded. Summarize bulky results in JavaScript while preserving relevant evidence, file paths, and line numbers. Surface failures and truncation; narrow or read omitted output before relying on incomplete evidence.`;

export const wrapUpPrompt = `Stop investigating and write an incomplete review using only evidence already gathered in this conversation. Do not call tools or request further investigation.
Include only supported findings, using the review guidelines' finding format and final Human Reviewer Callouts (Non-Blocking) section. State the limitations of the review's coverage. Do not invent findings or claim checks that were not completed.
For this incomplete review, replace the overall correctness verdict with "Incomplete — no approval verdict". If no qualifying findings were established, say so; do not say the code looks good or infer correctness from an absence of findings.`;

// The upstream loader recognizes REVIEW_GUIDELINES.md at the directory containing .pi.
// Read through the credential-free environment, never through service filesystem access.
export async function projectGuidelines(env: ExecutionEnv, context: Context): Promise<string | undefined> {
  const marker = await env.fileInfo(".pi", context);
  if (!marker.ok || marker.value.kind !== "directory") return undefined;
  const file = await env.fileInfo("REVIEW_GUIDELINES.md", context);
  if (!file.ok || file.value.kind !== "file") return undefined;
  const contents = await env.readTextFile("REVIEW_GUIDELINES.md", context);
  return contents.ok ? contents.value.trim() || undefined : undefined;
}
