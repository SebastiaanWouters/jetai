import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installProvider } from "./provider.js";
import { installSubagents } from "./subagent.js";

export default function jetBrainsAiExtension(pi: ExtensionAPI) {
  installProvider(pi);
  installSubagents(pi);
}

export { BACKENDS, inferBackend, splitModelId, type Backend } from "./backends.js";
export { clearCatalogCache, discoverModels, parseCatalog } from "./catalog.js";
export { loadConfig, type JetBrainsAiConfig } from "./config.js";
export { fallbackModels, toPiModel, type DirectModel } from "./models.js";
export { API_ID, streamIngrazzio } from "./transport.js";
