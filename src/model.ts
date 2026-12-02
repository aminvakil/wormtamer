import { createModels } from "@earendil-works/pi-ai/models";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import type { Config } from "./config.js";
import { rejectSecrets } from "./safety.js";

export function createModelAccess(config: Config) {
  const google = googleProvider();
  const stock = google.getModels().find((model) => model.id === config.gemini.model);
  if (!stock) throw new Error("Model is not in Pi's Google catalog");
  if (stock.thinkingLevelMap?.[config.gemini.thinking_level] === null) throw new Error("Thinking level is unsupported by the configured model");
  // Keep Pi's API path/version; configuration changes only the endpoint root.
  const model = {
    ...stock,
    baseUrl: config.gemini.base_url ? config.gemini.base_url + new URL(stock.baseUrl).pathname : stock.baseUrl,
  };
  const secrets = [config.gitlab.personal_access_token, config.gemini.api_key];
  rejectSecrets(config.review_instructions ?? "", secrets);
  const models = createModels({
    authContext: {
      env: async (name) => name === "GEMINI_API_KEY" ? config.gemini.api_key : undefined,
      fileExists: async () => false,
    },
  });
  // Only transport and deployment credentials are application-owned. Pi owns the Google protocol.
  const requestFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: "error" });
  const configured: typeof google = {
    ...google, baseUrl: model.baseUrl,
    getModels: () => [model], getAllModels: () => [model],
    stream: (selected, context, options) => {
      rejectSecrets(JSON.stringify(context), secrets);
      return google.stream(selected, context, { ...options, fetch: requestFetch } as typeof options);
    },
    streamSimple: (selected, context, options) => {
      rejectSecrets(JSON.stringify(context), secrets);
      return google.streamSimple(selected, context, { ...options, fetch: requestFetch });
    },
  };
  models.setProvider(configured);
  return models;
}
