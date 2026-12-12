import { DumateApi, BASE, modelEntry } from "./lib/dumate.mjs";
import { cachedModelCatalog } from "./lib/catalog.mjs";
import { createChatFetch } from "./lib/bridge.mjs";

const ID = "dumate-bridge";
const fallbackModels = {
  "qwen4-max": modelEntry({ id: "qwen4-max", display_name: "Qwen-4 Max" }),
  "claude-haiku-5-5": modelEntry({ id: "claude-haiku-5-5", display_name: "BC-5.5-H" }),
};

export const DuMateBridgePlugin = async ({ cacheDir } = {}) => ({
  async config(config) {
    config.provider ??= {};
    config.provider[ID] ??= {
      name: "DuMate-bridge",
      npm: "@ai-sdk/openai-compatible",
      api: BASE,
      models: fallbackModels,
    };
  },
  auth: {
    provider: ID,
    methods: [{ type: "api", label: "DuMate API Key", placeholder: "bce-v3/…" }],
    async loader(getAuth) {
      const auth = await getAuth();
      if (auth?.type !== "api" || !auth.key?.trim()) return {};
      return {
        baseURL: BASE,
        apiKey: auth.key,
        fetch: createChatFetch({ getKey: async () => {
          const current = await getAuth();
          return current?.type === "api" ? current.key : undefined;
        } }),
      };
    },
  },
  provider: {
    id: ID,
    async models(provider, { auth } = {}) {
      if (auth?.type !== "api" || !auth.key?.trim()) return provider.models;
      try {
        return await cachedModelCatalog(new DumateApi(auth.key), { cacheDir });
      } catch {
        return provider.models;
      }
    },
  },
});
