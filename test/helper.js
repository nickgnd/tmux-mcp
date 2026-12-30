import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export const serverPath = fileURLToPath(new URL("../build/index.js", import.meta.url));

const shells = {
  bash: "bash --noprofile --norc",
  zsh: "zsh -f",
  fish: "fish --no-config"
};

// Starts the MCP server and connects to it
export async function connect(args, env = process.env) {
  // Many clients still use the previous protocol. Set it here, because the default of the SDK can change.
  const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: "legacy" } });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [serverPath, ...args],
    env
  }));

  const call = async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    return { text: content[0].text, isError: Boolean(isError) };
  };

  return {
    client, call,
    json: async (name, args) => {
      const { text } = await call(name, args);
      return JSON.parse(text.slice(text.search(/[[{]/)));
    },
    execute: async (paneId, command) => {
      const { text } = await call("execute-command", { paneId, command });
      return text.match(/tmux:\/\/command\/(.+)\/result/)[1];
    },
    result: async commandId => (await call("get-command-result", { commandId })).text,
    finished: commandId => waitFor(async () => {
      const { text } = await call("get-command-result", { commandId });
      const match = text.match(/^Status: (\w+)\nExit code: (\d+)\n[\s\S]*?--- Output ---\n([\s\S]*)$/);
      return match && { status: match[1], exitCode: Number(match[2]), output: match[3] };
    })
  };
}

// Starts the MCP server against its own tmux server and shell history, so the real ones are never touched.
export async function start(shell = "bash", extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tmux-mcp-"));
  const env = { ...process.env, TMUX_TMPDIR: dir, HISTFILE: "/dev/null", ...extraEnv };
  delete env.TMUX;
  delete env.TMUX_PANE;

  const tmux = (...args) => execFileSync("tmux", args, { env, encoding: "utf8" }).trimEnd();
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "main", "-x", "120", "-y", "40", shells[shell]);
  tmux("set-option", "-g", "default-command", shells[shell]);

  const server = await connect(["--shell-type", shell], env);
  const paneId = tmux("list-panes", "-t", "main", "-F", "#{pane_id}");
  const screen = () => tmux("capture-pane", "-p", "-t", paneId);
  await waitFor(() => screen() !== "");

  return {
    ...server, dir, env, tmux, paneId, screen,
    execute: command => server.execute(paneId, command),
    stop: async () => {
      await server.client.close();
      tmux("kill-server");
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

export async function waitFor(check, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for: ${check}`);
}
