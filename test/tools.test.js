import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { connect, serverPath, start, waitFor } from "./helper.js";

let t;
beforeEach(async () => { t = await start(); });
afterEach(() => t.stop());

test("creates, finds and kills a session", async () => {
  const session = await t.json("create-session", { name: "work" });
  assert.equal(session.name, "work");
  assert.deepEqual(await t.json("find-session", { name: "work" }), session);

  await t.call("kill-session", { sessionId: session.id });
  assert.match((await t.call("find-session", { name: "work" })).text, /Session not found/);
});

test("creates and kills a window", async () => {
  const window = await t.json("create-window", { sessionId: "main", name: "logs" });
  assert.equal(window.name, "logs");

  await t.call("kill-window", { windowId: window.id });
  const windows = await t.json("list-windows", { sessionId: "main" });
  assert.ok(!windows.some(w => w.id === window.id));
});

test("renames a window by ID or exact name", async () => {
  const { id } = await t.json("create-window", { sessionId: "main", name: "logs" });
  const name = () => t.tmux("display-message", "-p", "-t", id, "#{window_name}");
  for (const newName of ["-x #{pane_id} it's a;", "a:b", "new"]) {
    assert.equal((await t.call("rename-window", { windowId: id, name: newName })).isError, false);
    assert.equal(name(), newName);
  }
  assert.equal((await t.call("rename-window", { windowId: "ne", name: "wrong" })).isError, true);
  assert.equal((await t.call("rename-window", { windowId: "main:new", name: "web" })).isError, false);
  assert.equal(name(), "web");
});

test("returns the session of the server, also after its window moved", async () => {
  const { id } = await t.json("create-session", { name: "other" });
  const env = { ...t.env, TMUX: t.tmux("display-message", "-p", "#{socket_path},#{pid},0"), TMUX_PANE: t.paneId };
  const server = await connect([], env);
  try {
    const windowId = t.tmux("display-message", "-p", "-t", t.paneId, "#{window_id}");
    assert.equal((await server.json("get-current-session")).name, "main");
    t.tmux("move-window", "-s", windowId, "-t", "other:");
    assert.deepEqual(await server.json("get-current-session"), {
      id, name: "other", attached: false, windows: 2, windowId, paneId: t.paneId
    });
  } finally {
    await server.client.close();
  }
});

test("does not name a session when the server is not in one", async () => {
  const closed = t.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", t.paneId, "cat");
  t.tmux("kill-pane", "-t", closed);
  const [socket, pid] = t.tmux("display-message", "-p", "#{socket_path} #{pid}").split(" ");
  const TMUX = `${socket},${pid},0`;
  for (const [args, env] of [
    [[], {}],
    [[], { TMUX, TMUX_PANE: closed }],
    // tmux was restarted, so the same ID is another pane
    [[], { TMUX: `${socket},${pid - 1},0`, TMUX_PANE: t.paneId }],
    // The session of this machine says nothing about the remote one
    [["--ssh", "user@invalid"], { TMUX, TMUX_PANE: t.paneId }]
  ]) {
    const server = await connect(args, { ...t.env, ...env });
    try {
      assert.match((await server.call("get-current-session")).text, /^No current session/, JSON.stringify([args, env]));
    } finally {
      await server.client.close();
    }
  }
});

test("runs a command and reports its exit code", async () => {
  const ok = await t.finished(await t.execute("echo hello"));
  assert.deepEqual(ok, { status: "completed", exitCode: 0, output: "hello" });

  const failed = await t.finished(await t.execute("sh -c 'exit 7'"));
  assert.equal(failed.status, "error");
  assert.equal(failed.exitCode, 7);
});

test("captures pane content", async () => {
  t.tmux("send-keys", "-t", t.paneId, "echo captured-$((40 + 2))", "Enter");
  await waitFor(async () => (await t.call("capture-pane", { paneId: t.paneId })).text.includes("captured-42"));
});

test("captures the blank first line and the indentation of a pane", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "sh", "-c", "printf '\\n  indented\\n'; sleep 60");
  for (const colors of [false, true]) {
    const content = await waitFor(async () => {
      const { text } = await t.call("capture-pane", { paneId, colors });
      return text.includes("indented") && text;
    });
    assert.equal(content, "\n  indented");
  }
});

test("says that a pane is empty", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "sleep", "60");
  assert.equal((await t.call("capture-pane", { paneId })).text, "No content captured");
});

test("reports a tmux failure as an error", async () => {
  assert.equal((await t.call("capture-pane", { paneId: "%999" })).isError, true);
});

test("lists the panes of a window with their program, size and state", async () => {
  const windowId = t.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "main", "sleep", "60");
  const first = t.tmux("display-message", "-p", "-t", windowId, "#{pane_id}");
  const second = t.tmux("split-window", "-d", "-h", "-l", "40", "-P", "-F", "#{pane_id}", "-t", first, "sleep", "60");
  t.tmux("select-pane", "-t", first, "-T", " a:b | c");
  t.tmux("select-pane", "-t", second, "-T", "");
  const pane = { id: first, windowId, title: " a:b | c", active: true, command: "sleep", width: 79, height: 40, mode: null, synchronized: false, dead: false };
  const other = { ...pane, id: second, title: "", active: false, width: 40 };
  assert.deepEqual(await t.json("list-panes", { windowId }), [pane, other]);

  t.tmux("set-option", "-w", "-t", windowId, "synchronize-panes", "on");
  t.tmux("set-option", "-w", "-t", windowId, "remain-on-exit", "on");
  t.tmux("copy-mode", "-t", first);
  t.tmux("run-shell", "-t", second, "kill #{pane_pid}");
  await waitFor(() => t.tmux("display-message", "-p", "-t", second, "#{pane_dead}") === "1");
  const states = (await t.json("list-panes", { windowId })).map(({ mode, synchronized, dead }) => ({ mode, synchronized, dead }));
  assert.deepEqual(states, [{ mode: "copy-mode", synchronized: true, dead: false }, { mode: null, synchronized: true, dead: true }]);
});

test("lists the panes of every session when there is no window", async () => {
  const [sessionId, linkedId] = t.tmux("new-session", "-d", "-P", "-F", "#{session_id} #{pane_id}", "-s", "other", "sleep", "60").split(" ");
  const main = t.tmux("display-message", "-p", "-t", t.paneId, "#{session_id} #{window_id}").split(" ");
  const window = t.tmux("display-message", "-p", "-t", linkedId, "#{window_id}");
  t.tmux("link-window", "-d", "-s", window, "-t", "main:");
  const places = (await t.json("list-panes")).map(({ id, sessionId, windowId, command }) => [id, sessionId, windowId, command]);
  assert.deepEqual(places, [
    [t.paneId, ...main, "bash"],
    // The linked window is in both sessions
    [linkedId, main[0], window, "sleep"],
    [linkedId, sessionId, window, "sleep"]
  ]);
});

test("an empty window target does not list every session", async () => {
  t.tmux("new-session", "-d", "-s", "other", "cat");
  const panes = await t.json("list-panes", { windowId: "" });
  assert.equal(panes.length, 1);
  assert.equal("sessionId" in panes[0], false);
});

test("a misspelled window argument does not list every session", async () => {
  const { text, isError } = await t.call("list-panes", { windowID: "@0" });
  assert.equal(isError, true);
  assert.match(text, /windowID/);
  assert.equal((await t.json("list-panes", {})).length, 1);
});

test("keeps the panes apart when a program has a tab and a new line in its name", async () => {
  const paneId = t.tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "main", "bash", "-c", "exec -a $'t\tb\né:l' sleep 60");
  await waitFor(() => /^(t\tb\né:l|sleep)$/.test(t.tmux("-u", "display-message", "-p", "-t", paneId, "#{pane_current_command}")));
  const panes = await t.json("list-panes");
  assert.deepEqual(panes.map(({ id }) => id), [t.paneId, paneId]);
  // macOS gives the name of the file
  assert.match(panes[1].command, /^(t b é:l|sleep)$/);
});

test("does not show how a dead pane was started", async () => {
  t.tmux("set-option", "-g", "remain-on-exit", "on");
  const [windowId, paneId] = t.tmux("new-window", "-d", "-P", "-F", "#{window_id} #{pane_id}", "-t", "main", "SECRET_TOKEN=abc true").split(" ");
  await waitFor(() => t.tmux("display-message", "-p", "-t", paneId, "#{pane_dead}") === "1");
  for (const args of [{ windowId }, {}]) {
    const pane = (await t.json("list-panes", args)).find(({ id }) => id === paneId);
    assert.equal(pane.dead, true);
    assert.equal(pane.command, null);
  }
});

test("does not show how a pane was started when its program has no name", async () => {
  t.tmux("set-option", "-g", "default-shell", "/bin/bash");
  const start = `SECRET_TOKEN=abc exec bash -c "exec -a '' sleep 60"`;
  const [windowId, paneId] = t.tmux("new-window", "-d", "-P", "-F", "#{window_id} #{pane_id}", "-t", "main", start).split(" ");
  // Some systems give the file name. Others give no name, and tmux uses the start command
  const [name] = await waitFor(() => t.tmux("display-message", "-p", "-t", paneId, "#{pane_current_command}").match(/^(sleep|SECRET_TOKEN=abc)$/));
  for (const args of [{ windowId }, {}]) {
    const pane = (await t.json("list-panes", args)).find(({ id }) => id === paneId);
    assert.equal(pane.dead, false);
    assert.equal(pane.command, name === "sleep" ? "sleep" : null);
  }
});

test("split-pane returns only the basic details of the new pane, as hooks left it", async () => {
  t.tmux("set-hook", "-g", "after-split-window", "select-pane -T '%H #{pane_id}' ; last-pane");
  const windowId = t.tmux("display-message", "-p", "-t", t.paneId, "#{window_id}");
  const pane = await t.json("split-pane", { paneId: t.paneId });
  assert.notEqual(pane.id, t.paneId);
  assert.deepEqual(pane, { id: pane.id, windowId, title: `%H ${pane.id}`, active: false });
  assert.deepEqual(Object.keys(pane), ["id", "windowId", "title", "active"]);
});

test("split-pane does not need the list of the other panes", async () => {
  const bin = join(t.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "tmux"), `#!/bin/sh
if [ "$2" = list-panes ]; then echo "too much output" >&2; exit 1; fi
PATH="\${PATH#*:}"
exec tmux "$@"
`, { mode: 0o755 });
  const server = await connect([], { ...t.env, PATH: `${bin}:${t.env.PATH}` });
  try {
    const { text, isError } = await server.call("split-pane", { paneId: t.paneId });
    assert.equal(isError, false, text);
    assert.equal(t.tmux("list-panes", "-t", "main", "-F", "#{pane_id}").split("\n").length, 2);
  } finally {
    await server.client.close();
  }
});

test("lists the panes of every session as resources", async () => {
  // Older versions of tmux replace the colon in the name of a session
  const [paneId, session] = t.tmux("new-session", "-d", "-P", "-F", "#{pane_id} #{session_name}", "-s", "team:dev", "cat").split(" ");
  const activeId = t.tmux("split-window", "-P", "-F", "#{pane_id}", "-t", paneId, "cat");
  for (const [id, title] of [[t.paneId, "shell"], [paneId, "web:3000: a"], [activeId, "logs"]]) {
    t.tmux("select-pane", "-t", id, "-T", title);
  }
  t.tmux("select-pane", "-t", activeId);
  t.tmux("link-window", "-d", "-s", t.paneId, "-t", `${t.tmux("display-message", "-p", "-t", paneId, "#{session_id}")}:`);

  const pane = (name, id, title, active) => ({
    name: `Pane: ${name} - ${id} - ${title} ${active}`,
    uri: `tmux://pane/${id}`,
    description: `Content from pane ${id} - ${title} in session ${name}`
  });
  const { resources } = await t.client.listResources();
  assert.deepEqual(resources.filter(({ uri }) => uri.startsWith("tmux://pane/")), [
    pane("main", t.paneId, "shell", "(active)"),
    pane(session, paneId, "web:3000: a", ""),
    pane(session, activeId, "logs", "(active)"),
    // The linked window is in both sessions
    pane(session, t.paneId, "shell", "(active)")
  ]);
});

test("lists no panes when tmux has no sessions", async () => {
  t.tmux("set-option", "-g", "exit-empty", "off");
  t.tmux("kill-session", "-t", "main");
  assert.deepEqual((await t.client.listResources()).resources.map(({ uri }) => uri), ["tmux://sessions"]);
});

test("lists no panes when tmux returns nothing", async () => {
  const bin = join(t.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "tmux"), `#!/bin/sh
if [ "$2" = list-panes ]; then exit 0; fi
PATH="\${PATH#*:}"
exec tmux "$@"
`, { mode: 0o755 });
  const server = await connect([], { ...t.env, PATH: `${bin}:${t.env.PATH}` });
  try {
    assert.deepEqual(await server.json("list-panes"), []);
    const { resources } = await server.client.listResources();
    assert.deepEqual(resources.filter(({ uri }) => uri.startsWith("tmux://pane/")), []);
  } finally {
    await server.client.close();
  }
});

test("returns only the last lines of a result, and keeps all of it", async () => {
  const commandId = await t.execute("printf '1\n\n  3\n\n  5\n'; sh -c 'exit 7'");
  const result = async lines => (await t.call("get-command-result", { commandId, lines })).text;
  await waitFor(async () => (await result()).startsWith("Status: error"));
  const all = await result();
  const [header, output] = all.split("--- Output ---\n");
  const full = output.split("\n");
  // tmux 3.2a adds spaces at the end of the lines
  assert.deepEqual(full.map(line => line.trimEnd()), ["1", "", "  3", "", "  5"]);

  for (const lines of [3, 1]) {
    assert.equal(await result(lines), `${header}--- Output ---\n[Last ${lines} of 5 lines]\n${full.slice(-lines).join("\n")}`);
  }
  for (const lines of [5, 100, undefined]) assert.equal(await result(lines), all);
  for (const lines of [0, -1, 1.5]) {
    assert.equal((await t.call("get-command-result", { commandId, lines })).isError, true);
  }
});

test("keeps the warning of a long result when it returns only the last lines", async () => {
  const commandId = await t.execute("seq 1 1500");
  const result = async lines => (await t.call("get-command-result", { commandId, lines })).text.split("--- Output ---\n")[1];
  await waitFor(() => result());
  const [warning, ...output] = (await result()).split("\n");
  assert.match(warning, /^\[Start of the output not captured/);
  const last = output.slice(-2);
  assert.deepEqual(last.map(line => line.trimEnd()), ["1499", "1500"]);
  assert.equal(await result(2), `${warning}\n[Last 2 of ${output.length} lines]\n${last.join("\n")}`);
  assert.equal(await result(output.length), [warning, ...output].join("\n"));
});

test("counts a line that only looks like the warning", async () => {
  const warning = "[Start of the output not captured. The text below may include earlier content of the pane]";
  const commandId = await t.execute(`printf '%s\\nb\\nc\\n' '${warning}'`);
  await t.finished(commandId);
  const { text } = await t.call("get-command-result", { commandId, lines: 1 });
  assert.equal(text.split("--- Output ---\n")[1], "[Last 1 of 3 lines]\nc");
});

test("accepts only a number of lines that tmux can use", async () => {
  // Beyond 2 ** 31, tmux ignores the number and captures only the visible lines
  for (const lines of ["-0", "-5", "1.5", "abc", "10abc", " ", "2147483649", "9".repeat(340)]) {
    const { text, isError } = await t.call("capture-pane", { paneId: t.paneId, lines });
    assert.equal(isError, true, lines);
    assert.match(text, /lines must be a whole number/);
  }
});

test("captures the visible lines and the given lines of history", async () => {
  await t.finished(await t.execute("seq 1 400"));
  const capture = async lines => (await t.call("capture-pane", { paneId: t.paneId, lines })).text;
  const count = async lines => (await capture(lines)).split("\n").length;
  assert.equal(await capture("0"), t.tmux("capture-pane", "-p", "-t", t.paneId));
  assert.equal(await count("1") - await count("0"), 1);
  assert.equal(await count("010") - await count("1"), 9);
  assert.equal(await capture(""), await capture("200"));
  assert.match(await capture("2147483648"), /^1$/m);
});

test("does not start with an unknown shell", () => {
  const { status, stderr } = spawnSync(process.execPath, [serverPath, "--shell-type=tcsh"], { input: "", encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /Unknown shell "tcsh". Use bash, zsh or fish/);
});
