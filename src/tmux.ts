import { execFile as execFileCallback } from "child_process";
import { promisify } from "util";
import { randomUUID } from "crypto";
import { setTimeout as sleep } from "timers/promises";

const execFile = promisify(execFileCallback);

// Basic interfaces for tmux objects
export interface TmuxSession {
  id: string;
  name: string;
  attached: boolean;
  windows: number;
}

export interface TmuxWindow {
  id: string;
  name: string;
  active: boolean;
  sessionId: string;
}

export interface TmuxPane {
  id: string;
  windowId: string;
  active: boolean;
  title: string;
}

export interface CommandExecution {
  id: string;
  submission: number;
  hasStdin: boolean;
  expiry?: NodeJS.Timeout;
  paneId: string;
  command: string;
  status: 'pending' | 'completed' | 'error';
  startTime: Date;
  result?: string;
  // The first line of the result is a warning of ours
  missingStart?: boolean;
  exitCode?: number;
}

export type ShellType = 'bash' | 'zsh' | 'fish';

const shellTypes: ShellType[] = ['bash', 'zsh', 'fish'];

let shellConfig: { type: ShellType } = { type: 'bash' };

export function setShellConfig(config: { type: string }): void {
  const type = shellTypes.find(shell => shell === config.type);
  if (!type) throw new Error(`Unknown shell "${config.type}". Use bash, zsh or fish`);
  shellConfig = { type };
}

let sshArgs: string[] | undefined;

export function setSshConnection(connection: string): void {
  sshArgs = connection.trim().split(/\s+/);
}

/**
 * Execute a tmux command and return the result.
 * Uses execFile to pass arguments directly without shell interpretation,
 * preventing command injection.
 * Without -u, tmux replaces accents and symbols with _ when no language is set.
 */
export async function executeTmux(args: string[], signal?: AbortSignal, stdin?: string): Promise<string> {
  try {
    const tmuxArgs = ['-u', ...args.map(escapeTrailingSemicolon)];
    // An abortable read can use an existing SSH connection but must not own it. ssh uses the first value it finds.
    const sharing = signal ? ['-o', 'ControlMaster=no'] : [];
    const running = sshArgs
      ? execFile('ssh', [...sharing, ...sshArgs, ...sshDefaults, ['tmux', ...tmuxArgs.map(quoteForShell)].join(' ')], { signal })
      : execFile('tmux', tmuxArgs, { signal });
    if (stdin !== undefined) {
      // The error of the command says more than a broken pipe
      running.child.stdin?.on('error', () => {}).end(stdin);
    }
    const { stdout } = await running;
    // The space at the start of a pane is part of its content
    return args[0] === 'capture-pane' ? stdout.trimEnd() : stdout.trim();
  } catch (error: any) {
    throw new Error(`Failed to execute tmux command: ${error.stderr || error.message}`, { cause: error });
  }
}

// Fail instead of waiting for a password, for a host that does not answer or for a frozen connection.
// ssh uses the first value it finds, so the options of the user win.
const sshDefaults = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2'];

// Backslashes are quoted too, because fish reads them inside quotes
function quoteForShell(arg: string): string {
  return `'${arg.replace(/['\\]/g, char => `'\\${char}'`)}'`;
}

// tmux reads a trailing `;` in an argument as a command separator
function escapeTrailingSemicolon(arg: string): string {
  return arg.replace(/;$/, '\\;');
}

// tmux expands formats in new names, and `#(command)` runs a shell command
function escapeFormat(name: string): string {
  return name.replaceAll('#', '##');
}

/**
 * List all tmux sessions
 */
export async function listSessions(): Promise<TmuxSession[]> {
  const format = "#{session_id}:#{?session_attached,1,0}:#{session_windows}:#{session_name}";
  const output = await executeTmux(['list-sessions', '-F', format]);

  if (!output) return [];

  return output.split('\n').map(line => {
    const [id, attached, windows, ...name] = line.split(':');
    return {
      id,
      name: name.join(':'),
      attached: attached === '1',
      windows: parseInt(windows, 10)
    };
  });
}

/**
 * Find a session by name
 */
export async function findSessionByName(name: string): Promise<TmuxSession | null> {
  const sessions = await listSessions();
  return sessions.find(session => session.name === name) || null;
}

/**
 * Get the session, window and pane where this server runs, or null outside tmux.
 * TMUX has a session ID too, but it stays the same when the window moves to another session.
 */
export async function getCurrentSession(): Promise<(TmuxSession & { windowId: string; paneId: string }) | null> {
  const { TMUX, TMUX_PANE: paneId } = process.env;
  if (!TMUX || !paneId || sshArgs) return null;

  const format = "#{session_id}\t#{?session_attached,1,0}\t#{session_windows}\t#{session_name}\t#{pid}\t#{window_id}";
  const output = await executeTmux(['display-message', '-p', '-t', paneId, format]);
  const [id, attached, windows, name, pid, windowId] = output.split('\t');
  // The pane can be closed, or belong to a newer tmux server: TMUX is "socket,pid,session"
  if (!windowId || pid !== TMUX.split(',').at(-2)) return null;
  return { id, name, attached: attached === '1', windows: parseInt(windows, 10), windowId, paneId };
}

/**
 * List windows in a session
 */
export async function listWindows(sessionId: string): Promise<TmuxWindow[]> {
  const format = "#{window_id}:#{?window_active,1,0}:#{window_name}";
  const output = await executeTmux(['list-windows', '-t', sessionId, '-F', format]);

  if (!output) return [];

  return output.split('\n').map(line => {
    const [id, active, ...name] = line.split(':');
    return {
      id,
      name: name.join(':'),
      active: active === '1',
      sessionId
    };
  });
}

export interface TmuxPaneDetails extends TmuxPane {
  command: string | null;
  width: number;
  height: number;
  mode: string | null;
  synchronized: boolean;
  dead: boolean;
}

// A program can have a tab or a new line in its name, which would mix up the fields and the panes. tmux refuses them
// in titles, and the title is last because it can be empty.
const paneFields = [
  '#{pane_id}', '#{window_id}', '#{?pane_active,1,0}',
  // For a dead pane, tmux gives the command that started it, which can contain a password
  '#{?pane_dead,,#{s/[\t\n]/ /:pane_current_command}}',
  '#{pane_width}', '#{pane_height}', '#{pane_mode}', '#{?pane_synchronized,1,0}', '#{?pane_dead,1,0}', '#{pane_title}'
];

function parsePane([id, windowId, active, command, width, height, mode, synchronized, dead, title = '']: string[]): TmuxPaneDetails {
  return {
    id,
    windowId,
    title,
    active: active === '1',
    // Without a program name, tmux gives the start command, which can be PASSWORD=...
    command: command && !command.includes('=') ? command : null,
    width: parseInt(width, 10),
    height: parseInt(height, 10),
    mode: mode || null,
    synchronized: synchronized === '1',
    dead: dead === '1'
  };
}

/**
 * List panes in a window
 */
export async function listPanes(windowId: string): Promise<TmuxPaneDetails[]> {
  const output = await executeTmux(['list-panes', '-t', windowId, '-F', paneFields.join('\t')]);
  if (!output) return [];

  return output.split('\n').map(line => ({ ...parsePane(line.split('\t')), windowId }));
}

/**
 * List the panes of every session. The panes of a linked window are listed once for each link.
 */
export async function listAllPanes(): Promise<(TmuxPaneDetails & { sessionId: string; session: string })[]> {
  const fields = ['#{session_id}', '#{session_name}', ...paneFields];
  const output = await executeTmux(['list-panes', '-a', '-F', fields.join('\t')]);
  if (!output) return [];

  return output.split('\n').map(line => {
    const [sessionId, session, ...pane] = line.split('\t');
    return { ...parsePane(pane), sessionId, session };
  });
}

/**
 * Capture content from a specific pane, by default the latest 200 lines.
 */
export async function capturePaneContent(paneId: string, lines: number = 200, includeColors: boolean = false, joinWrappedLines: boolean = false, signal?: AbortSignal): Promise<string> {
  const args = ['capture-pane', '-p'];
  if (includeColors) args.push('-e');
  if (joinWrappedLines) args.push('-J');
  args.push('-t', paneId, '-S', `-${lines}`, '-E', '-');
  return executeTmux(args, signal);
}

/**
 * Create a new tmux session
 */
export async function createSession(name: string): Promise<TmuxSession | null> {
  const sessionId = await executeTmux(['new-session', '-d', '-P', '-F', '#{session_id}', '-s', escapeFormat(name)]);
  const sessions = await listSessions();
  return sessions.find(session => session.id === sessionId) || null;
}

/**
 * Create a new window in a session
 */
export async function createWindow(sessionId: string, name: string): Promise<TmuxWindow | null> {
  const windowId = await executeTmux(['new-window', '-P', '-F', '#{window_id}', '-t', sessionId, '-n', escapeFormat(name)]);
  const windows = await listWindows(sessionId);
  return windows.find(window => window.id === windowId) || null;
}

// tmux also accepts the start of a name, patterns, symbols and empty targets, some of them even after =.
// Only its IDs are always exact, so names are compared here and tmux gets an ID.
const idPrefix = { session: '$', window: '@', pane: '%' };

// tmux reads @01 as @1, so only IDs as tmux writes them are accepted, and nothing that looks like an ID is a name
const looksLikeId = (target: string) => /^[$@%]\d+$/.test(target);

function isId(type: keyof typeof idPrefix, target: string): boolean {
  if (!looksLikeId(target)) return false;
  if (target[0] !== idPrefix[type] || /^.0\d/.test(target)) throw new Error(`"${target}" is not a ${type} ID`);
  return true;
}

async function findSessionId(target: string): Promise<string> {
  if (!target) throw new Error('The session to kill is empty');
  if (isId('session', target)) return target;

  // The ID at the end keeps the spaces of the name before it
  const output = await executeTmux(['list-sessions', '-F', '#{session_id}\t#{session_name}\t#{session_id}']);
  const session = output.split('\n').map(line => line.split('\t')).find(([, name]) => name === target);
  if (!session) throw new Error(`No session has the exact name "${target}"`);
  return session[0];
}

async function findWindowId(target: string): Promise<string> {
  if (isId('window', target)) return target;

  // The first colon separates the session. Both names can have colons, so with more than one only a session ID is clear.
  const colon = target.indexOf(':');
  const session = target.slice(0, Math.max(colon, 0));
  const name = target.slice(colon + 1);
  if (!name || colon === 0) throw new Error(`"${target}" has an empty name`);
  const isSessionId = isId('session', session);
  if (looksLikeId(name)) throw new Error(`"${name}" is not a window name. Use the ID of the window alone`);
  if (name.includes(':') && !isSessionId) throw new Error(`"${target}" is not clear. Use the ID of the window, or of the session before the first colon`);

  const output = await executeTmux(['list-windows', '-a', '-F', '#{session_id}\t#{session_name}\t#{window_name}\t#{window_id}']);

  // A window can be in more than one session
  const matches = new Set<string>();
  // Windows with the whole target as their name: never the match, but a conflict
  const literalMatches = new Set<string>();
  for (const line of output.split('\n')) {
    const [sessionId, sessionName, ...rest] = line.split('\t');
    const windowId = rest.pop() ?? '';
    // Old versions of tmux allow tabs in the names of windows
    const window = rest.join('\t');
    if (!/^@\d+$/.test(windowId)) continue;

    if (window === target) literalMatches.add(windowId);
    if (window === name && (colon < 0 || session === (isSessionId ? sessionId : sessionName))) matches.add(windowId);
  }

  if (matches.size === 0) throw new Error(`No window matches "${target}". Use its ID, its exact name or session:window`);

  const ids = [...new Set([...matches, ...literalMatches])];
  if (ids.length > 1) throw new Error(`More than one window matches "${target}". Use an ID: ${ids.join(', ')}`);
  return ids[0];
}

/**
 * Rename a tmux window by ID, exact name or session:window
 */
export async function renameWindow(window: string, name: string): Promise<void> {
  await executeTmux(['rename-window', '-t', await findWindowId(window), '--', escapeFormat(name)]);
}

/**
 * Kill a tmux session by ID or exact name
 */
export async function killSession(session: string): Promise<void> {
  await executeTmux(['kill-session', '-t', await findSessionId(session)]);
}

/**
 * Kill a tmux window by ID, exact name or session:window
 */
export async function killWindow(window: string): Promise<void> {
  await executeTmux(['kill-window', '-t', await findWindowId(window)]);
}

/**
 * Kill a tmux pane by ID
 */
export async function killPane(paneId: string): Promise<void> {
  if (!isId('pane', paneId)) throw new Error(`"${paneId}" is not a pane ID, for example %1`);
  await executeTmux(['kill-pane', '-t', paneId]);
}

/**
 * Split a tmux pane horizontally or vertically
 */
export async function splitPane(
  targetPaneId: string,
  direction: 'horizontal' | 'vertical' = 'vertical',
  size?: number
): Promise<TmuxPane | null> {
  // Build the split-window args
  const args = ['split-window', '-P', '-F', '#{pane_id}', direction === 'horizontal' ? '-h' : '-v', '-t', targetPaneId];

  // Add size if specified (as percentage)
  if (size !== undefined && size > 0 && size < 100) {
    args.push('-l', `${size}%`);
  }

  const paneId = await executeTmux(args);
  // Read afterwards, because a hook can change the new pane, or close it
  const format = '#{pane_id}\t#{window_id}\t#{?pane_active,1,0}\t#{pane_title}';
  const [id, windowId, active, title = ''] = (await executeTmux(['display-message', '-p', '-t', paneId, format])).split('\t');
  return id === paneId ? { id, windowId, title, active: active === '1' } : null;
}

// Map to track ongoing command executions
const activeCommands = new Map<string, CommandExecution>();

const finishedLifetimeMs = 30 * 60 * 1000;
const pendingLifetimeMs = 24 * 60 * 60 * 1000;

function expireIn(command: CommandExecution, ms: number): void {
  clearTimeout(command.expiry);
  command.expiry = setTimeout(() => activeCommands.delete(command.id), ms).unref();
}

// The markers have the number of the command, so later commands are recognized even when they are no longer tracked
const markerPrefix = randomUUID().slice(0, 8);
let submissions = 0;

const startMarker = (submission: number) => `TMUX_MCP_START_${markerPrefix}_${submission}_`;
const endMarker = (submission: number) => `TMUX_MCP_DONE_${markerPrefix}_${submission}_`;

// Commands sent while another one is running are printed by the terminal inside its output
const typedCommands = new RegExp(` ?echo "TMUX_MCP_START_${markerPrefix}_(\\d+)_"; [\\s\\S]*?; echo "TMUX_MCP_DONE_${markerPrefix}_\\d+_\\$(\\?|status)\\."\\n?`, 'g');

const busyPanes = new Set<string>();

// Two calls that write to the same pane at once would mix their keys, and an Enter could run half a line
async function writeToPane<T>(paneId: string, write: () => Promise<T>): Promise<T> {
  // tmux reads %01 as %1
  const key = paneId.replace(/^%0+(?=\d)/, '%');
  if (busyPanes.has(key)) {
    throw new Error(`Another call is still typing in pane ${paneId}, so this input was NOT sent. Check the pane before retrying`);
  }
  busyPanes.add(key);
  try {
    return await write();
  } finally {
    busyPanes.delete(key);
  }
}

const maybeSent = 'The input may have been sent anyway. Check the pane before retrying';

// One tmux call that types in a pane. After 30 seconds it frees the pane, without stopping ssh: other sessions may share it.
async function typeInPane(paneId: string, ...keys: string[]): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`tmux did not answer in 30 seconds. ${maybeSent}`)), 30 * 1000);
  });
  try {
    await Promise.race([executeTmux(['send-keys', '-t', paneId, ...keys]), limit]);
  } catch (error: any) {
    // ssh ends with 255 when the connection fails, before or after the input arrived
    throw error.cause?.code === 255 ? new Error(`${error.message.trim()}\n${maybeSent}`) : error;
  } finally {
    clearTimeout(timer);
  }
}

// Send input to a tmux pane, without tracking it
export async function sendInput(paneId: string, input: string, noEnter?: boolean, signal?: AbortSignal): Promise<void> {
  await writeToPane(paneId, async () => {
    if (noEnter) {
      // Use a separate tmux call per character, as in sendKeys. Over SSH, each one is a round trip.
      for (const key of isTmuxKey(input) ? [input] : input) {
        signal?.throwIfAborted();
        await typeInPane(paneId, key);
      }
    } else {
      await typeInPane(paneId, '--', input, 'Enter');
    }
  });
}

// Execute a command in a tmux pane and track its execution
export async function executeCommand(paneId: string, command: string, signal: AbortSignal, stdin?: string): Promise<string> {
  // Loading stdin is part of the write: keys typed in the meantime would run together with the command
  return writeToPane(paneId, () => submitCommand(paneId, command, signal, stdin));
}

async function submitCommand(paneId: string, command: string, signal: AbortSignal, stdin?: string): Promise<string> {
  if (stdin === undefined) return sendCommand(paneId, command);

  // A tmux buffer takes a long text to the command, also on a remote machine
  const buffer = `tmux-mcp-${randomUUID()}`;
  const loading = AbortSignal.timeout(30 * 1000);
  const deleteBuffer = () => executeTmux(['delete-buffer', '-b', buffer], AbortSignal.timeout(5000)).catch(() => {});
  try {
    await executeTmux(['load-buffer', '-b', buffer, '-'], loading, stdin);
    signal.throwIfAborted();
  } catch (error: any) {
    await deleteBuffer();
    throw new Error(`The command was NOT sent, because its stdin did not reach tmux${loading.aborted ? ' in 30 seconds' : ''}. ${error.message}`);
  }

  // The first show-buffer stops here when the pane cannot reach tmux: the command would run without its text
  const show = `command tmux show-buffer -b ${buffer}`;
  try {
    return await sendCommand(paneId, command, `${show} >/dev/null && ${show} \\; delete-buffer -b ${buffer} 2>/dev/null | `);
  } catch (error: any) {
    // A command that may have been sent still needs its text
    if (!error.message.includes(maybeSent)) await deleteBuffer();
    throw error;
  }
}

async function sendCommand(paneId: string, command: string, input = ''): Promise<string> {
  const submission = ++submissions;
  const exitCode = shellConfig.type === 'fish' ? '$status' : '$?';
  // The first space keeps the command out of the shell history.
  // eval keeps the end of the command, for example a comment, away from the end marker.
  // After a pipe, C-c in some versions of zsh stops only one step of the command. ( ) stops all of it, but fish has none.
  const evalCommand = `eval ${quoteForShell(command)}`;
  const run = input && shellConfig.type !== 'fish' ? `(${evalCommand})` : evalCommand;
  const fullCommand = ` echo "${startMarker(submission)}"; ${input}${run}; echo "${endMarker(submission)}${exitCode}."`;

  const execution: CommandExecution = {
    id: randomUUID(),
    submission,
    hasStdin: input !== '',
    paneId,
    command,
    status: 'pending',
    startTime: new Date()
  };
  activeCommands.set(execution.id, execution);
  expireIn(execution, pendingLifetimeMs);

  try {
    await typeInPane(paneId, '--', fullCommand, 'Enter');
  } catch (error) {
    clearTimeout(execution.expiry);
    activeCommands.delete(execution.id);
    throw error;
  }

  return execution.id;
}

// The typed start marker is followed by a quote, the printed one is not. Without ^, a missing marker is slow to search.
function afterStart(submission: number, content: string): string | undefined {
  const start = content.match(new RegExp(`^[\\s\\S]*${startMarker(submission)}(?!").*\\n`));
  return start ? content.slice(start[0].length) : undefined;
}

async function isShellInForeground(paneId: string, signal?: AbortSignal): Promise<boolean> {
  const command = await executeTmux(['display-message', '-p', '-t', paneId, '#{pane_current_command}'], signal);
  return ['sh', 'bash', 'zsh', 'fish'].includes(command);
}

const isFinished = (command: CommandExecution) => command.status !== 'pending';

export async function checkCommandStatus(commandId: string, signal?: AbortSignal): Promise<CommandExecution | null> {
  const command = activeCommands.get(commandId);
  if (!command) return null;

  if (isFinished(command)) return command;

  expireIn(command, pendingLifetimeMs);
  const content = await capturePaneContent(command.paneId, 1000, false, true, signal);
  // Another check can finish first
  if (isFinished(command)) return command;

  // The typed command line contains the end marker too, but not followed by an exit code
  const end = content.match(new RegExp(`${endMarker(command.submission)}(\\d+)\\.`));
  if (!end) {
    // C-c can cancel the whole line, end marker included. A running shell script looks the same, so this is not final.
    // With stdin, tmux always sees the shell in the foreground, so it says nothing about C-c.
    if (!command.hasStdin && afterStart(command.submission, content)?.includes('^C') && await isShellInForeground(command.paneId, signal)) {
      if (isFinished(command)) return command;
      return { ...command, result: 'The command may have been interrupted with C-c. Use get-command-result again, or capture-pane, to check if it is still running.' };
    }
    return command;
  }

  const beforeEnd = content.slice(0, end.index);
  const captured = afterStart(command.submission, beforeEnd);
  const output = captured ?? `[Start of the output not captured. The text below may include earlier content of the pane]\n${beforeEnd}`;

  command.missingStart = captured === undefined;
  command.exitCode = parseInt(end[1], 10);
  command.status = command.exitCode === 0 ? 'completed' : 'error';
  command.result = output
    .replace(typedCommands, (text, submission) => Number(submission) > command.submission ? '' : text)
    .trimEnd();
  expireIn(command, finishedLifetimeMs);

  return command;
}

// Get command by ID
export function getCommand(commandId: string): CommandExecution | null {
  return activeCommands.get(commandId) || null;
}

export async function executeCommandAndWait(
  paneId: string,
  command: string,
  timeoutMs: number,
  pollIntervalMs: number,
  signal: AbortSignal,
  stdin?: string
): Promise<CommandExecution> {
  const commandId = await executeCommand(paneId, command, signal, stdin);

  // Stops the check in progress when the time is over, or when the client cancels the call or disconnects
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, timeoutMs);
  signal.addEventListener('abort', stop);
  if (signal.aborted) stop();

  try {
    while (true) {
      const status = await checkCommandStatus(commandId, controller.signal);

      // A pending command has a result only when it looks interrupted
      if (status && (status.status !== 'pending' || status.result)) {
        return status;
      }

      await sleep(pollIntervalMs, undefined, { signal: controller.signal });
    }
  } catch (error: any) {
    if (controller.signal.aborted && !signal.aborted) {
      return activeCommands.get(commandId) as CommandExecution;
    }
    throw new Error(`${error.message}\n\nThe command was sent and may still be running. Use 'get-command-result' to try again.\nCommand ID: ${commandId}`);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

// Get all active command IDs
export function getActiveCommandIds(): string[] {
  return Array.from(activeCommands.keys());
}

// Key names that tmux's `send-keys` understands, in addition to single characters.
// See the KEYS section of tmux(1). Both the short (`DC`, `NPage`) and long
// (`Delete`, `PageDown`) spellings are accepted by tmux.
const tmuxNamedKeys = [
  'Up', 'Down', 'Left', 'Right',
  'BSpace', 'BTab', 'DC', 'Delete', 'End', 'Enter', 'Escape', 'Home',
  'IC', 'Insert', 'NPage', 'PageDown', 'PPage', 'PageUp', 'Space', 'Tab',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'
];

const tmuxNamedKeySet = new Set(tmuxNamedKeys);

/**
 * Check whether a string is a key specification tmux will interpret as a key
 * press: zero or more `C-` (ctrl), `M-` (meta/alt) or `S-` (shift) modifiers,
 * followed by either a named key or a single character.
 *
 * This matters because tmux does not reject unknown key names -- it types them
 * as literal text. Without this check, `send-keys` with a plausible-looking but
 * wrong name (`Ctrl-C`, `ESC`) silently writes that text into the pane instead
 * of pressing anything.
 */
export function isTmuxKey(key: string): boolean {
  const match = /^((?:[CMS]-)*)(.+)$/s.exec(key);
  if (!match) return false;

  const base = match[2];
  if (tmuxNamedKeySet.has(base)) return true;

  // A single printable character (counted by code point, so non-BMP characters
  // such as emoji are still a single key).
  return Array.from(base).length === 1 && !/[\s\p{Cc}]/u.test(base);
}

/**
 * Send one or more key presses to a pane, without appending Enter.
 */
export async function sendKeys(paneId: string, keys: string[], signal: AbortSignal): Promise<void> {
  const invalid = keys.filter(key => !isTmuxKey(key));
  if (invalid.length > 0) {
    throw new Error(
      `Not valid tmux key names: ${invalid.map(key => JSON.stringify(key)).join(', ')}. ` +
      `Use a single character, one of ${tmuxNamedKeys.join(', ')}, ` +
      `or those prefixed with C- (ctrl), M- (alt) or S- (shift), e.g. "C-c".`
    );
  }

  await writeToPane(paneId, async () => {
    // Use a separate tmux call per key. Apps like btop can ignore keys delivered in one read.
    for (const key of keys) {
      // Stops between keys, never during one: a stopped call may already have typed its key
      signal.throwIfAborted();
      await typeInPane(paneId, key);
    }
  });
}
