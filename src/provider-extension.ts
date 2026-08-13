import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installProvider } from "./provider.js";

export default function jetBrainsAiProviderExtension(pi: ExtensionAPI): void {
  installProvider(pi);
}
