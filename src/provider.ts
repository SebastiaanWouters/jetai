import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { config } from "./config.js";
import { discoverModels } from "./catalog.js";
import { keepPermanentToken, loginJetBrains } from "./jetbrains-auth.js";
import { fallbackModels, toPiModel } from "./models.js";
import { API_ID, streamIngrazzio } from "./transport.js";

const PROVIDER_ID = "jetbrains-ai";

export function installProvider(pi: ExtensionAPI): void {
  pi.registerProvider(PROVIDER_ID, {
    name: "JetBrains AI / Junie (direct)",
    baseUrl: config.baseUrl,
    apiKey: "$JUNIE_API_KEY",
    api: API_ID,
    models: fallbackModels().map(toPiModel),
    oauth: {
      name: "JetBrains Account (Junie)",
      isSubscription: true,
      login: loginJetBrains,
      refreshToken: keepPermanentToken,
      getApiKey: (credentials) => credentials.access,
    },
    async refreshModels(context) {
      return (await discoverModels(context)).map(toPiModel);
    },
    streamSimple: streamIngrazzio,
  });
}
