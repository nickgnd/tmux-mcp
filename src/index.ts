#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import * as tmux from "./tmux.js";

// The SDK can create more than one server for the same connection
function createServer() {
  const server = new McpServer({
    name: "tmux-mcp",
    version: "0.5.0"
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
        return {
          content: [{
            type: "text",
            text: JSON.stringify(sessions, null, 2)
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error listing tmux sessions: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: session ? JSON.stringify(session, null, 2) : `Session not found: ${name}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error finding tmux session: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: JSON.stringify(windows, null, 2)
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error listing windows: ${error}`
          }],
          isError: true
        };
      }
    }
  );

  // List panes in a window - Tool
  server.registerTool(
    "list-panes",
    {
      description: "List panes in a tmux window",
      inputSchema: z.object({
        windowId: z.string().describe("ID of the tmux window")
      })
    },
    async ({ windowId }) => {
      try {
        const panes = await tmux.listPanes(windowId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify(panes, null, 2)
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error listing panes: ${error}`
          }],
          isError: true
        };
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
        lines: z.string().optional().describe("Number of lines to capture"),
        colors: z.boolean().optional().describe("Include color/escape sequences for text and background attributes in output")
      })
    },
    async ({ paneId, lines, colors }) => {
      try {
        // Parse lines parameter if provided
        const linesCount = lines ? parseInt(lines, 10) : undefined;
        const includeColors = colors || false;
        const content = await tmux.capturePaneContent(paneId, linesCount, includeColors);
        return {
          content: [{
            type: "text",
            text: content || "No content captured"
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error capturing pane content: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: session
              ? `Session created: ${JSON.stringify(session, null, 2)}`
              : `Failed to create session: ${name}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error creating session: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: window
              ? `Window created: ${JSON.stringify(window, null, 2)}`
              : `Failed to create window: ${name}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error creating window: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: `Session ${sessionId} has been killed`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error killing session: ${error}`
          }],
          isError: true
        };
      }
    }
  );

  // Kill window - Tool
  server.registerTool(
    "kill-window",
    {
      description: "Kill a tmux window by ID or exact name",
      inputSchema: z.object({
        windowId: z.string().describe("ID (e.g. @1) or exact name of the tmux window to kill. If more than one window has the name, use the ID or 'session:window'")
      })
    },
    async ({ windowId }) => {
      try {
        await tmux.killWindow(windowId);
        return {
          content: [{
            type: "text",
            text: `Window ${windowId} has been killed`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error killing window: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: `Pane ${paneId} has been killed`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error killing pane: ${error}`
          }],
          isError: true
        };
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
        return {
          content: [{
            type: "text",
            text: newPane
              ? `Pane split successfully. New pane: ${JSON.stringify(newPane, null, 2)}`
              : `Failed to split pane ${paneId}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error splitting pane: ${error}`
          }],
          isError: true
        };
      }
    }
  );

  // Send keys to a pane - Tool
  server.registerTool(
    "send-keys",
    {
      description: "Send raw key presses to a tmux pane without running a command or pressing Enter. Use this for terminal control: interrupt a running process with `C-c`, send EOF with `C-d`, suspend with `C-z`, clear the current line with `C-u`, leave an editor mode with `Escape`, or navigate a TUI with arrow keys. Keys are sent in order, so `[\"C-c\", \"C-c\"]` presses Ctrl-C twice. Unlike `execute-command`, the input is validated as key names, so a wrong name is reported as an error instead of being typed into the pane as text.",
      inputSchema: z.object({
        paneId: z.string().describe("ID of the tmux pane"),
        keys: z.array(z.string()).min(1).describe("Keys to press, in order. Each is a single character (e.g. \"q\"), a named key (Up, Down, Left, Right, Enter, Escape, Space, Tab, BSpace, BTab, Delete, Insert, Home, End, PageUp, PageDown, F1-F12), or either of those with C- (ctrl), M- (alt) or S- (shift) modifiers, e.g. \"C-c\", \"M-x\", \"S-Up\".")
      })
    },
    async ({ paneId, keys }) => {
      try {
        await tmux.sendKeys(paneId, keys);
        return {
          content: [{
            type: "text",
            text: `Sent ${keys.length === 1 ? "key" : "keys"} to pane ${paneId}: ${keys.join(" ")}\n\nUse 'capture-pane' to see the result.`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error sending keys: ${error instanceof Error ? error.message : error}`
          }],
          isError: true
        };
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
        noEnter: z.boolean().optional().describe("Send keystrokes without pressing Enter. For TUI navigation in apps like btop, vim, less. Supports special keys (Up, Down, Escape, Tab, etc.), modifiers (C-c, M-x, S-Up) and strings (sent char-by-char for proper filtering). Automatically applies rawMode. Use capture-pane after to see results.")
      })
    },
    async ({ paneId, command, rawMode, noEnter }) => {
      try {
        if (rawMode || noEnter) {
          await tmux.sendInput(paneId, command, noEnter);
          const modeText = noEnter ? "Keys sent without Enter" : "Interactive command started (rawMode)";
          return {
            content: [{
              type: "text",
              text: `${modeText}.\n\nStatus tracking is disabled.\nUse 'capture-pane' with paneId '${paneId}' to verify the command outcome.`
            }]
          };
        }

        const commandId = await tmux.executeCommand(paneId, command);

        // Create the resource URI for this command's results
        const resourceUri = `tmux://command/${commandId}/result`;

        return {
          content: [{
            type: "text",
            text: `Command execution started.\n\nTo get results, use 'get-command-result' with Command ID ${commandId}, or read resource: ${resourceUri}\n\nStatus will change from 'pending' to 'completed' or 'error' when finished.`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error executing command: ${error}`
          }],
          isError: true
        };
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
        pollInterval: z.number().min(50).max(5000).optional().describe("Polling interval in milliseconds while waiting. Default: 500. No check starts after the timeout. Lower values give faster response but more tmux calls.")
      })
    },
    async ({ paneId, command, timeout, pollInterval }, ctx) => {
      try {
        const timeoutMs = (timeout ?? 30) * 1000;
        const pollMs = pollInterval ?? 500;

        const result = await tmux.executeCommandAndWait(paneId, command, timeoutMs, pollMs, ctx.mcpReq.signal);

        let resultText: string;
        if (result.status === 'pending' && result.result) {
          resultText = `Status: pending\nCommand: ${result.command}\nCommand ID: ${result.id}\n\n${result.result}`;
        } else if (result.status === 'pending') {
          const resourceUri = `tmux://command/${result.id}/result`;
          resultText = `Status: pending (timeout of ${timeout ?? 30}s reached)\nCommand: ${result.command}\nCommand ID: ${result.id}\n\nThe command may still be running in the pane. Poll 'get-command-result' with this Command ID, or read resource ${resourceUri}, to retrieve the final output.`;
        } else {
          resultText = `Status: ${result.status}\nExit code: ${result.exitCode}\nCommand: ${result.command}\n\n--- Output ---\n${result.result ?? ''}`;
        }

        return {
          content: [{
            type: "text",
            text: resultText
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error executing command: ${error}`
          }],
          isError: true
        };
      }
    }
  );

  // Get command result - Tool
  server.registerTool(
    "get-command-result",
    {
      description: "Get the result of an executed command. Results expire 30 minutes after completion is detected. Pending records expire 24 hours after submission or the last status check. Expiry never stops a command.",
      inputSchema: z.object({
        commandId: z.string().describe("ID of the executed command")
      })
    },
    async ({ commandId }) => {
      try {
        // Check and update command status
        const command = await tmux.checkCommandStatus(commandId);

        if (!command) {
          return {
            content: [{
              type: "text",
              text: `Command not found: ${commandId}`
            }],
            isError: true
          };
        }

        // Format the response based on command status
        let resultText;
        if (command.status === 'pending') {
          if (command.result) {
            resultText = `Status: ${command.status}\nCommand: ${command.command}\n\n--- Message ---\n${command.result}`;
          } else {
            resultText = `Command still executing...\nStarted: ${command.startTime.toISOString()}\nCommand: ${command.command}`;
          }
        } else {
          resultText = `Status: ${command.status}\nExit code: ${command.exitCode}\nCommand: ${command.command}\n\n--- Output ---\n${command.result}`;
        }

        return {
          content: [{
            type: "text",
            text: resultText
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: "text",
            text: `Error retrieving command result: ${error}`
          }],
          isError: true
        };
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
          // Get all sessions
          const sessions = await tmux.listSessions();
          const paneResources = [];

          // For each session, get all windows
          for (const session of sessions) {
            const windows = await tmux.listWindows(session.id);

            // For each window, get all panes
            for (const window of windows) {
              const panes = await tmux.listPanes(window.id);

              // For each pane, create a resource with descriptive name
              for (const pane of panes) {
                paneResources.push({
                  name: `Pane: ${session.name} - ${pane.id} - ${pane.title} ${pane.active ? "(active)" : ""}`,
                  uri: `tmux://pane/${pane.id}`,
                  description: `Content from pane ${pane.id} - ${pane.title} in session ${session.name}`
                });
              }
            }
          }

          return {
            resources: paneResources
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

        // Format the response based on command status
        let resultText;
        if (command.status === 'pending') {
          if (command.result) {
            resultText = `Status: ${command.status}\nCommand: ${command.command}\n\n--- Message ---\n${command.result}`;
          } else {
            resultText = `Command still executing...\nStarted: ${command.startTime.toISOString()}\nCommand: ${command.command}`;
          }
        } else {
          resultText = `Status: ${command.status}\nExit code: ${command.exitCode}\nCommand: ${command.command}\n\n--- Output ---\n${command.result}`;
        }

        return {
          contents: [{
            uri: uri.href,
            text: resultText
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
