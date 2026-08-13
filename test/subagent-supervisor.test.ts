import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseRunId, serializeRun, type Run, type RunningRun, type Slug } from "../src/subagent/run.js";
import {
  Supervisor,
  buildDefaultChildInvocation,
  type BuildChildInvocation,
} from "../src/subagent/supervisor.js";

const model = { provider: "jetbrains-ai", id: "anthropic/opus" };

function stubThatWritesSummary(summary: string, exitDelayMs = 0) {
  const script = `
const summary = ${JSON.stringify(summary)};
const delay = ${exitDelayMs};
const line = JSON.stringify({
  type: "message_end",
  message: { role: "assistant", content: [{ type: "text", text: summary }] },
}) + "\\n";
const run = () => {
  process.stdout.write(line);
  process.exit(0);
};
if (delay > 0) setTimeout(run, delay);
else run();
`;
  return {
    command: process.execPath,
    args: ["--eval", script],
  };
}

function stubThatHangs() {
  const script = `
process.stdout.write(JSON.stringify({ type: "agent_start" }) + "\\n");
setInterval(() => {}, 1000);
`;
  return {
    command: process.execPath,
    args: ["--eval", script],
  };
}

async function withSupervisor(
  buildChildInvocation: BuildChildInvocation,
  fn: (supervisor: Supervisor, sessionDir: string) => Promise<void>,
): Promise<void> {
  const sessionDir = await mkdtemp(path.join(tmpdir(), "jetai-subagent-"));
  const supervisor = new Supervisor({
    buildChildInvocation,
    pollIntervalMs: 20,
    killGraceMs: 200,
  });
  await supervisor.adopt({ cwd: sessionDir, sessionDir });
  try {
    await fn(supervisor, sessionDir);
  } finally {
    await supervisor.shutdown();
  }
}

test("default child argv inherits model and uses the provider-only entry", () => {
  const invocation = buildDefaultChildInvocation({
    task: "find bugs",
    role: "skeptical reviewer",
    modelCli: "jetbrains-ai/anthropic/opus",
    piSessionDir: "/tmp/pi-session",
    providerExtensionPath: "/abs/src/provider-extension.ts",
  });
  const args = invocation.args.map(String);
  assert.ok(args.includes("--mode"));
  assert.ok(args.includes("json"));
  assert.ok(args.includes("-p"));
  assert.ok(args.includes("find bugs"));
  assert.ok(args.includes("--model"));
  assert.ok(args.includes("jetbrains-ai/anthropic/opus"));
  assert.ok(args.includes("-e"));
  assert.ok(args.includes("/abs/src/provider-extension.ts"));
  assert.ok(args.includes("--append-system-prompt"));
  assert.ok(args.includes("skeptical reviewer"));
  assert.equal(args.includes("--no-extensions"), false);
  assert.equal(args.some((arg) => arg.includes("src/index.ts")), false);
});

test("spawn wait and status complete a stub child", async () => {
  await withSupervisor(
    () => stubThatWritesSummary("findings ok"),
    async (supervisor) => {
      const spawned = await supervisor.spawn(
        {
          description: "review",
          prompt: "look around",
          role: undefined,
          model,
          cwd: process.cwd(),
        },
        undefined,
      );
      assert.equal(spawned.status, "running");
      assert.match(spawned.name, /^[a-z]+-[a-z]+$/);

      const waited = await supervisor.wait(
        { scope: "one", id: spawned.id, timeoutMs: 5_000 },
        undefined,
      );
      assert.equal(waited.timedOut, false);
      assert.equal(waited.runs.length, 1);
      assert.equal(waited.runs[0]?.status, "succeeded");
      if (waited.runs[0]?.status === "succeeded") {
        assert.equal(waited.runs[0].summary, "findings ok");
      }

      const status = await supervisor.status(spawned.id);
      assert.equal(status[0]?.status, "succeeded");
    },
  );
});

test("wait timeout leaves children running", async () => {
  await withSupervisor(
    () => stubThatHangs(),
    async (supervisor) => {
      const spawned = await supervisor.spawn(
        {
          description: "slow",
          prompt: "hang",
          role: undefined,
          model,
          cwd: process.cwd(),
        },
        undefined,
      );
      const waited = await supervisor.wait(
        { scope: "one", id: spawned.id, timeoutMs: 80 },
        undefined,
      );
      assert.equal(waited.timedOut, true);
      assert.equal(waited.runs[0]?.status, "running");

      const again = await supervisor.status(spawned.id);
      assert.equal(again[0]?.status, "running");
    },
  );
});

test("adopt reaps a dead pid into a terminal run", async () => {
  const sessionDir = await mkdtemp(path.join(tmpdir(), "jetai-subagent-"));
  const id = parseRunId("8f3c2a1b-4d55-4c0e-9a11-2b7e6d0c4f21");
  const runDir = path.join(sessionDir, "subagents", id);
  await mkdir(runDir, { recursive: true });
  const dead: RunningRun = {
    id,
    name: "brisk-lantern" as Slug,
    title: "orphan",
    model,
    task: "done already",
    role: undefined,
    createdAt: 1,
    status: "running",
    pid: 2_147_483_647,
    startedAt: 2,
  };
  await writeFile(path.join(runDir, "run.json"), serializeRun(dead));
  await writeFile(
    path.join(runDir, "events.jsonl"),
    `${JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "from disk" }] },
    })}\n`,
  );

  const supervisor = new Supervisor({
    buildChildInvocation: () => stubThatWritesSummary("unused"),
    pollIntervalMs: 20,
    killGraceMs: 200,
  });
  await supervisor.adopt({ cwd: sessionDir, sessionDir });
  try {
    const status = await supervisor.status(dead.id);
    assert.equal(status[0]?.status, "succeeded");
    if (status[0]?.status === "succeeded") {
      assert.equal(status[0].summary, "from disk");
    }
    const raw = JSON.parse(await readFile(path.join(runDir, "run.json"), "utf8")) as Run;
    assert.equal(raw.status, "succeeded");
  } finally {
    await supervisor.shutdown();
  }
});

test("status skips a directory whose run.json cannot be parsed", async () => {
  const sessionDir = await mkdtemp(path.join(tmpdir(), "jetai-subagent-"));
  await mkdir(path.join(sessionDir, "subagents", "not-a-run"), { recursive: true });
  await writeFile(path.join(sessionDir, "subagents", "not-a-run", "run.json"), "{nope");
  const supervisor = new Supervisor({
    buildChildInvocation: () => stubThatWritesSummary("unused"),
    pollIntervalMs: 20,
    killGraceMs: 200,
  });
  await supervisor.adopt({ cwd: sessionDir, sessionDir });
  try {
    assert.deepEqual(await supervisor.status(undefined), []);
  } finally {
    await supervisor.shutdown();
  }
});

test("abort signal on spawn marks the run aborted", async () => {
  await withSupervisor(
    () => stubThatHangs(),
    async (supervisor) => {
      const controller = new AbortController();
      const spawnPromise = supervisor.spawn(
        {
          description: "cancel me",
          prompt: "hang",
          role: undefined,
          model,
          cwd: process.cwd(),
        },
        controller.signal,
      );
      const spawned = await spawnPromise;
      assert.equal(spawned.status, "running");
      controller.abort();
      const waited = await supervisor.wait(
        { scope: "one", id: spawned.id, timeoutMs: 2_000 },
        undefined,
      );
      assert.equal(waited.timedOut, false);
      assert.equal(waited.runs[0]?.status, "aborted");
    },
  );
});
