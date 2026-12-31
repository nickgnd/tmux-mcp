import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { start } from "./helper.js";

let t;
beforeEach(async context => {
  t = await start();
  // Node 20 does not run afterEach for a skipped test
  context.after(() => t.stop());
  // A window with a name is not renamed by tmux during the test
  t.tmux("rename-window", "-t", "main", "shell");
  t.tmux("new-session", "-d", "-s", "production", "-n", "web");
  t.tmux("new-session", "-d", "-s", "other", "-n", "web");
  for (const name of ["logs", "a:b", "!"]) t.tmux("new-window", "-d", "-t", "other", "-n", name);
});

const windows = () => t.tmux("list-windows", "-a", "-F", "#{session_name}:#{window_name}").split("\n");
const id = (target, format) => t.tmux("display-message", "-p", "-t", target, format);

test("kills by ID", async () => {
  for (const [tool, args, killed] of [
    ["kill-window", { windowId: id("other:logs", "#{window_id}") }, "other:logs"],
    ["kill-pane", { paneId: id("other:a:b", "#{pane_id}") }, "other:a:b"],
    ["kill-session", { sessionId: id("production", "#{session_id}") }, "production:web"],
    ["kill-window", { windowId: "@0" }, "main:shell"]
  ]) {
    const expected = windows().filter(window => window !== killed);
    assert.equal((await t.call(tool, args)).isError, false);
    assert.deepEqual(windows(), expected);
  }
});

test("kills by exact name", async () => {
  const session = id("other", "#{session_id}");
  for (const [tool, args, killed] of [
    ["kill-window", { windowId: "logs" }, "other:logs"],
    ["kill-window", { windowId: `${session}:a:b` }, "other:a:b"],
    ["kill-window", { windowId: "other:!" }, "other:!"],
    ["kill-session", { sessionId: "production" }, "production:web"]
  ]) {
    const expected = windows().filter(window => window !== killed);
    assert.equal((await t.call(tool, args)).isError, false);
    assert.deepEqual(windows(), expected);
  }
  t.tmux("new-window", "-d", "-t", "other", "-n", "last");
  assert.equal((await t.call("kill-window", { windowId: `${session}:last` })).isError, false);
  assert.ok(!windows().includes("other:last"));
});

test("does not kill anything for other targets", async () => {
  const before = windows();
  const [session, window, pane] = id("production", "#{session_id} #{window_id} #{pane_id}").split(" ");
  for (const [tool, name, targets] of [
    ["kill-session", "sessionId", ["prod", "prod*", "=production", "production:", "", "$999", window, pane]],
    ["kill-window", "windowId", ["log", "log*", "production", "production:", "=other:=logs", "other:0", "other:^", "", "@999", session, pane]],
    ["kill-pane", "paneId", ["production", "production:web", "production:web.0", "", "%999", session, window]]
  ]) {
    for (const target of targets) {
      const { text, isError } = await t.call(tool, { [name]: target });
      assert.equal(isError, true, `${tool} ${target}: ${text}`);
      assert.deepEqual(windows(), before, `${tool} ${target}`);
    }
  }
});

test("asks for an ID when more than one window has the name", async () => {
  const before = windows();
  const { text, isError } = await t.call("kill-window", { windowId: "web" });
  assert.equal(isError, true);
  for (const session of ["production", "other"]) assert.ok(text.includes(id(`${session}:web`, "#{window_id}")));
  assert.deepEqual(windows(), before);

  assert.equal((await t.call("kill-window", { windowId: "other:web" })).isError, false);
  assert.ok(!windows().includes("other:web"));
});

test("does not confuse names with colons, or with a space at the end", async () => {
  // Older versions of tmux replace the colon in the name of a session
  const sessionId = t.tmux("new-session", "-d", "-P", "-F", "#{session_id}", "-s", "team:dev", "-n", "jobs");
  t.tmux("new-window", "-d", "-t", id("production", "#{session_id}"), "-n", "other:web");
  t.tmux("new-window", "-d", "-t", sessionId, "-n", "work ");
  const before = windows();
  for (const windowId of ["dev:jobs", "other:web", "work"]) {
    assert.equal((await t.call("kill-window", { windowId })).isError, true, windowId);
    assert.deepEqual(windows(), before, windowId);
  }
  for (const windowId of [`${sessionId}:jobs`, `${id("production", "#{session_id}")}:other:web`, "work "]) {
    assert.equal((await t.call("kill-window", { windowId })).isError, false, windowId);
  }
  assert.equal(windows().length, before.length - 3);
});

test("reads a colon in a window target only as session:window", async () => {
  const windowId = t.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "production", "-n", "other:api");
  const before = windows();
  for (const target of ["other:api", "a:b", "gone:api"]) {
    assert.equal((await t.call("kill-window", { windowId: target })).isError, true, target);
    assert.deepEqual(windows(), before, target);
  }

  t.tmux("kill-session", "-t", "other");
  const { isError } = await t.call("kill-window", { windowId: "other:api" });
  assert.equal(isError, true);
  assert.ok(windows().includes("production:other:api"));

  t.tmux("link-window", "-d", "-s", windowId, "-t", "main");
  assert.equal((await t.call("kill-window", { windowId: "main:other:api" })).isError, true);
  assert.equal((await t.call("kill-window", { windowId: "$0:other:api" })).isError, false);
  assert.deepEqual(windows(), ["main:shell", "production:web"]);
});

test("needs the session ID when a window target has more than one colon", async () => {
  // It could also be the window "jobs" of a session "team:dev" that is gone
  const sessionId = t.tmux("new-session", "-d", "-P", "-F", "#{session_id}", "-s", "team", "-n", "dev:jobs");
  const before = windows();
  assert.equal((await t.call("kill-window", { windowId: "team:dev:jobs" })).isError, true);
  assert.deepEqual(windows(), before);
  assert.equal((await t.call("kill-window", { windowId: `${sessionId}:dev:jobs` })).isError, false);
  assert.deepEqual(windows(), before.filter(window => window !== "team:dev:jobs"));
});

test("accepts IDs only as tmux writes them, and never as names", async () => {
  const [session, window, pane] = id("production", "#{session_id} #{window_id} #{pane_id}").split(" ");
  const zero = target => target[0] + "0" + target.slice(1);
  t.tmux("new-session", "-d", "-s", zero(session), "-n", zero(window));
  t.tmux("new-session", "-d", "-s", zero(window), "-n", "logs");
  for (const name of [session, window, zero(window), pane]) t.tmux("new-window", "-d", "-t", "other", "-n", name);
  const before = windows();
  for (const [tool, args] of [
    ["kill-session", { sessionId: zero(session) }],
    ["kill-window", { windowId: zero(window) }],
    ["kill-window", { windowId: `${zero(session)}:web` }],
    ["kill-window", { windowId: session }],
    ["kill-window", { windowId: `other:${window}` }],
    ["kill-window", { windowId: `other:${zero(window)}` }],
    ["kill-window", { windowId: `other:${pane}` }],
    ["kill-window", { windowId: `${zero(window)}:logs` }],
    ["kill-pane", { paneId: zero(pane) }]
  ]) {
    assert.equal((await t.call(tool, args)).isError, true, JSON.stringify(args));
    assert.deepEqual(windows(), before, JSON.stringify(args));
  }
});

test("finds a session by name when its window has a tab in the name", async context => {
  try {
    t.tmux("new-session", "-d", "-s", "ordinary", "-n", "a\tb");
  } catch {
    return context.skip("this version of tmux does not allow tabs");
  }
  const before = windows().length;
  assert.equal((await t.call("kill-session", { sessionId: "ordinary" })).isError, false);
  assert.equal(windows().length, before - 1);
});

test("does not mix up the fields of a name with a tab", async context => {
  try {
    t.tmux("new-window", "-d", "-t", "other", "-n", "a\tother:web");
  } catch {
    return context.skip("this version of tmux does not allow tabs");
  }
  const before = windows();
  for (const windowId of ["a", "other:a"]) {
    assert.equal((await t.call("kill-window", { windowId })).isError, true, windowId);
    assert.deepEqual(windows(), before);
  }
});

test("does not kill a session without a name, or its windows, for an empty target", async context => {
  let sessionId;
  try {
    sessionId = t.tmux("new-session", "-d", "-P", "-F", "#{session_id}", "-s", "", "-n", "blank");
  } catch {
    return context.skip("this version of tmux does not allow empty session names");
  }
  const before = windows();
  for (const [tool, args] of [["kill-session", { sessionId: "" }], ["kill-window", { windowId: ":blank" }]]) {
    assert.equal((await t.call(tool, args)).isError, true, tool);
    assert.deepEqual(windows(), before);
  }
  assert.equal((await t.call("kill-window", { windowId: `${sessionId}:blank` })).isError, false);
  assert.equal(windows().length, before.length - 1);
});

test("does not kill a window without a name for an empty target", async () => {
  t.tmux("rename-window", "-t", "other:logs", "");
  const before = windows();
  for (const windowId of ["", "other:"]) {
    assert.equal((await t.call("kill-window", { windowId })).isError, true, windowId);
    assert.deepEqual(windows(), before);
  }
});
