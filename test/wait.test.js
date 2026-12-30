import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { connect, start, waitFor } from "./helper.js";

for (const shell of ["bash", "zsh", "fish"]) {
  describe(shell, () => {
    let t;
    before(async () => { t = await start(shell); });
    after(() => t.stop());

    const run = async (command, options) =>
      (await t.call("execute-command-wait", { paneId: t.paneId, command, ...options })).text;

    test("returns the exit code and the output", async () => {
      assert.match(await run("echo A\nsleep 0.6; sh -c 'echo B; exit 7'"), /^Status: error\nExit code: 7\n[\s\S]*--- Output ---\nA\nB$/);
    });

    test("returns the command ID when the time is over", async () => {
      const text = await run("sleep 1.5; echo done", { timeout: 1 });
      assert.match(text, /^Status: pending[\s\S]*may still be running/);
      assert.equal((await t.finished(text.match(/Command ID: (\S+)/)[1])).output, "done");
    });

    test("returns the command ID when the result cannot be read", async () => {
      const { id: paneId } = await t.json("split-pane", { paneId: t.paneId });
      const result = t.call("execute-command-wait", { paneId, command: "echo started; sleep 60", timeout: 8 });
      await waitFor(async () => (await t.call("capture-pane", { paneId })).text.includes("\nstarted"));
      await t.call("kill-pane", { paneId });
      const { text, isError } = await result;
      assert.equal(isError, true);
      assert.match(text, /can't find pane/);
      assert.match(await t.result(text.match(/Command ID: (\S+)/)[1]), /can't find pane/);
    });

    test("stops waiting after C-c", async () => {
      const loop = shell === "fish" ? "while true; sleep 0.1; end" : "while true; do sleep 0.1; done";
      const result = run(`echo started; ${loop}`, { timeout: 8 });
      await waitFor(() => t.screen().includes("\nstarted"));
      await t.call("send-keys", { paneId: t.paneId, keys: ["C-c"] });
      assert.match(await result, /^Exit code: 130$|may have been interrupted/m);
    });
  });
}

test("stops waiting when the client disconnects", async () => {
  const t = await start();
  try {
    const { client, call } = await connect([], t.env);
    call("execute-command-wait", { paneId: t.paneId, command: "echo started; sleep 60", timeout: 30 }).catch(() => {});
    await waitFor(() => t.screen().includes("\nstarted"));
    const closing = Date.now();
    await client.close();
    // The client kills a server that is still running after 2 seconds
    assert.ok(Date.now() - closing < 1900);
  } finally {
    await t.stop();
  }
});

// capture-pane reads the output, display-message reads the program in the foreground
for (const slow of ["capture-pane", "display-message"]) {
  describe(`when ${slow} does not answer`, () => {
    let t, server, slowPid;
    beforeEach(async () => {
      t = await start();
      const bin = join(t.dir, "bin");
      mkdirSync(bin);
      slowPid = join(t.dir, "slow-pid");
      writeFileSync(join(bin, "tmux"), `#!/bin/sh
if [ "$2" = ${slow} ] && [ -d "$TMUX_TMPDIR/bin" ]; then echo $$ > "$TMUX_TMPDIR/slow-pid"; exec sleep 20; fi
PATH="\${PATH#*:}"
exec tmux "$@"
`, { mode: 0o755 });
      server = await connect([], { ...t.env, PATH: `${bin}:${t.env.PATH}` });
    });
    afterEach(async () => {
      await server.client.close();
      await t.stop();
    });

    const isSlowRunning = () => {
      try {
        return process.kill(Number(readFileSync(slowPid, "utf8")), 0);
      } catch {
        return false;
      }
    };
    const wait = (options, timeout) => server.client.callTool({
      name: "execute-command-wait",
      arguments: { paneId: t.paneId, command: "echo '^C'; sleep 2; echo done", timeout }
    }, options);

    test("returns the command ID when the time is over", async () => {
      const started = Date.now();
      // Not a whole number of milliseconds
      const { text } = (await wait({}, 1.0005)).content[0];
      assert.ok(Date.now() - started < 1900);
      assert.match(text, /^Status: pending \(timeout/);
      rmSync(join(t.dir, "bin"), { recursive: true });
      assert.match((await server.finished(text.match(/Command ID: (\S+)/)[1])).output, /done$/);
    });

    test("stops reading when the client cancels, not the command", async () => {
      const controller = new AbortController();
      const result = wait({ signal: controller.signal }, 30).catch(() => {});
      await waitFor(isSlowRunning);
      controller.abort();
      await result;
      await waitFor(() => !isSlowRunning(), 1500);
      await waitFor(() => t.screen().includes("\ndone"));
    });

    test("stops when the client disconnects", async () => {
      wait({}, 30).catch(() => {});
      await waitFor(isSlowRunning);
      const closing = Date.now();
      await server.client.close();
      assert.ok(Date.now() - closing < 1900);
    });
  });
}
