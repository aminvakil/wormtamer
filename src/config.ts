import { readFile } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export type Config = {
  database_path: string;
  review_workspace_path: string;
  log_level: "debug" | "info" | "warn" | "error";
  grace_period: string;
  wait_on_ci: boolean;
  gitlab: { base_url: string; personal_access_token: string };
  gemini: { api_key: string; base_url?: string; model: string; thinking_level: ModelThinkingLevel };
  authorized_repositories: string[];
};

function object(value: unknown, keys: string[], name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) throw new Error(`Unknown field in ${name}`);
  return record;
}
function required(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`Invalid ${name}`);
  return value;
}
function url(value: unknown, name: string): string {
  const text = required(value, name);
  let parsed: URL;
  try { parsed = new URL(text); } catch { throw new Error(`Invalid ${name}`); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`Invalid ${name}`);
  }
  return parsed.href.replace(/\/+$/, "");
}
export function graceMilliseconds(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value);
  if (!match) throw new Error("Invalid grace_period: use ms, s, m, or h");
  const ms = Number(match[1]) * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match[2]!]!);
  if (!Number.isSafeInteger(ms)) throw new Error("Invalid grace_period");
  return ms;
}
export function containsPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && rel !== ".." && !isAbsolute(rel));
}
export function parseConfig(value: unknown, path: string): Config {
  const c = object(value, ["database_path", "review_workspace_path", "log_level", "grace_period", "wait_on_ci", "gitlab", "gemini", "authorized_repositories"], "configuration");
  const gitlab = object(c.gitlab, ["base_url", "personal_access_token"], "gitlab");
  const gemini = object(c.gemini, ["api_key", "base_url", "model", "thinking_level"], "gemini");
  const repos = c.authorized_repositories;
  if (!Array.isArray(repos) || !repos.length || repos.some((p) => typeof p !== "string" || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(p) || p.split("/").some((s: string) => s === "." || s === "..")) || new Set(repos).size !== repos.length) {
    throw new Error("Invalid authorized_repositories");
  }
  const level = c.log_level === undefined ? "info" : c.log_level;
  if (!["debug", "info", "warn", "error"].includes(level as string)) throw new Error("Invalid log_level");
  const thinking = gemini.thinking_level === undefined ? "medium" : gemini.thinking_level;
  if (!["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(thinking as string)) throw new Error("Invalid gemini.thinking_level");
  if (c.wait_on_ci !== undefined && typeof c.wait_on_ci !== "boolean") throw new Error("Invalid wait_on_ci");
  const grace = c.grace_period === undefined ? "1m" : required(c.grace_period, "grace_period");
  graceMilliseconds(grace);
  const database = resolve(dirname(path), required(c.database_path, "database_path"));
  const workspace = resolve(dirname(path), required(c.review_workspace_path, "review_workspace_path"));
  if (containsPath(dirname(database), workspace) || containsPath(workspace, database) || containsPath(workspace, resolve(path))) {
    throw new Error("Keep review_workspace_path separate from configuration and state");
  }
  return {
    database_path: database, review_workspace_path: workspace, log_level: level as Config["log_level"],
    grace_period: grace, wait_on_ci: c.wait_on_ci === true,
    gitlab: { base_url: url(gitlab.base_url, "gitlab.base_url"), personal_access_token: required(gitlab.personal_access_token, "gitlab.personal_access_token") },
    gemini: {
      api_key: required(gemini.api_key, "gemini.api_key"), model: required(gemini.model, "gemini.model"),
      thinking_level: thinking as ModelThinkingLevel,
      ...(gemini.base_url === undefined || gemini.base_url === "" ? {} : { base_url: url(gemini.base_url, "gemini.base_url") }),
    },
    authorized_repositories: repos as string[],
  };
}
export async function loadConfig(path: string): Promise<Config> {
  let value: unknown;
  try { value = JSON.parse(await readFile(path, "utf8")); } catch { throw new Error("Cannot read configuration JSON"); }
  return parseConfig(value, resolve(path));
}
