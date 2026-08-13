import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import {
  access,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  abort,
  attachPid,
  createStarting,
  fail,
  formatCliModel,
  isLive,
  isTerminal,
  parseRun,
  serializeRun,
  succeed,
  toView,
  type LiveRun,
  type Run,
  type RunId,
  type RunView,
  type SpawnInput,
  type WaitRequest,
  type WaitView,
} from "./run.js";

const require = createRequire(import.meta.url);

export type ChildInvocation = {
  readonly command: string;
  readonly args: readonly string[];
};

export type BuildChildInvocation = (input: {
  readonly task: string;
  readonly role: string | undefined;
  readonly modelCli: string;
  readonly piSessionDir: string;
  readonly providerExtensionPath: string;
  readonly eventsPath: string;
  readonly runDir: string;
}) => ChildInvocation;

export type SupervisorOptions = {
  readonly buildChildInvocation?: BuildChildInvocation;
  readonly providerExtensionPath?: string;
  readonly pollIntervalMs?: number;
  readonly killGraceMs?: number;
  readonly now?: () => number;
};

type TrackedChild = {
  readonly process: ChildProcess;
  readonly events: WriteStream;
};

function defaultProviderExtensionPath(): string {
  return fileURLToPath(new URL("../provider-extension.ts", import.meta.url));
}

export function resolvePiInvocation(args: readonly string[]): ChildInvocation {
  try {
    const cli = require.resolve("@earendil-works/pi-coding-agent/dist/cli.js");
    return { command: process.execPath, args: [cli, ...args] };
  } catch {
    return { command: "pi", args: [...args] };
  }
}

export function buildDefaultChildInvocation(input: {
  readonly task: string;
  readonly role: string | undefined;
  readonly modelCli: string;
  readonly piSessionDir: string;
  readonly providerExtensionPath: string;
}): ChildInvocation {
  const args = [
    "--mode",
    "json",
    "-p",
    input.task,
    "--model",
    input.modelCli,
    "--session-dir",
    input.piSessionDir,
    "-e",
    input.providerExtensionPath,
  ];
  if (input.role) {
    args.push("--append-system-prompt", input.role);
  }
  return resolvePiInvocation(args);
}

function isNoSuchProcess(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ESRCH";
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isNoSuchProcess(error)) return false;
    throw error;
  }
}

function signalPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!isNoSuchProcess(error)) throw error;
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (
      item &&
      typeof item === "object" &&
      "type" in item &&
      (item as { type: unknown }).type === "text" &&
      "text" in item &&
      typeof (item as { text: unknown }).text === "string"
    ) {
      parts.push((item as { text: string }).text);
    }
  }
  return parts.join("");
}

export async function summarizeEvents(eventsPath: string): Promise<string> {
  if (!(await pathExists(eventsPath))) return "";
  const text = await readFile(eventsPath, "utf8");
  let summary = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!event || typeof event !== "object") continue;
    const typed = event as { type?: string; message?: { role?: string; content?: unknown } };
    if (typed.type === "message_end" && typed.message?.role === "assistant") {
      const extracted = extractText(typed.message.content).trim();
      if (extracted) summary = extracted;
    }
  }
  return summary;
}

export class Supervisor {
  private sessionDir: string | undefined;
  private cwd: string | undefined;
  private readonly children = new Map<RunId, TrackedChild>();
  private readonly buildChildInvocation: BuildChildInvocation;
  private readonly providerExtensionPath: string;
  private readonly pollIntervalMs: number;
  private readonly killGraceMs: number;
  private readonly now: () => number;
  private shuttingDown = false;

  constructor(options: SupervisorOptions = {}) {
    this.buildChildInvocation =
      options.buildChildInvocation ??
      ((input) =>
        buildDefaultChildInvocation({
          task: input.task,
          role: input.role,
          modelCli: input.modelCli,
          piSessionDir: input.piSessionDir,
          providerExtensionPath: input.providerExtensionPath,
        }));
    this.providerExtensionPath = options.providerExtensionPath ?? defaultProviderExtensionPath();
    this.pollIntervalMs = options.pollIntervalMs ?? 50;
    this.killGraceMs = options.killGraceMs ?? 2_000;
    this.now = options.now ?? Date.now;
  }

  private subagentsRoot(): string {
    if (!this.sessionDir) throw new Error("supervisor has no session");
    return path.join(this.sessionDir, "subagents");
  }

  private runDir(id: RunId): string {
    return path.join(this.subagentsRoot(), id);
  }

  private runJsonPath(id: RunId): string {
    return path.join(this.runDir(id), "run.json");
  }

  private eventsPath(id: RunId): string {
    return path.join(this.runDir(id), "events.jsonl");
  }

  private async writeRun(run: Run): Promise<void> {
    const dir = this.runDir(run.id);
    await mkdir(dir, { recursive: true });
    const target = this.runJsonPath(run.id);
    const temp = `${target}.${process.pid}.${this.now()}.tmp`;
    await writeFile(temp, serializeRun(run), "utf8");
    await rename(temp, target);
  }

  private async readRun(id: RunId): Promise<Run | undefined> {
    const file = this.runJsonPath(id);
    if (!(await pathExists(file))) return undefined;
    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      return parseRun(raw);
    } catch {
      return undefined;
    }
  }

  private async listRunIds(): Promise<RunId[]> {
    const root = this.subagentsRoot();
    if (!(await pathExists(root))) return [];
    const entries = await readdir(root, { withFileTypes: true });
    const ids: RunId[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const run = await this.readRun(entry.name as RunId);
      if (run) ids.push(run.id);
    }
    return ids;
  }

  private async finalizeDead(run: LiveRun, errorHint?: string): Promise<Run> {
    const finishedAt = this.now();
    if (run.status === "starting") {
      const failed = fail(run, errorHint ?? "spawn did not start", finishedAt);
      await this.writeRun(failed);
      this.children.delete(run.id);
      return failed;
    }
    const summary = await summarizeEvents(this.eventsPath(run.id));
    if (summary) {
      const ok = succeed(run, summary, finishedAt);
      await this.writeRun(ok);
      this.children.delete(run.id);
      return ok;
    }
    const failed = fail(run, errorHint ?? "process exited without summary", finishedAt);
    await this.writeRun(failed);
    this.children.delete(run.id);
    return failed;
  }

  private async reapOne(run: Run): Promise<Run> {
    if (!isLive(run)) return run;
    if (run.status === "starting") {
      return this.finalizeDead(run);
    }
    if (!pidAlive(run.pid)) {
      return this.finalizeDead(run);
    }
    return run;
  }

  private async refresh(id: RunId): Promise<Run | undefined> {
    const run = await this.readRun(id);
    if (!run) return undefined;
    return this.reapOne(run);
  }

  async adopt(ctx: { cwd: string; sessionDir: string }): Promise<void> {
    if (this.sessionDir === ctx.sessionDir) {
      await this.reapAll();
      return;
    }
    if (this.sessionDir) {
      await this.shutdown();
    }
    this.sessionDir = ctx.sessionDir;
    this.cwd = ctx.cwd;
    this.shuttingDown = false;
    await mkdir(this.subagentsRoot(), { recursive: true });
    await this.reapAll();
  }

  private async reapAll(): Promise<void> {
    const ids = await this.listRunIds();
    for (const id of ids) {
      await this.refresh(id);
    }
  }

  async spawn(input: SpawnInput, signal: AbortSignal | undefined): Promise<RunView> {
    if (!this.sessionDir || !this.cwd) {
      throw new Error("supervisor has no session");
    }
    if (signal?.aborted) {
      throw signal.reason ?? new Error("aborted");
    }

    const starting = createStarting(input);
    const dir = this.runDir(starting.id);
    const piSessionDir = path.join(dir, "pi-session");
    const eventsPath = this.eventsPath(starting.id);
    await mkdir(piSessionDir, { recursive: true });
    await this.writeRun(starting);

    const handle = await open(eventsPath, "a");
    await handle.close();
    const events = createWriteStream(eventsPath, { flags: "a" });

    const invocation = this.buildChildInvocation({
      task: input.prompt,
      role: input.role,
      modelCli: formatCliModel(input.model),
      piSessionDir,
      providerExtensionPath: this.providerExtensionPath,
      eventsPath,
      runDir: dir,
    });

    let child: ChildProcess;
    try {
      child = spawn(invocation.command, [...invocation.args], {
        cwd: input.cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      events.end();
      const failed = fail(
        starting,
        error instanceof Error ? error.message : String(error),
        this.now(),
      );
      await this.writeRun(failed);
      return toView(failed);
    }

    if (child.pid === undefined) {
      events.end();
      const failed = fail(starting, "spawn produced no pid", this.now());
      await this.writeRun(failed);
      return toView(failed);
    }

    child.stdout?.pipe(events, { end: false });
    child.stderr?.on("data", () => {});

    const running = attachPid(starting, child.pid, this.now());
    await this.writeRun(running);
    this.children.set(running.id, { process: child, events });

    const onAbort = () => {
      void this.abortRun(running.id);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.once("exit", (code, killSignal) => {
      signal?.removeEventListener("abort", onAbort);
      void this.onChildExit(running.id, code, killSignal);
    });

    if (signal?.aborted) {
      await this.abortRun(running.id);
      const current = await this.readRun(running.id);
      return toView(current ?? abort(running, this.now()));
    }

    return toView(running);
  }

  private async onChildExit(
    id: RunId,
    code: number | null,
    killSignal: NodeJS.Signals | null,
  ): Promise<void> {
    const tracked = this.children.get(id);
    tracked?.events.end();
    this.children.delete(id);

    const current = await this.readRun(id);
    if (!current || !isLive(current)) return;

    const finishedAt = this.now();
    if (killSignal === "SIGTERM" || killSignal === "SIGKILL" || this.shuttingDown) {
      const aborted = abort(current, finishedAt);
      await this.writeRun(aborted);
      return;
    }

    if (code === 0) {
      const summary = (await summarizeEvents(this.eventsPath(id))) || "(no output)";
      await this.writeRun(succeed(current, summary, finishedAt));
      return;
    }

    await this.writeRun(
      fail(current, `exit ${code ?? "null"}`, finishedAt),
    );
  }

  private async abortRun(id: RunId): Promise<void> {
    const current = await this.readRun(id);
    if (!current || !isLive(current)) return;
    const tracked = this.children.get(id);
    if (tracked && !tracked.process.killed) {
      tracked.process.kill("SIGTERM");
    } else if (current.status === "running") {
      signalPid(current.pid, "SIGTERM");
    }
    const aborted = abort(current, this.now());
    await this.writeRun(aborted);
    tracked?.events.end();
    this.children.delete(id);
  }

  async status(id: RunId | undefined): Promise<RunView[]> {
    if (id) {
      const run = await this.refresh(id);
      return run ? [toView(run)] : [];
    }
    const ids = await this.listRunIds();
    const views: RunView[] = [];
    for (const runId of ids) {
      const run = await this.refresh(runId);
      if (run) views.push(toView(run));
    }
    return views;
  }

  async wait(request: WaitRequest, signal: AbortSignal | undefined): Promise<WaitView> {
    const deadline = this.now() + request.timeoutMs;
    for (;;) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("aborted");
      }

      if (request.scope === "one") {
        const run = await this.refresh(request.id);
        if (!run) {
          return { timedOut: false, runs: [] };
        }
        if (isTerminal(run)) {
          return { timedOut: false, runs: [toView(run)] };
        }
      } else {
        const ids = await this.listRunIds();
        const runs: Run[] = [];
        let anyLive = false;
        for (const id of ids) {
          const run = await this.refresh(id);
          if (!run) continue;
          runs.push(run);
          if (isLive(run)) anyLive = true;
        }
        if (!anyLive) {
          return { timedOut: false, runs: runs.map(toView) };
        }
      }

      if (this.now() >= deadline) {
        if (request.scope === "one") {
          const run = await this.refresh(request.id);
          return { timedOut: true, runs: run ? [toView(run)] : [] };
        }
        const ids = await this.listRunIds();
        const views: RunView[] = [];
        for (const id of ids) {
          const run = await this.refresh(id);
          if (run) views.push(toView(run));
        }
        return { timedOut: true, runs: views };
      }

      const remaining = Math.max(0, deadline - this.now());
      await sleep(Math.min(this.pollIntervalMs, remaining), signal);
    }
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown || !this.sessionDir) return;
    this.shuttingDown = true;

    const liveIds = await this.listRunIds();
    for (const id of liveIds) {
      const run = await this.readRun(id);
      if (!run || !isLive(run)) continue;
      const tracked = this.children.get(id);
      if (tracked && !tracked.process.killed) {
        tracked.process.kill("SIGTERM");
      } else if (run.status === "running") {
        signalPid(run.pid, "SIGTERM");
      }
    }

    const graceDeadline = this.now() + this.killGraceMs;
    while (this.now() < graceDeadline) {
      let anyAlive = false;
      for (const id of liveIds) {
        const run = await this.readRun(id);
        if (!run || !isLive(run)) continue;
        if (run.status === "running" && pidAlive(run.pid)) {
          anyAlive = true;
          break;
        }
        if (this.children.has(id)) {
          anyAlive = true;
          break;
        }
      }
      if (!anyAlive) break;
      await sleep(25, undefined);
    }

    for (const id of liveIds) {
      const run = await this.readRun(id);
      if (!run || !isLive(run)) continue;
      const tracked = this.children.get(id);
      if (tracked && !tracked.process.killed) {
        tracked.process.kill("SIGKILL");
      } else if (run.status === "running") {
        signalPid(run.pid, "SIGKILL");
      }
      if (isLive(run)) {
        await this.writeRun(abort(run, this.now()));
      }
      tracked?.events.end();
      this.children.delete(id);
    }

    this.sessionDir = undefined;
    this.cwd = undefined;
    this.shuttingDown = false;
  }
}
