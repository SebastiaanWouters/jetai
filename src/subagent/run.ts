export type RunId = string & { readonly __brand: "RunId" };
export type Slug = string & { readonly __brand: "Slug" };

export interface ModelRef {
  readonly provider: string;
  readonly id: string;
}

export type Run =
  | StartingRun
  | RunningRun
  | SucceededRun
  | FailedRun
  | AbortedRun;

export interface RunBase {
  readonly id: RunId;
  readonly name: Slug;
  readonly title: string;
  readonly model: ModelRef;
  readonly task: string;
  readonly role: string | undefined;
  readonly createdAt: number;
}

export interface StartingRun extends RunBase {
  readonly status: "starting";
}

export interface RunningRun extends RunBase {
  readonly status: "running";
  readonly pid: number;
  readonly startedAt: number;
}

export interface SucceededRun extends RunBase {
  readonly status: "succeeded";
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly summary: string;
}

export interface FailedRun extends RunBase {
  readonly status: "failed";
  readonly startedAt: number | undefined;
  readonly finishedAt: number;
  readonly error: string;
}

export interface AbortedRun extends RunBase {
  readonly status: "aborted";
  readonly startedAt: number | undefined;
  readonly finishedAt: number;
}

export type LiveRun = StartingRun | RunningRun;
export type TerminalRun = SucceededRun | FailedRun | AbortedRun;

export type RunView =
  | {
      readonly status: "starting" | "running";
      readonly id: RunId;
      readonly name: Slug;
      readonly title: string;
    }
  | {
      readonly status: "succeeded";
      readonly id: RunId;
      readonly name: Slug;
      readonly title: string;
      readonly summary: string;
    }
  | {
      readonly status: "failed";
      readonly id: RunId;
      readonly name: Slug;
      readonly title: string;
      readonly error: string;
    }
  | {
      readonly status: "aborted";
      readonly id: RunId;
      readonly name: Slug;
      readonly title: string;
    };

export interface SpawnInput {
  readonly description: string;
  readonly prompt: string;
  readonly role: string | undefined;
  readonly model: ModelRef;
  readonly cwd: string;
}

export type WaitRequest =
  | { readonly scope: "one"; readonly id: RunId; readonly timeoutMs: number }
  | { readonly scope: "all"; readonly timeoutMs: number };

export interface WaitView {
  readonly timedOut: boolean;
  readonly runs: readonly RunView[];
}

export const DEFAULT_WAIT_TIMEOUT_MS = 600_000;

const RUN_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ADJECTIVES = [
  "brisk",
  "calm",
  "clever",
  "crisp",
  "eager",
  "gentle",
  "keen",
  "lucid",
  "nimble",
  "quiet",
  "rapid",
  "steady",
  "swift",
  "vivid",
  "witty",
] as const;

const NOUNS = [
  "anchor",
  "beacon",
  "cedar",
  "ember",
  "falcon",
  "harbor",
  "lantern",
  "maple",
  "orbit",
  "pebble",
  "river",
  "sparrow",
  "summit",
  "timber",
  "willow",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseModel(raw: unknown): ModelRef {
  if (!isRecord(raw) || !isString(raw.provider) || !isString(raw.id)) {
    throw new Error("invalid model");
  }
  if (!raw.provider || !raw.id) {
    throw new Error("invalid model");
  }
  return { provider: raw.provider, id: raw.id };
}

function parseBase(raw: Record<string, unknown>): RunBase {
  if (!isString(raw.id) || !RUN_ID_RE.test(raw.id)) {
    throw new Error("invalid run id");
  }
  if (!isString(raw.name) || !/^[a-z]+-[a-z]+$/.test(raw.name)) {
    throw new Error("invalid slug");
  }
  if (!isString(raw.title) || !isString(raw.task)) {
    throw new Error("invalid run fields");
  }
  if (raw.role !== undefined && !isString(raw.role)) {
    throw new Error("invalid role");
  }
  if (!isFiniteNumber(raw.createdAt)) {
    throw new Error("invalid createdAt");
  }
  return {
    id: raw.id as RunId,
    name: raw.name as Slug,
    title: raw.title,
    model: parseModel(raw.model),
    task: raw.task,
    role: raw.role === undefined ? undefined : raw.role,
    createdAt: raw.createdAt,
  };
}

export function parseRunId(raw: string): RunId {
  if (!RUN_ID_RE.test(raw)) {
    throw new Error(`invalid run id: ${raw}`);
  }
  return raw as RunId;
}

export function parseRun(raw: unknown): Run {
  if (!isRecord(raw) || !isString(raw.status)) {
    throw new Error("invalid run");
  }
  const base = parseBase(raw);
  switch (raw.status) {
    case "starting":
      return { ...base, status: "starting" };
    case "running": {
      if (!isFiniteNumber(raw.pid) || !Number.isInteger(raw.pid) || raw.pid <= 0) {
        throw new Error("invalid pid");
      }
      if (!isFiniteNumber(raw.startedAt)) {
        throw new Error("invalid startedAt");
      }
      return {
        ...base,
        status: "running",
        pid: raw.pid,
        startedAt: raw.startedAt,
      };
    }
    case "succeeded": {
      if (!isFiniteNumber(raw.startedAt) || !isFiniteNumber(raw.finishedAt)) {
        throw new Error("invalid timestamps");
      }
      if (!isString(raw.summary)) {
        throw new Error("invalid summary");
      }
      return {
        ...base,
        status: "succeeded",
        startedAt: raw.startedAt,
        finishedAt: raw.finishedAt,
        summary: raw.summary,
      };
    }
    case "failed": {
      if (raw.startedAt !== undefined && !isFiniteNumber(raw.startedAt)) {
        throw new Error("invalid startedAt");
      }
      if (!isFiniteNumber(raw.finishedAt) || !isString(raw.error)) {
        throw new Error("invalid failed run");
      }
      return {
        ...base,
        status: "failed",
        startedAt: raw.startedAt === undefined ? undefined : raw.startedAt,
        finishedAt: raw.finishedAt,
        error: raw.error,
      };
    }
    case "aborted": {
      if (raw.startedAt !== undefined && !isFiniteNumber(raw.startedAt)) {
        throw new Error("invalid startedAt");
      }
      if (!isFiniteNumber(raw.finishedAt)) {
        throw new Error("invalid finishedAt");
      }
      return {
        ...base,
        status: "aborted",
        startedAt: raw.startedAt === undefined ? undefined : raw.startedAt,
        finishedAt: raw.finishedAt,
      };
    }
    default:
      throw new Error(`unknown run status: ${raw.status}`);
  }
}

export function serializeRun(run: Run): string {
  return `${JSON.stringify(run, null, 2)}\n`;
}

export function toView(run: Run): RunView {
  switch (run.status) {
    case "starting":
    case "running":
      return {
        status: run.status,
        id: run.id,
        name: run.name,
        title: run.title,
      };
    case "succeeded":
      return {
        status: "succeeded",
        id: run.id,
        name: run.name,
        title: run.title,
        summary: run.summary,
      };
    case "failed":
      return {
        status: "failed",
        id: run.id,
        name: run.name,
        title: run.title,
        error: run.error,
      };
    case "aborted":
      return {
        status: "aborted",
        id: run.id,
        name: run.name,
        title: run.title,
      };
    default: {
      const _exhaustive: never = run;
      return _exhaustive;
    }
  }
}

export function createStarting(input: SpawnInput): StartingRun {
  return {
    id: crypto.randomUUID() as RunId,
    name: createSlug(),
    title: input.description,
    model: input.model,
    task: input.prompt,
    role: input.role,
    createdAt: Date.now(),
    status: "starting",
  };
}

export function attachPid(run: StartingRun, pid: number, startedAt: number): RunningRun {
  return {
    ...run,
    status: "running",
    pid,
    startedAt,
  };
}

export function succeed(run: LiveRun, summary: string, finishedAt: number): SucceededRun {
  return {
    id: run.id,
    name: run.name,
    title: run.title,
    model: run.model,
    task: run.task,
    role: run.role,
    createdAt: run.createdAt,
    status: "succeeded",
    startedAt: run.status === "running" ? run.startedAt : finishedAt,
    finishedAt,
    summary,
  };
}

export function fail(run: LiveRun, error: string, finishedAt: number): FailedRun {
  return {
    id: run.id,
    name: run.name,
    title: run.title,
    model: run.model,
    task: run.task,
    role: run.role,
    createdAt: run.createdAt,
    status: "failed",
    startedAt: run.status === "running" ? run.startedAt : undefined,
    finishedAt,
    error,
  };
}

export function abort(run: LiveRun, finishedAt: number): AbortedRun {
  return {
    id: run.id,
    name: run.name,
    title: run.title,
    model: run.model,
    task: run.task,
    role: run.role,
    createdAt: run.createdAt,
    status: "aborted",
    startedAt: run.status === "running" ? run.startedAt : undefined,
    finishedAt,
  };
}

export function isLive(run: Run): run is LiveRun {
  return run.status === "starting" || run.status === "running";
}

export function isTerminal(run: Run): run is TerminalRun {
  return run.status === "succeeded" || run.status === "failed" || run.status === "aborted";
}

export function createSlug(): Slug {
  const adjective = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]!;
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)]!;
  return `${adjective}-${noun}` as Slug;
}

export function formatCliModel(model: ModelRef): string {
  return `${model.provider}/${model.id}`;
}

export function parseModelRef(model: { provider: string; id: string } | undefined): ModelRef {
  if (!model || !model.provider || !model.id) {
    throw new Error("model is required");
  }
  return { provider: model.provider, id: model.id };
}
