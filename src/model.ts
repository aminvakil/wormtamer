import { getSupportedThinkingLevels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Config } from "./config.js";
import { rejectSecrets } from "./safety.js";

export async function createModelAccess(config: Config) {
  const settings = config.model;
  const secrets = [config.gitlab.personal_access_token, settings.api_key];
  rejectSecrets(config.review_instructions ?? "", secrets);
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(settings.provider, async () => ({ type: "api_key", key: settings.api_key }));
  const models = builtinModels({
    credentials,
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  const provider = models.getProvider(settings.provider);
  const stock = models.getModel(settings.provider, settings.id);
  if (!provider || !stock) throw new Error("Model is not in Pi's built-in catalog for the configured provider");
  if (!getSupportedThinkingLevels(stock).includes(settings.thinking_level)) throw new Error("Thinking level is unsupported by the configured model");
  if (!await models.getAuth(stock)) throw new Error("Provider is not configured by the supplied API key");

  // Expose only the selected model. Keep its catalog ID in Pi Durable, even for a gateway alias.
  const model = { ...stock, baseUrl: settings.base_url ?? stock.baseUrl };
  const requestId = settings.request_id ?? stock.id;
  const requestFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: "error" });
  models.clearProviders();
  models.setProvider({
    ...provider, baseUrl: model.baseUrl,
    getModels: () => [model], getAllModels: () => [model],
    stream: (selected, context, options) => {
      rejectSecrets(JSON.stringify(context), secrets);
      return provider.stream({ ...selected, id: requestId }, context, { ...options, fetch: requestFetch } as typeof options);
    },
    streamSimple: (selected, context, options) => {
      rejectSecrets(JSON.stringify(context), secrets);
      return provider.streamSimple({ ...selected, id: requestId }, context, { ...options, fetch: requestFetch });
    },
  });
  return models;
}
