import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { start, waitFor } from "./helper.js";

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
      assert.match(text, /^Status: pending[\s\S]*still running/);
      assert.equal((await t.finished(text.match(/Command ID: (\S+)/)[1])).output, "done");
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
