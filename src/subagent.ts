import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  SubagentParamsSchema,
  SubagentStatusParamsSchema,
  SubagentWaitParamsSchema,
  createSubagentTools,
  subagentPromptGuidelines,
  subagentPromptSnippet,
  subagentStatusPromptSnippet,
  subagentWaitPromptSnippet,
} from "./subagent/tools.js";
import { Supervisor } from "./subagent/supervisor.js";

export function installSubagents(pi: ExtensionAPI): void {
  const supervisor = new Supervisor();
  const tools = createSubagentTools(supervisor);

  pi.on("session_start", async (_event, ctx) => {
    await supervisor.adopt({
      cwd: ctx.cwd,
      sessionDir: ctx.sessionManager.getSessionDir(),
    });
  });

  pi.on("session_before_switch", async () => {
    await supervisor.shutdown();
  });

  pi.on("session_shutdown", async () => {
    await supervisor.shutdown();
  });

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Start a background child agent on a task. Returns immediately with id, name, title, and status. Pass id to subagent_wait or subagent_status.",
    promptSnippet: subagentPromptSnippet,
    promptGuidelines: subagentPromptGuidelines,
    parameters: SubagentParamsSchema,
    executionMode: "parallel",
    execute: tools.executeSubagent,
  });

  pi.registerTool({
    name: "subagent_status",
    label: "Subagent status",
    description:
      "Snapshot one subagent by id, or every run in this session when id is omitted. Does not wait.",
    promptSnippet: subagentStatusPromptSnippet,
    parameters: SubagentStatusParamsSchema,
    executionMode: "parallel",
    execute: tools.executeStatus,
  });

  pi.registerTool({
    name: "subagent_wait",
    label: "Subagent wait",
    description:
      "Block until the given id finishes, or until every in-flight run finishes if id is omitted. timeout_ms defaults to 600000. Timeout leaves children running.",
    promptSnippet: subagentWaitPromptSnippet,
    parameters: SubagentWaitParamsSchema,
    executionMode: "sequential",
    execute: tools.executeWait,
  });
}
