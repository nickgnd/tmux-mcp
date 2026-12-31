import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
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

test("noEnter sends each character, or a named key, with its own tmux call", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "cat");
  t.tmux("set-hook", "-g", "after-send-keys", "set-option -ga @calls x");
  const calls = async command => {
    t.tmux("set-option", "-g", "@calls", "");
    await t.call("execute-command", { paneId, command, noEnter: true });
    return t.tmux("show-options", "-gv", "@calls").length;
  };
  const text = "-N 3; é😀 ;";
  assert.equal(await calls(text), [...text].length);
  await waitFor(async () => (await t.call("capture-pane", { paneId })).text === text);
  for (const key of ["C-u", "S-Up", "Escape"]) assert.equal(await calls(key), 1);
});

for (const [name, args] of [
  ["execute-command", { command: "abc", noEnter: true }],
  ["send-keys", { keys: ["a", "b", "c"] }]
]) {
  test(`${name} sends no more keys after the call is cancelled`, async () => {
    const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "cat");
    // tmux types the first key, then holds its call
    t.tmux("set-hook", "-g", "after-send-keys", "wait-for -S typed ; wait-for continue");
    const controller = new AbortController();
    const result = t.client.callTool({ name, arguments: { paneId, ...args } }, { signal: controller.signal }).catch(() => {});
    await promisify(execFile)("tmux", ["wait-for", "typed"], { env: t.env, timeout: 8000 });

    controller.abort();
    await result;
    // The server answers this after it has read the cancellation
    await t.call("list-sessions");
    t.tmux("set-hook", "-gu", "after-send-keys");
    t.tmux("wait-for", "-S", "continue");

    await t.call("send-keys", { paneId, keys: ["Z"] });
    // When the server has stopped, nothing else can be typed
    await t.client.close();
    assert.equal(t.tmux("capture-pane", "-p", "-t", paneId).trim(), "aZ");
  });
}

test("rawMode runs a command that ends with a semicolon", async () => {
  await t.call("execute-command", { paneId: t.paneId, command: "echo raw-$((40 + 2));", rawMode: true });
  await waitFor(() => t.screen().includes("raw-42"));
});

test("rawMode keeps a backslash before the final semicolon", async () => {
  await t.call("execute-command", { paneId: t.paneId, command: "find /dev/null -exec echo found-{} \\;", rawMode: true });
  await waitFor(() => t.screen().includes("\nfound-/dev/null"));
});

test("rawMode types text that starts with a dash", async () => {
  for (const command of ["-5 + 3", "-N3"]) {
    assert.equal((await t.call("execute-command", { paneId: t.paneId, command, rawMode: true })).isError, false);
    await waitFor(() => t.screen().includes(`$ ${command}\n`));
  }
});
