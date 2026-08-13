import type { AgentToolResult, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  parseModelRef,
  parseRunId,
  type RunView,
  type WaitView,
} from "./run.js";
import type { Supervisor } from "./supervisor.js";

export const SubagentParamsSchema = Type.Object({
  description: Type.String({ description: "Short title for the run" }),
  prompt: Type.String({ description: "Task for the child agent" }),
  role: Type.Optional(
    Type.String({ description: "Optional extra system instructions for this child only" }),
  ),
});

export const SubagentStatusParamsSchema = Type.Object({
  id: Type.Optional(Type.String({ description: "Run id from subagent; omit to list all" })),
});

export const SubagentWaitParamsSchema = Type.Object({
  id: Type.Optional(Type.String({ description: "Run id from subagent; omit to wait for all" })),
  timeout_ms: Type.Optional(
    Type.Number({ description: "Milliseconds to wait; default 600000. Timeout leaves children running." }),
  ),
});

export type SubagentParams = Static<typeof SubagentParamsSchema>;
export type SubagentStatusParams = Static<typeof SubagentStatusParamsSchema>;
export type SubagentWaitParams = Static<typeof SubagentWaitParamsSchema>;

function textResult<T>(payload: T): AgentToolResult<T> {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

function viewToTool(view: RunView) {
  switch (view.status) {
    case "starting":
    case "running":
    case "aborted":
      return {
        id: view.id,
        name: view.name,
        title: view.title,
        status: view.status,
      };
    case "succeeded":
      return {
        id: view.id,
        name: view.name,
        title: view.title,
        status: view.status,
        summary: view.summary,
      };
    case "failed":
      return {
        id: view.id,
        name: view.name,
        title: view.title,
        status: view.status,
        error: view.error,
      };
    default: {
      const _exhaustive: never = view;
      return _exhaustive;
    }
  }
}

function waitToTool(wait: WaitView) {
  return {
    timed_out: wait.timedOut,
    runs: wait.runs.map(viewToTool),
  };
}

export const subagentPromptSnippet =
  "start a background subagent; returns {id, name, title, status} immediately";

export const subagentStatusPromptSnippet =
  "snapshot one subagent by id, or every run in this session";

export const subagentWaitPromptSnippet =
  "block until one or all subagents finish; timeout leaves children running";

export const subagentPromptGuidelines = [
  "Pass the id from subagent into subagent_wait and subagent_status. Do not wait on the name.",
  "Role is optional extra instructions for that child only. There is no model argument; the child uses this session's model.",
  "Do not start a subagent from a subagent.",
];

export function createSubagentTools(supervisor: Supervisor) {
  return {
    async executeSubagent(
      _toolCallId: string,
      params: SubagentParams,
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<ReturnType<typeof viewToTool>>> {
      const model = parseModelRef(ctx.model);
      const view = await supervisor.spawn(
        {
          description: params.description,
          prompt: params.prompt,
          role: params.role,
          model,
          cwd: ctx.cwd,
        },
        signal,
      );
      return textResult(viewToTool(view));
    },

    async executeStatus(
      _toolCallId: string,
      params: SubagentStatusParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      _ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ runs: ReturnType<typeof viewToTool>[] }>> {
      const id = params.id === undefined ? undefined : parseRunId(params.id);
      const runs = await supervisor.status(id);
      return textResult({ runs: runs.map(viewToTool) });
    },

    async executeWait(
      _toolCallId: string,
      params: SubagentWaitParams,
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      _ctx: ExtensionContext,
    ): Promise<AgentToolResult<ReturnType<typeof waitToTool>>> {
      const timeoutMs =
        params.timeout_ms === undefined ? DEFAULT_WAIT_TIMEOUT_MS : params.timeout_ms;
      if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
        throw new Error("timeout_ms must be a non-negative number");
      }
      const request =
        params.id === undefined
          ? ({ scope: "all", timeoutMs } as const)
          : ({ scope: "one", id: parseRunId(params.id), timeoutMs } as const);
      const wait = await supervisor.wait(request, signal);
      return textResult(waitToTool(wait));
    },
  };
}
