import assert from "node:assert/strict";
import { test } from "node:test";
import { start, waitFor } from "./helper.js";

const shells = {
  bash: { setup: "HISTCONTROL=ignorespace", list: "history" },
  zsh: { setup: "setopt HIST_IGNORE_SPACE", list: "fc -l" },
  fish: { setup: "true", list: "history" }
};

for (const [shell, { setup, list }] of Object.entries(shells)) {
  test(`${shell} does not save the commands in its history`, async context => {
    const t = await start(shell);
    context.after(() => t.stop());
    t.tmux("send-keys", "-t", t.paneId, setup, "Enter");
    t.tmux("send-keys", "-t", t.paneId, "echo typed by the user", "Enter");
    await t.finished(await t.execute("echo from the agent"));
    t.tmux("send-keys", "-t", t.paneId, `clear; ${list}; echo end-of-list`, "Enter");
    await waitFor(() => /^end-of-list/m.test(t.screen()));
    assert.match(t.screen(), /echo typed by the user/);
    assert.doesNotMatch(t.screen(), /from the agent/);
  });
}
