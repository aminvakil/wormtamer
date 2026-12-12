import { readFile } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { isIP } from "node:net";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";

export type Config = {
  database_path: string;
  review_workspace_path: string;
  log_level: "debug" | "info" | "warn" | "error";
  wait_on_ci: boolean;
  review_instructions?: string;
  listen_address?: { host: string; port: number };
  gitlab: { base_url: string; personal_access_token: string };
  model: { provider: string; id: string; api_key: string; base_url?: string; request_id?: string; thinking_level: ModelThinkingLevel };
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
function listenAddress(value: unknown): Config["listen_address"] {
  if (value === undefined) return undefined;
  const text = required(value, "listen_address");
  const match = /^(?:\[([^\]]+)\]|([^\s:/?#@\[\]]+)):(\d+)$/.exec(text);
  const host = match?.[1] ?? match?.[2];
  const port = Number(match?.[3]);
  if (!host || (match?.[1] && isIP(host) !== 6) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid listen_address: expected host:port (bracket IPv6 addresses), port 1–65535");
  }
  return { host, port };
}
export function containsPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && rel !== ".." && !isAbsolute(rel));
}
export function parseConfig(value: unknown, path: string): Config {
  const c = object(value, ["database_path", "review_workspace_path", "log_level", "wait_on_ci", "review_instructions", "listen_address", "gitlab", "model", "authorized_repositories"], "configuration");
  const gitlab = object(c.gitlab, ["base_url", "personal_access_token"], "gitlab");
  const model = object(c.model, ["provider", "id", "api_key", "base_url", "request_id", "thinking_level"], "model");
  const repos = c.authorized_repositories;
  if (!Array.isArray(repos) || !repos.length || repos.some((p) => typeof p !== "string" || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(p) || p.split("/").some((s: string) => s === "." || s === "..")) || new Set(repos).size !== repos.length) {
    throw new Error("Invalid authorized_repositories");
  }
  const level = c.log_level === undefined ? "info" : c.log_level;
  if (!["debug", "info", "warn", "error"].includes(level as string)) throw new Error("Invalid log_level");
  const thinking = model.thinking_level === undefined ? "medium" : MODEL_THINKING_LEVELS.find((level) => level === model.thinking_level);
  if (!thinking) throw new Error("Invalid model.thinking_level");
  if (c.wait_on_ci !== undefined && typeof c.wait_on_ci !== "boolean") throw new Error("Invalid wait_on_ci");
  const database = resolve(dirname(path), required(c.database_path, "database_path"));
  const workspace = resolve(dirname(path), required(c.review_workspace_path, "review_workspace_path"));
  if (containsPath(dirname(database), workspace) || containsPath(workspace, database) || containsPath(workspace, resolve(path))) {
    throw new Error("Keep review_workspace_path separate from configuration and state");
  }
  return {
    database_path: database, review_workspace_path: workspace, log_level: level as Config["log_level"],
    wait_on_ci: c.wait_on_ci === true,
    review_instructions: c.review_instructions === undefined || c.review_instructions === "" ? undefined : required(c.review_instructions, "review_instructions"),
    listen_address: listenAddress(c.listen_address),
    gitlab: { base_url: url(gitlab.base_url, "gitlab.base_url"), personal_access_token: required(gitlab.personal_access_token, "gitlab.personal_access_token") },
    model: {
      provider: required(model.provider, "model.provider"), id: required(model.id, "model.id"),
      api_key: required(model.api_key, "model.api_key"), thinking_level: thinking,
      ...(model.base_url === undefined || model.base_url === "" ? {} : { base_url: url(model.base_url, "model.base_url") }),
      ...(model.request_id === undefined ? {} : { request_id: required(model.request_id, "model.request_id") }),
    },
    authorized_repositories: repos as string[],
  };
}
export async function loadConfig(path: string): Promise<Config> {
  let value: unknown;
  try { value = JSON.parse(await readFile(path, "utf8")); } catch { throw new Error("Cannot read configuration JSON"); }
  return parseConfig(value, resolve(path));
}
