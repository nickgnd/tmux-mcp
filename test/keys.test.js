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

// tmux types the first key of the call, then holds it while the checks run
async function holdFirstKey(call, checks) {
  t.tmux("set-hook", "-t", "main", "after-send-keys", "wait-for -S typed ; wait-for continue");
  const result = call();
  try {
    await promisify(execFile)("tmux", ["wait-for", "typed"], { env: t.env, timeout: 8000 });
    t.tmux("set-hook", "-u", "-t", "main", "after-send-keys");
    await checks();
  } finally {
    t.tmux("wait-for", "-S", "continue");
    await result;
  }
  return result;
}

test("does not write to a pane while another call is typing in it", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "cat");
  const other = t.tmux("new-session", "-d", "-P", "-F", "#{pane_id}", "-s", "other", "cat");
  const screen = id => t.tmux("capture-pane", "-p", "-t", id).trim();
  const result = await holdFirstKey(() => t.call("execute-command", { paneId, command: "abc", noEnter: true }), async () => {
    for (const [name, args] of [
      ["send-keys", { keys: ["Enter"] }],
      ["send-keys", { keys: ["Enter"], paneId: paneId.replace("%", "%00") }],
      ["execute-command", { command: "x", noEnter: true }],
      ["execute-command", { command: "x", rawMode: true }],
      ["execute-command", { command: "x" }],
      ["execute-command-wait", { command: "x", timeout: 1 }]
    ]) {
      const { text, isError } = await t.call(name, { paneId, ...args });
      assert.equal(isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(text, /NOT sent/);
    }
    assert.equal((await t.call("capture-pane", { paneId })).text, "a");
    assert.equal((await t.call("send-keys", { paneId: other, keys: ["y"] })).isError, false);
    await waitFor(() => screen(other) === "y");
  });

  assert.equal(result.isError, false);
  assert.equal((await t.call("send-keys", { paneId, keys: ["d"] })).isError, false);
  await waitFor(() => screen(paneId) === "abcd");
});

test("can write to a pane again after a failure", async () => {
  for (let i = 0; i < 2; i++) {
    assert.match((await t.call("send-keys", { paneId: "%999", keys: ["a"] })).text, /can't find pane/);
  }
});

for (const [name, args] of [
  ["execute-command", { command: "abc", noEnter: true }],
  ["send-keys", { keys: ["a", "b", "c"] }]
]) {
  test(`${name} sends no more keys after the call is cancelled`, async () => {
    const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "cat");
    const controller = new AbortController();
    const sendZ = () => t.call("send-keys", { paneId, keys: ["Z"] });
    await holdFirstKey(
      () => t.client.callTool({ name, arguments: { paneId, ...args } }, { signal: controller.signal }).catch(() => {}),
      async () => {
        controller.abort();
        // The server answers this after it has read the cancellation
        assert.match((await sendZ()).text, /NOT sent/);
      }
    );
    await waitFor(async () => !(await sendZ()).isError);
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
