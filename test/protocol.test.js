import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { serverPath, start } from "./helper.js";

const version = "2026-07-28";
let t;
before(async () => { t = await start(); });
after(() => t.stop());

test("the other tests use the previous protocol", () => {
  assert.equal(t.client.getNegotiatedProtocolVersion(), "2025-11-25");
});

test("works with a client of the new protocol", async () => {
  const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: version } } });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: t.env
  }));
  try {
    assert.deepEqual((await client.listTools()).tools, (await t.client.listTools()).tools);

    const { content } = await client.callTool({ name: "execute-command-wait", arguments: { paneId: t.paneId, command: "echo hello" } });
    assert.match(content[0].text, /^Status: completed\nExit code: 0\n[\s\S]*--- Output ---\nhello$/);

    const { contents } = await client.readResource({ uri: "tmux://sessions" });
    assert.equal(JSON.parse(contents[0].text)[0].name, "main");
  } finally {
    await client.close();
  }
});

test("works with a client that tries the new protocol and goes back to the previous one", { timeout: 10000 }, async () => {
  const server = spawn(process.execPath, [serverPath]);
  try {
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const ask = async (id, method, params) => {
      server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return JSON.parse((await lines.next()).value).result;
    };
    const { supportedVersions } = await ask(1, "server/discover", {
      _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} }
    });
    assert.ok(supportedVersions.includes(version));

    const clientInfo = { name: "test", version: "1.0.0" };
    const { protocolVersion } = await ask(2, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo });
    assert.equal(protocolVersion, "2025-11-25");
    assert.ok((await ask(3, "tools/list", {})).tools.length > 0);
  } finally {
    server.kill();
  }
});
