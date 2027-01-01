#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import * as tmux from "./tmux.js";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const failure = (text: string) => ({ ...reply(text), isError: true });

function lastLines({ result = '', missingStart }: tmux.CommandExecution, count: number): string {
  const lines = result.split('\n');
  const warning = missingStart ? lines.splice(0, 1) : [];
  if (lines.length <= count) return result;
  return [...warning, `[Last ${count} of ${lines.length} lines]`, ...lines.slice(-count)].join('\n');
}

function formatResult(command: tmux.CommandExecution, lines?: number): string {
  if (command.status !== 'pending') {
    return `Status: ${command.status}\nExit code: ${command.exitCode}\nCommand: ${command.command}\n\n--- Output ---\n${lines ? lastLines(command, lines) : command.result}`;
  }
  if (command.result) {
    return `Status: ${command.status}\nCommand: ${command.command}\n\n--- Message ---\n${command.result}`;
  }
  return `Command still executing...\nStarted: ${command.startTime.toISOString()}\nCommand: ${command.command}`;
}

// The SDK can create more than one server for the same connection
function createServer() {
  const server = new McpServer({
    name: "tmux-mcp",
    version: "0.7.1"
  });

  // List all tmux sessions - Tool
  server.registerTool(
    "list-sessions",
    {
      description: "List all active tmux sessions"
    },
    async () => {
      try {
        const sessions = await tmux.listSessions();
        return reply(JSON.stringify(sessions, null, 2));
      } catch (error) {
        return failure(`Error listing tmux sessions: ${error}`);
      }
    }
  );

  // Find session by name - Tool
  server.registerTool(
    "find-session",
    {
      description: "Find a tmux session by name",
      inputSchema: z.object({
        name: z.string().describe("Name of the tmux session to find")
      })
    },
    async ({ name }) => {
      try {
        const session = await tmux.findSessionByName(name);
        return reply(session ? JSON.stringify(session, null, 2) : `Session not found: ${name}`);
      } catch (error) {
        return failure(`Error finding tmux session: ${error}`);
      }
    }
  );

  // Get current session - Tool
  server.registerTool(
    "get-current-session",
    {
      description: "Get the tmux session, window and pane where this MCP server runs, usually the same as yours. Use it to open things next to the user, and to avoid closing your own window. If the window is in several sessions, only one is returned."
    },
    async () => {
      try {
        const session = await tmux.getCurrentSession();
        return reply(session ? JSON.stringify(session, null, 2) : "No current session: the server does not run inside tmux or uses a remote machine, or the MCP client did not pass TMUX and TMUX_PANE to it");
      } catch (error) {
        return failure(`Error getting the current session: ${error}`);
      }
    }
  );

  // List windows in a session - Tool
  server.registerTool(
    "list-windows",
    {
      description: "List windows in a tmux session",
      inputSchema: z.object({
        sessionId: z.string().describe("ID of the tmux session")
      })
    },
    async ({ sessionId }) => {
      try {
        const windows = await tmux.listWindows(sessionId);
        return reply(JSON.stringify(windows, null, 2));
      } catch (error) {
        return failure(`Error listing windows: ${error}`);
      }
    }
  );

  // List panes in a window - Tool
  server.registerTool(
    "list-panes",
    {
      description: "List panes in a tmux window, or in every session. For each pane: title, program in the foreground (null if the pane is dead, or if the name is not available or looks like an assignment, NAME=value), size, mode (for example copy-mode, or null), and whether it is synchronized or dead. Keys sent to a synchronized pane can also reach the other synchronized panes of its window. Without windowId, a pane also has the ID and name of its session, and is listed once for each link of its window",
      // Strict: with a misspelled windowId, it would list every session
      inputSchema: z.strictObject({
        windowId: z.string().optional().describe("ID of the tmux window. Default: all the windows of every session")
      })
    },
    async ({ windowId }) => {
      try {
        const panes = windowId === undefined ? await tmux.listAllPanes() : await tmux.listPanes(windowId);
        return reply(JSON.stringify(panes, null, 2));
      } catch (error) {
        return failure(`Error listing panes: ${error}`);
      }
    }
  );

  // Capture pane content - Tool
  server.registerTool(
    "capture-pane",
    {
      description: "Capture content from a tmux pane with configurable lines count and optional color preservation",
      inputSchema: z.object({
        paneId: z.string().describe("ID of the tmux pane"),
        lines: z.string().optional().describe("Lines of history to capture, in addition to the visible pane: a whole number from 0 to 2147483648. Default: 200"),
        colors: z.boolean().optional().describe("Include color/escape sequences for text and background attributes in output")
      })
    },
    async ({ paneId, lines, colors }) => {
      try {
        let linesCount: number | undefined;
        if (lines) {
          linesCount = Number(lines);
          // tmux ignores bigger numbers
          const isValid = /^\d+$/.test(lines) && linesCount <= 2 ** 31;
          if (!isValid) throw new Error(`lines must be a whole number from 0 to ${2 ** 31}, not "${lines}"`);
        }
        const includeColors = colors || false;
        const content = await tmux.capturePaneContent(paneId, linesCount, includeColors);
        return reply(content || "No content captured");
      } catch (error) {
        return failure(`Error capturing pane content: ${error}`);
      }
    }
  );

  // Create new session - Tool
  server.registerTool(
    "create-session",
    {
      description: "Create a new tmux session",
      inputSchema: z.object({
        name: z.string().describe("Name for the new tmux session")
      })
    },
    async ({ name }) => {
      try {
        const session = await tmux.createSession(name);
        return reply(session
          ? `Session created: ${JSON.stringify(session, null, 2)}`
          : `Failed to create session: ${name}`);
      } catch (error) {
        return failure(`Error creating session: ${error}`);
      }
    }
  );

  // Create new window - Tool
  server.registerTool(
    "create-window",
    {
      description: "Create a new window in a tmux session",
      inputSchema: z.object({
        sessionId: z.string().describe("ID of the tmux session"),
        name: z.string().describe("Name for the new window")
      })
    },
    async ({ sessionId, name }) => {
      try {
        const window = await tmux.createWindow(sessionId, name);
        return reply(window
          ? `Window created: ${JSON.stringify(window, null, 2)}`
          : `Failed to create window: ${name}`);
      } catch (error) {
        return failure(`Error creating window: ${error}`);
      }
    }
  );

  // Rename window - Tool
  server.registerTool(
    "rename-window",
    {
      description: "Rename a tmux window",
      inputSchema: z.object({
        windowId: z.string().describe("ID (e.g. @1), exact name or 'session:window' of the tmux window to rename"),
        name: z.string().min(1).describe("New name for the window")
      })
    },
    async ({ windowId, name }) => {
      try {
        await tmux.renameWindow(windowId, name);
        return reply(`Window ${windowId} has been renamed`);
      } catch (error) {
        return failure(`Error renaming window: ${error}`);
      }
    }
  );

  // Kill session - Tool
  server.registerTool(
    "kill-session",
    {
      description: "Kill a tmux session by ID or exact name",
      inputSchema: z.object({
        sessionId: z.string().describe("ID (e.g. $1) or exact name of the tmux session to kill")
      })
    },
    async ({ sessionId }) => {
      try {
        await tmux.killSession(sessionId);
        return reply(`Session ${sessionId} has been killed`);
      } catch (error) {
        return failure(`Error killing session: ${error}`);
      }
    }
  );

  // Kill window - Tool
  server.registerTool(
    "kill-window",
    {
      description: "Kill a tmux window by ID, exact name or session:window",
      inputSchema: z.object({
        windowId: z.string().describe("ID (e.g. @1), exact name or 'session:window' of the tmux window to kill. If a name has a colon, use the ID, or the session ID as in '$1:a:b'. If the target is not clear, nothing is killed")
      })
    },
    async ({ windowId }) => {
      try {
        await tmux.killWindow(windowId);
        return reply(`Window ${windowId} has been killed`);
      } catch (error) {
        return failure(`Error killing window: ${error}`);
      }
    }
  );

  // Kill pane - Tool
  server.registerTool(
    "kill-pane",
    {
      description: "Kill a tmux pane by ID",
      inputSchema: z.object({
        paneId: z.string().describe("ID (e.g. %1) of the tmux pane to kill")
      })
    },
    async ({ paneId }) => {
      try {
        await tmux.killPane(paneId);
        return reply(`Pane ${paneId} has been killed`);
      } catch (error) {
        return failure(`Error killing pane: ${error}`);
      }
    }
  );

  // Split pane - Tool
  server.registerTool(
    "split-pane",
    {
      description: "Split a tmux pane horizontally or vertically",
      inputSchema: z.object({
        paneId: z.string().describe("ID of the tmux pane to split"),
        direction: z.enum(["horizontal", "vertical"]).optional().describe("Split direction: 'horizontal' (side by side) or 'vertical' (top/bottom). Default is 'vertical'"),
        size: z.number().min(1).max(99).optional().describe("Size of the new pane as percentage (1-99). Default is 50%")
      })
    },
    async ({ paneId, direction, size }) => {
      try {
        const newPane = await tmux.splitPane(paneId, direction || 'vertical', size);
        return reply(newPane
          ? `Pane split successfully. New pane: ${JSON.stringify(newPane, null, 2)}`
          : `Failed to split pane ${paneId}`);
      } catch (error) {
        return failure(`Error splitting pane: ${error}`);
      }
    }
  );

  // Send keys to a pane - Tool
  server.registerTool(
    "send-keys",
    {
      description: "Send raw key presses to a tmux pane without running a command or pressing Enter. Use this for terminal control: interrupt a running process with `C-c`, send EOF with `C-d`, suspend with `C-z`, clear the current line with `C-u`, leave an editor mode with `Escape`, or navigate a TUI with arrow keys. Keys are sent in order, so `[\"C-c\", \"C-c\"]` presses Ctrl-C twice. Unlike `execute-command`, the input is validated as key names, so a wrong name is reported as an error instead of being typed into the pane as text. If the pane is in copy mode, for example because the user scrolled up, the first keys go to copy mode and not to the program.",
      inputSchema: z.object({
        paneId: z.string().describe("ID of the tmux pane"),
        keys: z.array(z.string()).min(1).describe("Keys to press, in order. Each is a single character (e.g. \"q\"), a named key (Up, Down, Left, Right, Enter, Escape, Space, Tab, BSpace, BTab, Delete, Insert, Home, End, PageUp, PageDown, F1-F12), or either of those with C- (ctrl), M- (alt) or S- (shift) modifiers, e.g. \"C-c\", \"M-x\", \"S-Up\".")
      })
    },
    async ({ paneId, keys }, ctx) => {
      try {
        await tmux.sendKeys(paneId, keys, ctx.mcpReq.signal);
        return reply(`Sent ${keys.length === 1 ? "key" : "keys"} to pane ${paneId}: ${keys.join(" ")}\n\nUse 'capture-pane' to see the result.`);
      } catch (error) {
        return failure(`Error sending keys: ${error instanceof Error ? error.message : error}`);
      }
    }
  );

  // Execute command in pane - Tool
  server.registerTool(
    "execute-command",
    {
      description: "Execute a command in a tmux pane and get results. For interactive applications (REPLs, editors), use `rawMode=true`. Commands can have several lines, but indent them with spaces: the shell reads a tab as a request to complete a name. Heredocs work in bash and zsh. fish has none: use printf 'content\\n' > file instead",
      inputSchema: z.object({
        paneId: z.string().describe("ID of the tmux pane"),
        command: z.string().describe("Command to execute"),
        rawMode: z.boolean().optional().describe("Execute command without wrapper markers for REPL/interactive compatibility. Disables get-command-result status tracking, so no Command ID is returned. Use capture-pane after execution to verify command outcome."),
        noEnter: z.boolean().optional().describe("Send keystrokes without pressing Enter. For TUI navigation in apps like btop, vim and less. Supports special keys (Up, Down, Escape, Tab, etc.), modifiers (C-c, M-x, S-Up) and text (sent one character at a time). Automatically applies rawMode. Long text can be slow over SSH, and typing may continue after a client timeout. Use capture-pane to verify the result before retrying. Text left at a shell prompt runs together with the next command: clear it with C-u first."),
        stdin: z.string().min(1).optional().describe("Text to pass to the command on its standard input, for example a long prompt for `claude -p`. The shell does not read it, so quotes and special characters are safe, and it can be up to about 5 MB, while a command is limited to about 16 KB. The command does not run if its shell cannot reach this tmux, for example inside a container or another SSH session. Cannot be used with rawMode or noEnter.")
      })
    },
    async ({ paneId, command, rawMode, noEnter, stdin }, ctx) => {
      try {
        if (stdin && (rawMode || noEnter)) {
          throw new Error('stdin cannot be used with rawMode or noEnter');
        }
        if (rawMode || noEnter) {
          await tmux.sendInput(paneId, command, noEnter, ctx.mcpReq.signal);
          const modeText = noEnter ? "Keys sent without Enter" : "Interactive command started (rawMode)";
          return reply(`${modeText}.\n\nStatus tracking is disabled.\nUse 'capture-pane' with paneId '${paneId}' to verify the command outcome.`);
        }

        const commandId = await tmux.executeCommand(paneId, command, ctx.mcpReq.signal, stdin);

        // Create the resource URI for this command's results
        const resourceUri = `tmux://command/${commandId}/result`;

        return reply(`Command execution started.\n\nTo get results, use 'get-command-result' with Command ID ${commandId}, or read resource: ${resourceUri}\n\nStatus will change from 'pending' to 'completed' or 'error' when finished.`);
      } catch (error) {
        return failure(`Error executing command: ${error}`);
      }
    }
  );

  // Execute command and wait for result - Tool
  server.registerTool(
    "execute-command-wait",
    {
      description: "Execute a command in a tmux pane and wait synchronously for its completion in a single MCP call. Returns the final status, exit code and output directly — no need to poll 'get-command-result' afterwards. Use this for short, non-interactive commands where you want the result immediately (e.g. `ls`, `git status`, quick builds). Prefer the async pair 'execute-command' + 'get-command-result' for long-running commands (the MCP call blocks until completion or timeout), and for interactive apps / REPLs / TUI navigation (use 'execute-command' with rawMode or noEnter instead, since status tracking is unavailable in those modes). If the timeout elapses before completion, the response reports status 'pending' and returns the Command ID so you can keep polling with 'get-command-result'.",
      inputSchema: z.object({
        paneId: z.string().describe("ID of the tmux pane"),
        command: z.string().describe("Command to execute, with the same rules as in 'execute-command'"),
        timeout: z.number().min(1).max(600).optional().describe("Maximum time to wait for completion, in seconds, after the command is sent. Default: 30. Max: 600 (10 min). Many clients stop waiting after 60 seconds, and then you do not get the Command ID: for longer commands, prefer 'execute-command'. If exceeded, the tool returns with status 'pending' and does not stop the command, which may still be running or have just finished."),
        pollInterval: z.number().min(50).max(5000).optional().describe("Polling interval in milliseconds while waiting. Default: 500. No check starts after the timeout. Lower values give faster response but more tmux calls."),
        stdin: z.string().min(1).optional().describe("Text to pass to the command on its standard input, for example a long prompt for `claude -p`. The shell does not read it, so quotes and special characters are safe, and it can be up to about 5 MB, while a command is limited to about 16 KB. The command does not run if its shell cannot reach this tmux, for example inside a container or another SSH session.")
      })
    },
    async ({ paneId, command, timeout, pollInterval, stdin }, ctx) => {
      try {
        const timeoutMs = (timeout ?? 30) * 1000;
        const pollMs = pollInterval ?? 500;

        const result = await tmux.executeCommandAndWait(paneId, command, timeoutMs, pollMs, ctx.mcpReq.signal, stdin);

        let resultText: string;
        if (result.status === 'pending' && result.result) {
          resultText = `Status: pending\nCommand: ${result.command}\nCommand ID: ${result.id}\n\n${result.result}`;
        } else if (result.status === 'pending') {
          const resourceUri = `tmux://command/${result.id}/result`;
          resultText = `Status: pending (timeout of ${timeout ?? 30}s reached)\nCommand: ${result.command}\nCommand ID: ${result.id}\n\nThe command may still be running in the pane. Poll 'get-command-result' with this Command ID, or read resource ${resourceUri}, to retrieve the final output.`;
        } else {
          resultText = formatResult(result);
        }

        return reply(resultText);
      } catch (error) {
        return failure(`Error executing command: ${error}`);
      }
    }
  );

  // Get command result - Tool
  server.registerTool(
    "get-command-result",
    {
      description: "Get the result of an executed command. Results expire 30 minutes after completion is detected. Pending records expire 24 hours after submission or the last status check. Expiry never stops a command.",
      inputSchema: z.object({
        commandId: z.string().describe("ID of the executed command"),
        lines: z.number().int().min(1).optional().describe("Return only this many lines from the end of the output. Default: all of them. The rest is kept, so you can ask again")
      })
    },
    async ({ commandId, lines }) => {
      try {
        // Check and update command status
        const command = await tmux.checkCommandStatus(commandId);

        if (!command) {
          return failure(`Command not found: ${commandId}`);
        }

        return reply(formatResult(command, lines));
      } catch (error) {
        return failure(`Error retrieving command result: ${error}`);
      }
    }
  );

  // Expose tmux session list as a resource
  server.registerResource(
    "Tmux Sessions",
    "tmux://sessions",
    {},
    async () => {
      try {
        const sessions = await tmux.listSessions();
        return {
          contents: [{
            uri: "tmux://sessions",
            text: JSON.stringify(sessions.map(session => ({
              id: session.id,
              name: session.name,
              attached: session.attached,
              windows: session.windows
            })), null, 2)
          }]
        };
      } catch (error) {
        return {
          contents: [{
            uri: "tmux://sessions",
            text: `Error listing tmux sessions: ${error}`
          }]
        };
      }
    }
  );

  // Expose pane content as a resource
  server.registerResource(
    "Tmux Pane Content",
    new ResourceTemplate("tmux://pane/{paneId}", {
      list: async () => {
        try {
          const panes = await tmux.listAllPanes();
          return {
            resources: panes.map(pane => ({
              name: `Pane: ${pane.session} - ${pane.id} - ${pane.title} ${pane.active ? "(active)" : ""}`,
              uri: `tmux://pane/${pane.id}`,
              description: `Content from pane ${pane.id} - ${pane.title} in session ${pane.session}`
            }))
          };
        } catch (error) {
          console.error(`Error listing panes: ${error}`);

          return { resources: [] };
        }
      }
    }),
    {},
    async (uri, { paneId }) => {
      try {
        // Ensure paneId is a string
        const paneIdStr = Array.isArray(paneId) ? paneId[0] : paneId;
        // Default to no colors for resources to maintain clean programmatic access
        const content = await tmux.capturePaneContent(paneIdStr, 200, false);
        return {
          contents: [{
            uri: uri.href,
            text: content || "No content captured"
          }]
        };
      } catch (error) {
        return {
          contents: [{
            uri: uri.href,
            text: `Error capturing pane content: ${error}`
          }]
        };
      }
    }
  );

  // Create dynamic resource for command executions
  server.registerResource(
    "Command Execution Result",
    new ResourceTemplate("tmux://command/{commandId}/result", {
      list: async () => {
        const resources = [];
        for (const id of tmux.getActiveCommandIds()) {
          const command = tmux.getCommand(id);
          if (command) {
            resources.push({
              name: `Command: ${command.command.substring(0, 30)}${command.command.length > 30 ? '...' : ''}`,
              uri: `tmux://command/${id}/result`,
              description: `Execution status: ${command.status}`
            });
          }
        }

        return { resources };
      }
    }),
    {},
    async (uri, { commandId }) => {
      try {
        // Ensure commandId is a string
        const commandIdStr = Array.isArray(commandId) ? commandId[0] : commandId;

        // Check command status
        const command = await tmux.checkCommandStatus(commandIdStr);

        if (!command) {
          return {
            contents: [{
              uri: uri.href,
              text: `Command not found: ${commandIdStr}`
            }]
          };
        }

        return {
          contents: [{
            uri: uri.href,
            text: formatResult(command)
          }]
        };
      } catch (error) {
        return {
          contents: [{
            uri: uri.href,
            text: `Error retrieving command result: ${error}`
          }]
        };
      }
    }
  );

  return server;
}

async function main() {
  try {
    const { values } = parseArgs({
      options: {
        'shell-type': { type: 'string', default: 'bash', short: 's' },
        'ssh': { type: 'string' }
      }
    });

    // Set shell configuration
    tmux.setShellConfig({
      type: values['shell-type'] as string
    });

    if (values.ssh !== undefined) {
      tmux.setSshConnection(values.ssh);
    }

    // Start the MCP server
    serveStdio(createServer);
  } catch (error) {
    console.error("Failed to start MCP server:", error);
    process.exit(1);
  }
}

main().catch(error => {
  console.error("Fatal error:", error);
  process.exit(1);
});
