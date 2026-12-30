import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { start } from "./helper.js";

let t;
before(async () => { t = await start(); });
after(() => t.stop());

const calls = [
  ["list-windows", p => ({ sessionId: p })],
  ["list-panes", p => ({ windowId: p })],
  ["capture-pane", p => ({ paneId: p })],
  ["create-session", p => ({ name: p })],
  ["create-window sessionId", p => ({ sessionId: p, name: "x" })],
  ["create-window name", p => ({ sessionId: "main", name: p })],
  ["kill-session", p => ({ sessionId: p })],
  ["kill-window", p => ({ windowId: p })],
  ["kill-pane", p => ({ paneId: p })],
  ["split-pane", p => ({ paneId: p })],
  ["execute-command", p => ({ paneId: p, command: "true" })]
];

for (const [name, args] of calls) {
  test(`${name} does not run its arguments in a shell`, async () => {
    const marker = join(t.dir, name.replace(" ", "-"));
    for (const payload of [`'; touch ${marker}; echo '`, `"; touch ${marker}; echo "`, `$(touch ${marker})`]) {
      await t.call(name.split(" ")[0], args(payload));
    }
    assert.equal(existsSync(marker), false);
  });
}

// tmux runs #(command) in formats. A single job is often killed before it starts, so send many.
const jobs = marker => `#(touch ${marker})` + Array.from({ length: 19 }, (_, i) => `#(true ${i})`).join("");

test("create-window does not run tmux formats in the name", async () => {
  const marker = join(t.dir, "window-format");
  const window = await t.json("create-window", { sessionId: "main", name: jobs(marker) });
  assert.equal(window.name, jobs(marker));
  await sleep(500);
  assert.equal(existsSync(marker), false);
});

test("create-session does not run tmux formats in the name", async () => {
  const marker = join(t.dir, "session-format");
  await t.call("create-session", { name: jobs(marker) });
  await sleep(500);
  assert.equal(existsSync(marker), false);
});
