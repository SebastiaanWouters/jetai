import assert from "node:assert/strict";
import test from "node:test";
import {
  abort,
  attachPid,
  createSlug,
  createStarting,
  fail,
  formatCliModel,
  parseRun,
  parseRunId,
  serializeRun,
  succeed,
  toView,
  type StartingRun,
} from "../src/subagent/run.js";

const model = { provider: "jetbrains-ai", id: "anthropic/opus" };

function starting(): StartingRun {
  return createStarting({
    description: "auth review",
    prompt: "find bugs",
    role: "skeptical",
    model,
    cwd: "/tmp",
  });
}

test("parseRunId accepts uuid and rejects junk", () => {
  const id = parseRunId("8f3c2a1b-4d55-4c0e-9a11-2b7e6d0c4f21");
  assert.equal(id, "8f3c2a1b-4d55-4c0e-9a11-2b7e6d0c4f21");
  assert.throws(() => parseRunId("not-a-uuid"));
});

test("parseRun and serializeRun round-trip", () => {
  const run = succeed(attachPid(starting(), 4242, 100), "ok", 200);
  const again = parseRun(JSON.parse(serializeRun(run)));
  assert.deepEqual(again, run);
});

test("parseRun rejects illegal JSON shapes", () => {
  assert.throws(() => parseRun(null));
  assert.throws(() => parseRun({ status: "running" }));
  assert.throws(() =>
    parseRun({
      ...starting(),
      status: "running",
      pid: -1,
      startedAt: 1,
    }),
  );
});

test("named transitions move through the Run machine", () => {
  const s = starting();
  assert.equal(s.status, "starting");
  const r = attachPid(s, 99, 10);
  assert.equal(r.status, "running");
  assert.equal(r.pid, 99);
  const ok = succeed(r, "summary", 20);
  assert.equal(ok.status, "succeeded");
  assert.equal(ok.summary, "summary");
  const bad = fail(attachPid(starting(), 1, 1), "boom", 2);
  assert.equal(bad.status, "failed");
  assert.equal(bad.error, "boom");
  const stopped = abort(attachPid(starting(), 2, 1), 3);
  assert.equal(stopped.status, "aborted");
});

test("createSlug is adjective-noun", () => {
  assert.match(createSlug(), /^[a-z]+-[a-z]+$/);
});

test("toView hides pid and internal fields", () => {
  const view = toView(attachPid(starting(), 777, 5));
  assert.equal(view.status, "running");
  assert.equal(view.title, "auth review");
  assert.equal("pid" in view, false);
  assert.equal("task" in view, false);
  assert.equal("model" in view, false);
});

test("formatCliModel joins provider and id", () => {
  assert.equal(formatCliModel(model), "jetbrains-ai/anthropic/opus");
});
