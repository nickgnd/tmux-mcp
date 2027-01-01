# Tmux MCP Server

Model Context Protocol server that enables AI assistants to interact with and view tmux session content. This integration allows AI assistants to read from, control, and observe your terminal sessions.

## Features

- List and search tmux sessions
- View and navigate tmux windows and panes
- Capture and expose terminal content from any pane
- Execute commands in tmux panes and retrieve results (use it at your own risk ⚠️)
- Create new tmux sessions and windows
- Split panes horizontally or vertically with customizable sizes
- Kill tmux sessions, windows, and panes
- Send raw key presses to a pane, e.g. `C-c` to interrupt a running process

Check out this short video to get excited!

</br>

[![youtube video](http://i.ytimg.com/vi/3W0pqRF1RS0/hqdefault.jpg)](https://www.youtube.com/watch?v=3W0pqRF1RS0)

## Security

**Access to this server is access to your terminal.** The assistant can read every pane, including secrets shown there,
and run any command as you. This is not limited to `execute-command`: `send-keys` can press `Enter` too. With `--ssh`,
the same is true for the remote machine.

Keeping commands out of the [shell history](#shell-history) does not hide them. They stay visible in the pane and its
scrollback, and the MCP client sees everything the assistant sends and reads.

## Prerequisites

- Node.js 20 or newer
- tmux installed and running

## Usage

### Claude Code

```sh
claude mcp add tmux -- npx -y tmux-mcp
```

### Codex

```sh
codex mcp add tmux -- npx -y tmux-mcp
```

### Gemini CLI

```sh
gemini mcp add tmux npx -y tmux-mcp
```

### Claude Desktop

Add this MCP server to your Claude Desktop configuration:

```json
"mcpServers": {
  "tmux": {
    "command": "npx",
    "args": ["-y", "tmux-mcp"]
  }
}
```

### MCP server options

You can optionally specify the command line shell you are using, if unspecified it defaults to `bash`. Pass `--shell-type` to the command:

```sh
claude mcp add tmux -- npx -y tmux-mcp --shell-type=zsh
```

Or in the Claude Desktop JSON config:

```json
"mcpServers": {
  "tmux": {
    "command": "npx",
    "args": ["-y", "tmux-mcp", "--shell-type=fish"]
  }
}
```

The MCP server needs to know the shell only when executing commands, to properly read its exit status. It accepts `bash`,
`zsh` and `fish`, and does not start with any other value. For a shell like `sh`, use `bash`.

### Shell history

Commands start with a space, so the shell can keep them out of its history. fish does it by default, and so does bash on
Ubuntu and Debian. For the others, add this to your shell configuration:

- bash: `HISTCONTROL=ignorespace` in `~/.bashrc`
- zsh: `setopt HIST_IGNORE_SPACE` in `~/.zshrc`

### Remote machines over SSH

Use `--ssh` to work with the tmux of another machine:

```json
"mcpServers": {
  "tmux-remote": {
    "command": "npx",
    "args": ["-y", "tmux-mcp", "--ssh=user@host", "--shell-type=bash"]
  }
}
```

- `ssh user@host` must log in without asking anything, for example with an SSH key. Connect once by hand first, to accept the host.
- `ssh user@host true` must print nothing. Text printed by files like `~/.bashrc` would be read as tmux output.
- `--shell-type` is the shell on the remote machine. The remote user must log in with bash, zsh, fish or sh. csh and tcsh are not safe to use.
- Each server connects to one machine. Add one server for each machine you need.

You can add SSH options after the host, for example `--ssh="user@host -p 2222 -i ~/.ssh/my_key"`. Options cannot
contain spaces. For anything more, use a host from your `~/.ssh/config`.

**Make it faster.** Every tmux command opens a new SSH connection. To share one, add this to your `~/.ssh/config`:

```
Host my-server
  HostName example.com
  User me
  ControlMaster auto
  ControlPath ~/.ssh/control-%C
  ControlPersist 10m
  ServerAliveInterval 5
  ServerAliveCountMax 2
```

Then use `--ssh=my-server`.

**Warning:** Do not use `-M` with `--ssh`. It forces master mode, so a timeout or cancellation can disconnect other SSH
sessions sharing the connection. Use `ControlMaster=auto` instead.

**To use a [separate tmux server](#separate-tmux-server) on the remote machine,** set `TMUX_TMPDIR` there, in the same
files as below: a variable of your own machine does not reach it. This is not only for tmux-mcp: it changes every login
of that remote user, also yours. To keep your own tmux there as it is, use another remote user.

**If the remote machine does not find `tmux`,** add its folder to the `PATH` in a file that the shell also reads for
SSH commands: at the top of `~/.bashrc` for bash, `~/.zshenv` for zsh, `~/.config/fish/config.fish` for fish.

SSH is tested with Linux as the remote machine.

### Separate tmux server

By default, the assistant sees all your tmux sessions. To give it a tmux server of its own, create a private folder with
`mkdir -m 700 ~/tmux-agents`, and use its full path, without commas: tmux cuts it at a comma, and `stdin` fails.

```json
"mcpServers": {
  "tmux": {
    "command": "env",
    "args": ["-u", "TMUX", "-u", "TMUX_PANE", "TMUX_TMPDIR=/home/me/tmux-agents", "npx", "-y", "tmux-mcp"]
  }
}
```

To watch it: `env -u TMUX TMUX_TMPDIR=/home/me/tmux-agents tmux attach`.

- **The folder must exist.** If it does not, or if `TMUX` is still set, tmux uses your normal server without any
  warning. Check with `list-sessions`: your own sessions must not be there. An error is normal until the first session
  is created.
- **This is not a sandbox.** It only avoids mistakes. The assistant still runs commands as you, and can reach your files
  and your normal tmux server from there.

### Running in Docker

A `Dockerfile` is included, mainly so the server can be built and inspected in a
self-contained environment:

```sh
docker build -t tmux-mcp .
```

```json
"mcpServers": {
  "tmux": {
    "command": "docker",
    "args": ["run", "--rm", "-i", "tmux-mcp"]
  }
}
```

Note what this does and does not give you: the container runs its own tmux, so the server
sees the sessions **inside the container**, not the ones on your machine. That is useful as
a sandbox for letting an assistant run commands, but it is not the way to observe your own
terminal — for that, run the server directly with `npx` as above.

The `-i` flag is required: the server speaks JSON-RPC over stdin/stdout.

## Available Resources

- `tmux://sessions` - List all tmux sessions
- `tmux://pane/{paneId}` - View content of a specific tmux pane
- `tmux://command/{commandId}/result` - Results from executed commands

Results expire 30 minutes after completion is detected. Pending records expire 24 hours after submission or the last
status check. Expiry never stops a command. Input sent with `rawMode` or `noEnter` has no result: use `capture-pane`.

## Available Tools

- `list-sessions` - List all active tmux sessions
- `find-session` - Find a tmux session by name
- `get-current-session` - Get the tmux session, window and pane where the server runs. It has an answer only when your MCP
  client runs inside tmux and passes `TMUX` and `TMUX_PANE` to the server, as Claude Code does
- `list-windows` - List windows in a tmux session
- `list-panes` - List panes in a tmux window, or in every session, with their program, size and state
- `capture-pane` - Capture content from a tmux pane
- `create-session` - Create a new tmux session
- `create-window` - Create a new window in a tmux session
- `rename-window` - Rename a tmux window
- `split-pane` - Split a tmux pane horizontally or vertically with optional size
- `kill-session` - Kill a tmux session by ID or exact name
- `kill-window` - Kill a tmux window by ID, exact name or `session:window`
- `kill-pane` - Kill a tmux pane by ID
- `send-keys` - Send raw key presses to a tmux pane (e.g. `C-c` to interrupt, `Escape`, arrow keys)
- `execute-command` - Execute a command in a tmux pane
- `execute-command-wait` - Execute a command and wait for its result in a single call
- `get-command-result` - Get the result of an executed command, or only its last `lines`

`list-panes` lists the panes of one window, or of every session when `windowId` is missing. A window linked in more than
one place, also twice in the same session, is then listed once for each link. If `synchronized` is true, keys sent to
that pane can also reach the other synchronized panes of its window. `command` is the program in the foreground at that
moment: a shell there does not mean that it is ready for input. It is null if the pane is dead, or if the name is not
available or looks like an assignment (`NAME=value`), which could contain a password.

`capture-pane` returns the visible pane plus the `lines` of history above it. `lines` must be a whole number from 0, for
only the visible pane, to 2147483648: other values return an error. If it is empty or missing, the default is 200.

With `stdin`, `execute-command` and `execute-command-wait` pass a long text to the command without typing it, for example a
prompt for `claude -p`. The text can be up to about 5 MB, and must reach tmux in 30 seconds. It goes through a tmux buffer,
which is deleted when the command starts. If the shell in the pane cannot reach that tmux, for example inside another SSH
session or a container, the command does not run: its exit code is 1, or 127 when tmux is not installed there. The buffer
can stay in tmux then, when the command never starts, for example after `C-c`, or when the text arrives too late: see
`tmux list-buffers`.

**Privacy:** Programs with access to the same tmux server can read the buffer. On tmux 3.3a, pasting in any pane can
paste the pending `stdin` text instead of your last copy. If the command never starts, find the buffer with
`tmux list-buffers` and remove it with `tmux delete-buffer -b <name>`.

With `noEnter`, `execute-command` sends text one character at a time, because apps like btop can ignore characters that
arrive together. Fast typing can still lose some of them. Over SSH each character is a round trip, so long text is slow.
For both `noEnter` and `send-keys`, the server stops sending keys when it receives a cancellation or detects a disconnect.
A key already sent may still arrive. If the client just stops waiting, typing can continue. A failure or cancellation can
leave partial input in the pane. Check `capture-pane` before retrying. Text left at a shell prompt runs together with the
next command: clear it with `C-u` first.

In a pane in copy mode, for example because you scrolled up, the first keys go to copy mode and not to the program.
`list-panes` shows the `mode` of each pane.

Send writes to the same pane one at a time. While the server loads `stdin` or sends keys, it rejects other writes to
that pane without sending them. Waiting for a result does not block input. Each write fails if tmux or SSH does not
answer for 30 seconds, but its input may still arrive later. This covers calls to one server that use the pane ID, not
other servers, names used instead of the ID, or what you type yourself.

The kill tools do not guess the target. tmux also accepts the start of a name, patterns, window numbers and empty targets,
so `prod` could kill `production`. They accept only:

- an ID as tmux writes it, like `$1`, `@1` or `%1`. `@01` is an error.
- the exact name of a session or window.
- `session:window` for a window, with the exact names or the session ID. The first colon separates the session. If one of
  the names has a colon, use the session ID, as in `$1:a:b`, or just the ID of the window.

Names that look like an ID, such as `@1`, are not accepted, also in `session:window`: use the real ID. If more than one
window matches, nothing is killed. `rename-window` follows the same rules.

