import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { connect, start, waitFor } from "./helper.js";

const line = "跨团队 → \"it's `SELECT 1`\" 'open $HOME $(date) \\n ✅\n";
const checksum = text => createHash("sha256").update(text).digest("hex");

for (const shell of ["bash", "zsh", "fish"]) {
  describe(shell, () => {
    let t;
    before(async () => { t = await start(shell); });
    after(() => t.stop());

    const run = async (command, stdin) =>
      (await t.call("execute-command-wait", { paneId: t.paneId, command, stdin })).text;

    test("passes a long text to the command as it is, and does not keep it", async () => {
      const text = line.repeat(1000);
      assert.ok((await run(`node -e 'process.stdin.pipe(crypto.createHash("sha256").setEncoding("hex")).pipe(process.stdout)'`, text)).endsWith(checksum(text)));
      assert.equal(t.tmux("list-buffers"), "");
    });

    test("returns the exit code of a command with a comment and several lines", async () => {
      assert.match(await run("sort # it's a comment\nsh -c 'exit 7'", "b\na"), /^Status: error\nExit code: 7\n[\s\S]*--- Output ---\na\nb$/);
    });

    test("adds nothing to the output of a command that stops reading", async () => {
      assert.match(await run("head -n 1", line.repeat(20000)), /--- Output ---\n跨团队.*$/);
    });

    test("does not take a ^C in the text for an interruption", async () => {
      const { text } = await t.call("execute-command", { paneId: t.paneId, command: "cat; sleep 1; echo end", stdin: "Press ^C to stop\n" });
      const id = text.match(/Command ID (\S+),/)[1];
      await waitFor(() => t.screen().includes("\nPress ^C to stop"));
      assert.match(await t.result(id), /^Command still executing/);
      assert.match((await t.finished(id)).output, /\nend$/);
    });

    test("C-c stops the whole command", async () => {
      await t.call("execute-command", { paneId: t.paneId, command: "echo started; sleep 2; echo went-on", stdin: "hello" });
      await waitFor(() => t.screen().includes("\nstarted"));
      await t.call("send-keys", { paneId: t.paneId, keys: ["C-c"] });
      // Runs only when the first command is over
      assert.match(await run("echo next", "hello"), /\nnext$/);
      assert.doesNotMatch(t.screen(), /^(\^C)?went-on/m);
    });

    test("does not run the command when the pane cannot reach tmux", async context => {
      const own = await start(shell);
      context.after(() => own.stop());
      await own.finished(await own.execute(shell === "fish" ? "set -e TMUX; set -gx TMUX_TMPDIR /nonexistent" : "unset TMUX; export TMUX_TMPDIR=/nonexistent"));
      const { text } = await own.call("execute-command-wait", { paneId: own.paneId, command: "echo ran", stdin: "hello" });
      assert.match(text, /^Status: error\nExit code: 1\n/);
      assert.doesNotMatch(text, /\nran/);
    });
  });
}

describe("stdin", () => {
  let t;
  before(async () => { t = await start(); });
  after(() => t.stop());

  test("works with execute-command", async () => {
    const { text } = await t.call("execute-command", { paneId: t.paneId, command: "cat", stdin: "hello" });
    assert.equal((await t.finished(text.match(/Command ID (\S+),/)[1])).output, "hello");
  });

  test("is refused with rawMode and noEnter", async () => {
    for (const mode of ["rawMode", "noEnter"]) {
      const { text, isError } = await t.call("execute-command", { paneId: t.paneId, command: "cat", stdin: "hello", [mode]: true });
      assert.equal(isError, true);
      assert.match(text, /stdin cannot be used with rawMode or noEnter/);
    }
  });

  test("is not used when the call is cancelled while tmux receives it", async () => {
    const bin = join(t.dir, "bin");
    mkdirSync(bin);
    // load-buffer waits until the file "go" exists
    writeFileSync(join(bin, "tmux"), `#!/bin/sh
PATH="\${PATH#*:}"
if [ "$2" = load-buffer ]; then touch "$TMUX_TMPDIR/loading"; until [ -e "$TMUX_TMPDIR/go" ]; do sleep 0.05; done; fi
exec tmux "$@"
`, { mode: 0o755 });
    const server = await connect([], { ...t.env, PATH: `${bin}:${t.env.PATH}` });
    try {
      const controller = new AbortController();
      const result = server.client.callTool({ name: "execute-command", arguments: { paneId: t.paneId, command: "echo cancelled-ran", stdin: "hello" } }, { signal: controller.signal }).catch(() => {});
      await waitFor(() => existsSync(join(t.dir, "loading")));
      controller.abort();
      await result;
      await server.call("list-sessions");
      writeFileSync(join(t.dir, "go"), "");
      await waitFor(() => t.tmux("list-buffers") === "");
    } finally {
      // When the server has stopped, nothing else can be typed
      await server.client.close();
    }
    assert.doesNotMatch(t.screen(), /cancelled-ran/);
  });

  test("is kept for a command that may have been sent", async () => {
    const bin = join(t.dir, "bin-255");
    mkdirSync(bin);
    // Types the command, then fails as ssh does when the connection closes
    writeFileSync(join(bin, "tmux"), `#!/bin/sh
PATH="\${PATH#*:}"
tmux "$@" || exit
if [ "$2" = send-keys ]; then exit 255; fi
`, { mode: 0o755 });
    const server = await connect([], { ...t.env, PATH: `${bin}:${t.env.PATH}` });
    try {
      // Keeps the pane busy, so the command starts after the failure
      await t.call("execute-command", { paneId: t.paneId, command: "sleep 0.5" });
      const { text } = await server.call("execute-command", { paneId: t.paneId, command: "cat", stdin: "kept text" });
      assert.match(text, /may have been sent/);
      await waitFor(() => t.screen().includes("\nkept text"));
    } finally {
      await server.client.close();
    }
  });

  test("is not kept when the command cannot be sent", async () => {
    const { isError } = await t.call("execute-command", { paneId: "%999", command: "cat", stdin: "hello" });
    assert.equal(isError, true);
    assert.equal(t.tmux("list-buffers"), "");
  });
});
