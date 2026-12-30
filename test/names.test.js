import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { start } from "./helper.js";

let t;
before(async () => { t = await start(); });
after(() => t.stop());

test("split-pane returns the new pane", async () => {
  t.tmux("split-window", "-d", "-t", t.paneId);
  const before = t.tmux("list-panes", "-t", "main", "-F", "#{pane_id}").split("\n");
  const pane = await t.json("split-pane", { paneId: t.paneId, direction: "horizontal", size: 30 });
  assert.ok(!before.includes(pane.id));
  assert.equal(pane.active, true);
});

test("create-window returns the new window when the name is already used", async () => {
  const first = await t.json("create-window", { sessionId: "main", name: "same" });
  const second = await t.json("create-window", { sessionId: "main", name: "same" });
  assert.notEqual(first.id, second.id);
});

test("names with a colon are kept", async () => {
  const window = await t.json("create-window", { sessionId: "main", name: "web:3000" });
  assert.equal(window.name, "web:3000");
  assert.equal(window.active, true);

  const [{ id }] = await t.json("list-panes", { windowId: window.id });
  t.tmux("select-pane", "-t", id, "-T", "a:b");
  const [pane] = await t.json("list-panes", { windowId: window.id });
  assert.equal(pane.title, "a:b");
  assert.equal(pane.active, true);
});

// Older tmux versions replace the dot and the colon with an underscore
test("create-session returns the session when tmux changes its name", async () => {
  const session = await t.json("create-session", { name: "v1.2:a" });
  assert.match(session.name, /^v1[._]2[:_]a$/);
});

test("names with accents and symbols are kept when no language is set", async () => {
  const own = await start("bash", { LC_ALL: "C" });
  const window = await own.json("create-window", { sessionId: "main", name: "é ❯ 日本" });
  await own.stop();
  assert.equal(window.name, "é ❯ 日本");
});
