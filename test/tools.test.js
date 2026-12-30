import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { start, waitFor } from "./helper.js";

let t;
beforeEach(async () => { t = await start(); });
afterEach(() => t.stop());

test("creates, finds and kills a session", async () => {
  const session = await t.json("create-session", { name: "work" });
  assert.equal(session.name, "work");
  assert.deepEqual(await t.json("find-session", { name: "work" }), session);

  await t.call("kill-session", { sessionId: session.id });
  assert.match((await t.call("find-session", { name: "work" })).text, /Session not found/);
});

test("creates and kills a window", async () => {
  const window = await t.json("create-window", { sessionId: "main", name: "logs" });
  assert.equal(window.name, "logs");

  await t.call("kill-window", { windowId: window.id });
  const windows = await t.json("list-windows", { sessionId: "main" });
  assert.ok(!windows.some(w => w.id === window.id));
});

test("runs a command and reports its exit code", async () => {
  const ok = await t.finished(await t.execute("echo hello"));
  assert.deepEqual(ok, { status: "completed", exitCode: 0, output: "hello" });

  const failed = await t.finished(await t.execute("sh -c 'exit 7'"));
  assert.equal(failed.status, "error");
  assert.equal(failed.exitCode, 7);
});

test("captures pane content", async () => {
  t.tmux("send-keys", "-t", t.paneId, "echo captured-$((40 + 2))", "Enter");
  await waitFor(async () => (await t.call("capture-pane", { paneId: t.paneId })).text.includes("captured-42"));
});

test("captures the blank first line and the indentation of a pane", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "sh", "-c", "printf '\\n  indented\\n'; sleep 60");
  for (const colors of [false, true]) {
    const content = await waitFor(async () => {
      const { text } = await t.call("capture-pane", { paneId, colors });
      return text.includes("indented") && text;
    });
    assert.equal(content, "\n  indented");
  }
});

test("says that a pane is empty", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "sleep", "60");
  assert.equal((await t.call("capture-pane", { paneId })).text, "No content captured");
});

test("reports a tmux failure as an error", async () => {
  assert.equal((await t.call("capture-pane", { paneId: "%999" })).isError, true);
});

test("lists panes as resources", async () => {
  const { resources } = await t.client.listResources();
  assert.ok(resources.some(r => r.uri === `tmux://pane/${t.paneId}`));
});
