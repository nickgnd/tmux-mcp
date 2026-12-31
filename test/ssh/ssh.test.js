import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, waitFor } from "../helper.js";

const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", stdio: "pipe" }).trim();

// Short path, because the socket of a shared connection cannot have a long one
const dir = mkdtempSync("/tmp/tmux-mcp-ssh-");
let container, port;

// -F /dev/null: do not read the SSH configuration of the machine that runs the tests
const connection = (user, options = "") =>
  `${user}@127.0.0.1 -F /dev/null -p ${port} -i ${dir}/key -o IdentitiesOnly=yes ` +
  `-o UserKnownHostsFile=${dir}/known_hosts ${options}`;

before(async () => {
  run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", `${dir}/key`);
  run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", `${dir}/other-key`);
  const image = run("docker", "build", "-q", fileURLToPath(new URL(".", import.meta.url)));
  container = run("docker", "run", "-d", "--rm", "-p", "127.0.0.1::22",
    "-e", `PUBLIC_KEY=${readFileSync(`${dir}/key.pub`, "utf8").trim()}`, image);
  port = run("docker", "port", container, "22").split(":").pop();
  await waitFor(() => {
    try {
      run("ssh", ...connection("bash-user").trim().split(" "), "-o", "StrictHostKeyChecking=accept-new", "true");
      return true;
    } catch {
      return false;
    }
  });
});

after(() => {
  run("docker", "stop", "-t", "1", container);
  rmSync(dir, { recursive: true });
});

for (const shell of ["bash", "zsh", "fish"]) {
  describe(shell, () => {
    let t, paneId;
    before(async () => {
      t = await connect(["--shell-type", shell, "--ssh", connection(`${shell}-user`)]);
      const session = await t.json("create-session", { name: "main" });
      [{ id: paneId }] = await t.json("list-panes", { windowId: session.id });
      await waitFor(async () => (await t.call("capture-pane", { paneId })).text !== "No content captured");
    });
    after(() => t.client.close());

    test("runs commands on the remote machine", async () => {
      const user = await t.finished(await t.execute(paneId, "whoami"));
      assert.deepEqual(user, { status: "completed", exitCode: 0, output: `${shell}-user` });
      const failed = await t.finished(await t.execute(paneId, "sh -c 'echo \"a  b\"; exit 7'"));
      assert.deepEqual(failed, { status: "error", exitCode: 7, output: "a  b" });
    });

    for (const name of ["it's", 'say "hi"', "$HOME `id` $(id)", "a;b;", "#{x} * ? ~ !", "é ❯ 日本"]) {
      test(`keeps the name ${name}`, async () => {
        assert.equal((await t.json("create-window", { sessionId: "main", name })).name, name);
      });
    }

    test("runs commands with quotes, comments and several lines", async () => {
      const { output } = await t.finished(await t.execute(paneId, "echo \"it's\" 'x\\y' # comment\necho \"$HOME\""));
      assert.equal(output, `it's x\\y\n/home/${shell}-user`);
    });

    test("passes a long text to a remote command", async () => {
      const text = "it's 日本 \"$HOME\" `id`\n".repeat(2000);
      const { text: result } = await t.call("execute-command-wait", { paneId, command: "sha256sum", stdin: text });
      assert.ok(result.includes(createHash("sha256").update(text).digest("hex")));
    });

    test("lists its panes as resources", async () => {
      const { resources } = await t.client.listResources();
      assert.ok(resources.some(({ name, uri }) => name.startsWith(`Pane: main - ${paneId} - `) && uri === `tmux://pane/${paneId}`));
    });

    test("kills by ID or exact name only", async () => {
      const byName = await t.json("create-session", { name: "production" });
      assert.equal((await t.call("kill-session", { sessionId: "prod" })).isError, true);
      assert.deepEqual(await t.json("find-session", { name: "production" }), byName);
      assert.equal((await t.call("kill-session", { sessionId: "production" })).isError, false);

      const byId = await t.json("create-session", { name: "production" });
      await t.call("create-window", { sessionId: byId.id, name: "main:api" });
      assert.equal((await t.call("kill-window", { windowId: "main:api" })).isError, true);
      assert.equal((await t.call("kill-window", { windowId: `${byId.id}:main:api` })).isError, false);
      assert.equal((await t.json("list-windows", { sessionId: byId.id })).length, 1);
      assert.equal((await t.call("kill-session", { sessionId: byId.id })).isError, false);
      assert.match((await t.call("find-session", { name: "production" })).text, /Session not found/);
    });

    test("says that a command was interrupted with C-c", async () => {
      const id = await t.execute(paneId, "echo started; sleep 60");
      await waitFor(async () => (await t.call("capture-pane", { paneId })).text.includes("\nstarted"));
      await t.call("send-keys", { paneId, keys: ["C-c"] });
      await waitFor(async () => /^Exit code: 130$|may have been interrupted/m.test(await t.result(id)));
    });

    test("keeps backslashes", async () => {
      await t.call("execute-command", { paneId, command: "one\\two\\\\'\\", noEnter: true });
      await waitFor(async () => (await t.call("capture-pane", { paneId })).text.includes("one\\two\\\\'\\"));
    });

    test("types a long text", async () => {
      const text = `# ${"0123456789".repeat(10)}`;
      await t.call("execute-command", { paneId, command: text, noEnter: true });
      await waitFor(async () => (await t.call("capture-pane", { paneId })).text.replaceAll("\n", "").includes(text));
    });

    test("does not run its arguments in the remote shell", async () => {
      const marker = `/tmp/injected-${shell}`;
      for (const payload of [`'; touch ${marker} #`, `\\'; touch ${marker} #`, `$(touch ${marker})`, `\n touch ${marker} #`]) {
        await t.call("list-windows", { sessionId: payload });
        await t.call("create-window", { sessionId: "main", name: payload });
      }
      assert.equal(run("docker", "exec", container, "find", "/tmp", "-name", `injected-${shell}`), "");
    });
  });
}

async function failure(ssh, tool = "list-sessions", args = {}) {
  const t = await connect(["--ssh", ssh]);
  const result = await t.call(tool, args);
  await t.client.close();
  assert.equal(result.isError, true);
  return result.text;
}

test("reports a refused key instead of asking for a password", async () => {
  const refused = connection("bash-user").replace(`${dir}/key`, `${dir}/other-key`);
  const text = await failure(refused);
  assert.match(text, /Permission denied/);
  assert.doesNotMatch(text, /other-key/);
  assert.match(await failure(refused, "find-session", { name: "main" }), /Permission denied/);
});

test("reports an unknown host instead of asking to confirm it", async () => {
  assert.match(await failure(connection("bash-user").replace("known_hosts", "empty")), /Host key verification failed/);
});

test("reports a host that does not answer, with the timeout of the user", async () => {
  const started = Date.now();
  assert.match(await failure("user@192.0.2.1 -F /dev/null -o ConnectTimeout=1"), /timed out|unreachable/);
  assert.ok(Date.now() - started < 5000);
});

test("returns the command ID when the connection freezes during a wait", async () => {
  const t = await connect(["--ssh", connection("bash-user")]);
  try {
    const session = await t.json("create-session", { name: "freeze" });
    const [{ id: paneId }] = await t.json("list-panes", { windowId: session.id });
    const result = t.call("execute-command-wait", { paneId, command: "echo started; sleep 1; echo done", timeout: 3 });
    await waitFor(async () => (await t.call("capture-pane", { paneId })).text.includes("\nstarted"));
    run("docker", "pause", container);
    const frozen = Date.now();
    let text;
    try {
      ({ text } = await result);
      assert.ok(Date.now() - frozen < 3900);
    } finally {
      run("docker", "unpause", container);
    }
    assert.match(text, /^Status: pending \(timeout/);
    assert.equal((await t.finished(text.match(/Command ID: (\S+)/)[1])).output, "started\ndone");
  } finally {
    await t.client.close();
  }
});

async function connectToPane(context, name, options) {
  const t = await connect(["--ssh", connection("bash-user", options)]);
  context.after(() => t.client.close());
  const session = await t.json("create-session", { name });
  const [{ id: paneId }] = await t.json("list-panes", { windowId: session.id });
  return () => t.call("execute-command-wait", { paneId, command: "echo hello", timeout: 10 });
}

test("says that a command may have been sent when the connection closes", async () => {
  const t = await connect(["--ssh", connection("bash-user")]);
  try {
    const session = await t.json("create-session", { name: "closed" });
    const [{ id: paneId }] = await t.json("list-panes", { windowId: session.id });
    run("docker", "exec", "-u", "bash-user", container, "tmux", "set-hook", "-t", "closed", "after-send-keys", "run-shell 'pkill -KILL -u bash-user sshd'");
    const { text, isError } = await t.call("execute-command", { paneId, command: "echo arrived" });
    assert.equal(isError, true);
    assert.match(text, /may have been sent/);
    await waitFor(async () => (await t.call("capture-pane", { paneId })).text.includes("\narrived"));
  } finally {
    await t.client.close();
  }
});

test("a wait uses an SSH connection that is already open", async context => {
  const options = `-o ControlPath=${dir}/open`;
  const shared = connection("bash-user", options).split(" ");
  execFileSync("ssh", [...shared, "-fNM"], { stdio: "ignore" });
  try {
    // A new connection would fail
    const wait = await connectToPane(context, "open", `${options} -o ProxyCommand=false`);
    assert.match((await wait()).text, /^Status: completed/);
  } finally {
    run("ssh", ...shared, "-O", "exit");
  }
});

test("a wait does not own the SSH connection that others can share", async context => {
  const wait = await connectToPane(context, "own", `-o ControlMaster=auto -o ControlPersist=no -o ControlPath=${dir}/own`);
  const tmux = (...args) => promisify(execFile)("docker", ["exec", "-u", "bash-user", container, "timeout", "10", "tmux", ...args]);
  await tmux("set-hook", "-t", "own", "after-capture-pane", "wait-for -S reading ; wait-for continue");
  const result = wait();
  try {
    await tmux("wait-for", "reading");
    assert.equal(existsSync(`${dir}/own`), false);
  } finally {
    await tmux("set-hook", "-u", "-t", "own", "after-capture-pane");
    await tmux("wait-for", "-S", "continue");
    assert.match((await result).text, /^Status: completed/);
  }
});

test("reports a shared connection that freezes", async () => {
  const t = await connect(["--ssh", connection("bash-user", `-o ControlMaster=auto -o ControlPath=${dir}/%C -o ControlPersist=60`)]);
  assert.equal((await t.call("list-sessions")).isError, false);
  run("docker", "pause", container);
  try {
    assert.equal((await t.call("list-sessions")).isError, true);
  } finally {
    run("docker", "unpause", container);
    await t.client.close();
  }
});
