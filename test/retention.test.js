import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { promisify } from "node:util";
import * as tmux from "../build/tmux.js";
import { start, waitFor } from "./helper.js";

const minute = 60 * 1000;
const hour = 60 * minute;

let t;
beforeEach(async () => { t = await start(); });
afterEach(() => t.stop());

const listed = async () =>
  (await t.client.listResources()).resources.filter(({ uri }) => uri.startsWith("tmux://command/"));

test("lists a command with a preview and its full ID", async () => {
  const id = await t.execute("echo 1234567890 1234567890 1234567890");
  const [{ name, uri }] = await listed();
  assert.equal(name, "Command: echo 1234567890 1234567890 123...");
  assert.equal(uri, `tmux://command/${id}/result`);
});

for (const mode of ["rawMode", "noEnter"]) {
  test(`does not track ${mode} input`, async () => {
    const { text } = await t.call("execute-command", { paneId: t.paneId, command: "echo sample", [mode]: true });
    await waitFor(() => t.screen().includes("echo sample"));
    assert.match(text, /capture-pane/);
    assert.doesNotMatch(text, /Command ID/);
    assert.deepEqual(await listed(), []);
  });
}

test("does not track a command that could not be sent", async () => {
  for (const tool of ["execute-command", "execute-command-wait"]) {
    assert.equal((await t.call(tool, { paneId: "%999", command: "echo hello" })).isError, true);
  }
  assert.deepEqual(await listed(), []);
});

// Calls the functions directly, to control the clock
describe("with a controlled clock", () => {
  let env;
  beforeEach(context => {
    env = { ...process.env };
    delete process.env.TMUX;
    process.env.TMUX_TMPDIR = t.dir;
    context.mock.timers.enable({ apis: ["setTimeout"] });
  });
  afterEach(() => {
    delete process.env.TMUX_TMPDIR;
    Object.assign(process.env, env);
  });

  const finished = id => waitFor(async () => {
    const command = await tmux.checkCommandStatus(id);
    return command?.status !== "pending" && command;
  });

  test("keeps a result for 30 minutes after it is first seen", async context => {
    const id = await tmux.executeCommand(t.paneId, "echo hello");
    context.mock.timers.tick(31 * minute);
    assert.equal((await finished(id)).result, "hello");

    context.mock.timers.tick(29 * minute);
    assert.equal((await tmux.checkCommandStatus(id)).result, "hello");
    context.mock.timers.tick(minute);
    assert.ok(!tmux.getActiveCommandIds().includes(id));
  });

  test("forgets a pending command 24 hours after the last check, without stopping it", async context => {
    const id = await tmux.executeCommand(t.paneId, "sleep 60");
    context.mock.timers.tick(23 * hour);
    assert.equal((await tmux.checkCommandStatus(id)).status, "pending");

    context.mock.timers.tick(23 * hour);
    assert.ok(tmux.getActiveCommandIds().includes(id));
    context.mock.timers.tick(hour);
    assert.equal(await tmux.checkCommandStatus(id), null);
    assert.equal(t.tmux("display-message", "-p", "-t", t.paneId, "#{pane_current_command}"), "sleep");
  });

  test("removes the text of a forgotten command from an earlier result", async context => {
    const first = await tmux.executeCommand(t.paneId, "sh -c 'echo A; sleep 1; echo AA'");
    const second = await tmux.executeCommand(t.paneId, "echo B");
    context.mock.timers.tick(23 * hour);
    await tmux.checkCommandStatus(first);
    context.mock.timers.tick(hour);
    assert.equal(await tmux.checkCommandStatus(second), null);
    assert.equal((await finished(first)).result, "A\nAA");
  });

  test("frees a pane when tmux does not answer for 30 seconds", async context => {
    const { signal } = new AbortController();
    t.tmux("set-hook", "-t", "main", "after-send-keys", "wait-for -S typed ; wait-for continue");
    let message;
    tmux.sendKeys(t.paneId, ["a", "b"], signal).catch(error => { message = error.message; });
    await promisify(execFile)("tmux", ["wait-for", "typed"], { env: t.env, timeout: 8000 });
    t.tmux("set-hook", "-u", "-t", "main", "after-send-keys");

    context.mock.timers.tick(29 * 1000);
    await assert.rejects(tmux.sendKeys(t.paneId, ["c"], signal), /NOT sent/);
    context.mock.timers.tick(1000);
    await waitFor(() => message);
    assert.match(message, /may have been sent/);
    await tmux.sendKeys(t.paneId, ["c"], signal);
    await waitFor(() => t.screen().endsWith("ac"));
  });

  test("a slow check does not replace a result", async () => {
    const bin = join(t.dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "tmux"), '#!/bin/sh\nsleep 1\nPATH="${PATH#*:}"\nexec tmux "$@"\n', { mode: 0o755 });
    const id = await tmux.executeCommand(t.paneId, "seq 1 3");

    // Only this check uses the slow tmux
    process.env.PATH = `${bin}:${env.PATH}`;
    const slowCheck = tmux.checkCommandStatus(id);
    process.env.PATH = env.PATH;
    try {
      assert.equal((await finished(id)).result, "1\n2\n3");
      // Leaves only the end of the output on the screen
      t.tmux("resize-window", "-t", "main", "-y", "3");
      t.tmux("clear-history", "-t", t.paneId);
    } finally {
      await slowCheck;
    }
    assert.equal((await tmux.checkCommandStatus(id)).result, "1\n2\n3");
  });
});

test("does not confuse commands 1 and 10", async () => {
  const first = await t.execute("sh -c 'echo A; sleep 1; echo AA'");
  for (let i = 2; i <= 10; i++) await t.execute(`echo ${i}`);
  assert.equal((await t.finished(first)).output, "A\nAA");
});
