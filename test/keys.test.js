import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { start, waitFor } from "./helper.js";

let t;
beforeEach(async () => { t = await start(); });
afterEach(() => t.stop());

const running = () => t.tmux("display-message", "-p", "-t", t.paneId, "#{pane_current_command}");

async function startSleep() {
  t.tmux("send-keys", "-t", t.paneId, "sleep 60", "Enter");
  await waitFor(() => running() === "sleep");
}

test("send-keys interrupts a process with C-c", async () => {
  await startSleep();
  await t.call("send-keys", { paneId: t.paneId, keys: ["C-c"] });
  await waitFor(() => running() === "bash");
});

test("send-keys rejects a name that is not a key", async () => {
  const { text, isError } = await t.call("send-keys", { paneId: t.paneId, keys: ["Ctrl-C"] });
  assert.equal(isError, true);
  assert.match(text, /Not valid tmux key names: "Ctrl-C"/);
});

test("noEnter interrupts a process with C-c", async () => {
  await startSleep();
  await t.call("execute-command", { paneId: t.paneId, command: "C-c", noEnter: true });
  await waitFor(() => running() === "bash");
});

test("noEnter types text as it is, without running it", async () => {
  await t.call("execute-command", { paneId: t.paneId, command: "echo 'a;b' C-c;", noEnter: true });
  await waitFor(() => t.screen().endsWith("$ echo 'a;b' C-c;"));
});

test("noEnter types text that starts with a dash", async () => {
  await t.call("execute-command", { paneId: t.paneId, command: "-t x;-", noEnter: true });
  await waitFor(() => t.screen().endsWith("$ -t x;-"));
});

test("rawMode runs a command that ends with a semicolon", async () => {
  await t.call("execute-command", { paneId: t.paneId, command: "echo raw-$((40 + 2));", rawMode: true });
  await waitFor(() => t.screen().includes("raw-42"));
});

test("rawMode keeps a backslash before the final semicolon", async () => {
  await t.call("execute-command", { paneId: t.paneId, command: "find /dev/null -exec echo found-{} \\;", rawMode: true });
  await waitFor(() => t.screen().includes("\nfound-/dev/null"));
});

test("rawMode sends text that starts with a dash without treating it as a tmux option", async () => {
  const { isError } = await t.call("execute-command", { paneId: t.paneId, command: "-N3", rawMode: true });
  assert.equal(isError, false);
  await waitFor(() => t.screen().includes("-N3"));
});
