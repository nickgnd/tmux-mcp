import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { start, waitFor } from "./helper.js";

for (const shell of ["bash", "zsh", "fish"]) {
  describe(shell, () => {
    let t;
    before(async () => { t = await start(shell); });
    after(() => t.stop());

    test("keeps every line of the output", async () => {
      assert.equal((await t.finished(await t.execute("seq 1 3"))).output, "1\n2\n3");
    });

    test("keeps the indentation of the first line", async () => {
      assert.equal((await t.finished(await t.execute("printf '  a\\nb\\n'"))).output, "  a\nb");
    });

    test("handles output without a final newline", async () => {
      assert.equal((await t.finished(await t.execute("printf abc"))).output, "abc");
    });

    test("keeps the results of consecutive commands apart", async () => {
      const first = await t.execute("sh -c 'echo A; sleep 0.5; echo AA'");
      const second = await t.execute("sh -c 'echo BBB; exit 3'");
      assert.deepEqual(await t.finished(second), { status: "error", exitCode: 3, output: "BBB" });
      assert.deepEqual(await t.finished(first), { status: "completed", exitCode: 0, output: "A\nAA" });
    });

    test("works in a narrow pane, without breaking long lines", async () => {
      const own = await start(shell);
      own.tmux("resize-window", "-t", "main", "-x", "20");
      const { output } = await own.finished(await own.execute("seq -s, 1 20"));
      await own.stop();
      assert.match(output, /^1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,?$/);
    });

    test("ignores old text left on the line of the start marker", async () => {
      const own = await start(shell);
      await own.finished(await own.execute("printf '%0100d\\n' 1 2 3 4 5 6 7 8 9 10 11 12"));
      await own.finished(await own.execute("printf '\\033[10A'"));
      const { output } = await own.finished(await own.execute("echo hello"));
      await own.stop();
      assert.match(output, /^hello/);
    });

    test("keeps the error message of an unknown command", async () => {
      const { exitCode, output } = await t.finished(await t.execute("echo hi; nosuchcmd_x"));
      assert.equal(exitCode, 127);
      assert.match(output, /^hi\n[\s\S]*nosuchcmd_x/);
    });

    test("removes a command typed after the screen was cleared", async () => {
      const first = await t.execute("printf '\\033[H\\033[2J\\033[3J'; sleep 0.6; echo A");
      const second = await t.execute("echo B");
      assert.doesNotMatch((await t.finished(first)).output, /TMUX_MCP/);
      assert.equal((await t.finished(second)).output, "B");
    });

    // fish does not save the commands in its history
    test("keeps earlier commands printed by history, and the results not read yet", { skip: shell === "fish" }, async () => {
      const first = await t.execute("echo AAA");
      const { output } = await t.finished(await t.execute("history"));
      assert.match(output, /echo AAA/);
      assert.equal((await t.finished(first)).output, "AAA");
    });

    test("accepts a final newline", async () => {
      assert.equal((await t.finished(await t.execute("echo a\n"))).output, "a");
    });

    for (const [command, output] of [
      ["echo a # comment", "a"],
      ["", ""],
      ["echo \"hi!\" 'x\\y'", "hi! x\\y"],
      ["echo a\necho b", "a\nb"]
    ]) {
      test(`returns the output of ${JSON.stringify(command)}`, async () => {
        assert.deepEqual(await t.finished(await t.execute(command)), { status: "completed", exitCode: 0, output });
      });
    }

    test("finishes a command that starts a background process", async context => {
      const own = await start(shell);
      context.after(() => own.stop());
      assert.equal((await own.finished(await own.execute("sleep 0.1 &"))).exitCode, 0);
    });

    test("reports a missing quote", async () => {
      const { status, output } = await t.finished(await t.execute("echo \"a"));
      assert.equal(status, "error");
      assert.notEqual(output, "");
    });

    test("removes a command with several lines typed during another one", async () => {
      const first = await t.execute("sh -c 'echo A; sleep 0.5; echo AA'");
      const second = await t.execute("echo B\necho BB");
      assert.equal((await t.finished(first)).output, "A\nAA");
      assert.equal((await t.finished(second)).output, "B\nBB");
    });

    const loop = shell === "fish" ? "while true; sleep 0.1; end" : "while true; do sleep 0.1; done";
    for (const command of ["sleep 60", loop]) {
      test(`says that ${command} was interrupted with C-c`, async context => {
        const own = await start(shell);
        context.after(() => own.stop());
        const id = await own.execute(`echo started; ${command}`);
        await waitFor(() => own.screen().includes("\nstarted"));
        await own.call("send-keys", { paneId: own.paneId, keys: ["C-c"] });
        await waitFor(async () => /^Exit code: 130$|may have been interrupted/m.test(await own.result(id)));
      });
    }

    test("returns the real result of a script that handles C-c", async context => {
      const own = await start(shell);
      context.after(() => own.stop());
      const script = join(own.dir, "script.sh");
      writeFileSync(script, "trap 'sleep 0.5; echo cleaned; exit 7' INT; echo ready; while true; do sleep 0.1; done");
      const id = await own.execute(`bash ${script}`);
      await waitFor(() => own.screen().includes("\nready"));
      await own.call("send-keys", { paneId: own.paneId, keys: ["C-c"] });
      await waitFor(() => own.screen().includes("^C"));
      assert.match(await own.result(id), /may have been interrupted/);
      const { exitCode, output } = await own.finished(id);
      assert.equal(exitCode, 7);
      assert.match(output, /cleaned$/);
    });

    test("accepts a final semicolon", async () => {
      assert.equal((await t.finished(await t.execute("echo a;"))).output, "a");
      assert.equal((await t.finished(await t.execute("find /dev/null -exec echo {} \\;"))).output, "/dev/null");
    });

    test("says a running command is still executing", async () => {
      const id = await t.execute("sleep 1");
      assert.match(await t.result(id), /^Command still executing/);
      assert.equal((await t.finished(id)).status, "completed");
    });

    test("finishes when the output is longer than what is captured", async () => {
      const { status, output } = await t.finished(await t.execute("seq 1 1500"));
      assert.equal(status, "completed");
      assert.match(output, /^\[Start of the output not captured\. The text below may include earlier content of the pane\]\n/);
      assert.match(output, /\n1500$/);
    });
  });
}
