/**
 * Rex surface layer — the same surface API as herdr.ts, for pi running in a
 * Rex terminal (https://www.superlogical.com/rex).
 *
 * Rex exports `REX_BLOCK` (the full block id, which also names its session)
 * into every terminal it opens. A top-level subagent gets its own window
 * (tab), a nested one splits its parent's block, mirroring the Herdr TUI path.
 *
 * Nothing is typed into a shell. createRexSurface only reserves a handle; the
 * block starts once the launch script exists, running it through the
 * person's interactive login shell so PATH and version managers match a typed
 * command. The block stays open after the script ends (`--keep-open`), so
 * Rex's process record gives the exit, until closeRexSurface removes it.
 *
 * Rex has no notion of a parent terminal, so the lineage lives in labels
 * (`parent › child`, or `↳ child` under an auto-labelled parent) and in tab
 * order: a subagent's window sits right after its parent's and its siblings.
 */
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { promisify } from "node:util";
import { lastLines } from "./herdr-desktop.ts";

const execFileAsync = promisify(execFile);

export function isRexEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.REX_BLOCK?.trim();
}

/** The rex CLI. Rex puts its bin dir on PATH and exports it as REX_BIN_DIR. */
export function rexBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PI_SUBAGENT_REX_BIN?.trim()) return env.PI_SUBAGENT_REX_BIN.trim();
  return env.REX_BIN_DIR?.trim() ? join(env.REX_BIN_DIR.trim(), "rex") : "rex";
}

function errorMessage(error: any): string {
  const stderr = typeof error?.stderr === "string" ? error.stderr.trim() : "";
  return stderr || error?.message || String(error);
}

function rex(args: string[]): string {
  try {
    return execFileSync(rexBin(), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error: any) {
    throw new Error(`rex ${args.slice(0, 2).join(" ")} failed: ${errorMessage(error)}`);
  }
}

async function rexAsync(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(rexBin(), args, { encoding: "utf8" });
    return stdout;
  } catch (error: any) {
    throw new Error(`rex ${args.slice(0, 2).join(" ")} failed: ${errorMessage(error)}`);
  }
}

/** True only when Rex says the block is gone, not when the CLI or socket failed. */
export function isBlockGone(error: unknown): boolean {
  return /(block|session) target .* not found/i.test(String((error as any)?.message ?? error));
}

/** Arguments that create a subagent's block running `argv`: a new window, or a split of `anchor`. */
export function createArgs(options: {
  kind: "tab" | "pane";
  label: string;
  anchor: string;
  cwd: string;
  direction: "right" | "down";
  argv: string[];
}): string[] {
  const common = [
    "--focus=false",
    "--keep-open",
    "--interactive",
    "--cwd",
    options.cwd,
    "--json",
    "--",
    ...options.argv,
  ];
  if (options.kind === "tab") {
    // A block id names its session, so the window lands beside the parent pi.
    return ["window", "new", "-s", options.anchor, options.label, ...common];
  }
  const split = options.direction === "down" ? "below" : "right";
  return ["split", "-b", options.anchor, `--split=${split}`, "--label", options.label, ...common];
}

/** The new block id from `rex window new --json` or `rex split --json`. */
export function createdBlock(output: string): string {
  const block = JSON.parse(output)?.block_ids?.[0];
  if (typeof block !== "string" || !block.trim()) {
    throw new Error(`Unexpected rex output: ${output.trim()}`);
  }
  return block;
}

export interface RexWindow {
  window_id: string;
  label?: string;
  blocks: string[];
}

/** Windows of a session, in tab order, from `rex window ls --json`. */
export function parseWindows(output: string): RexWindow[] {
  const windows = JSON.parse(output)?.windows;
  if (!Array.isArray(windows)) return [];
  return windows.map((w: any) => ({
    window_id: w.window_id,
    label: typeof w.label === "string" ? w.label : undefined,
    blocks: (w.layers ?? []).flatMap((l: any) => (l.blocks ?? []).map((b: any) => b.block_id)),
  }));
}

/** Rex names an unlabelled window `Window <8 hex>`; that says nothing about the parent. */
function meaningfulLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim();
  return trimmed && !/^Window [0-9a-f]{8}$/.test(trimmed) ? trimmed : undefined;
}

/** The label a subagent's surface carries: its parent's name, then its own. */
export function lineageLabel(name: string, parent: string | undefined): string {
  const own = name.trim() || "subagent";
  return parent ? `${parent} › ${own}` : `↳ ${own}`;
}

/**
 * The window a new child window goes after: the last of the parent's
 * children that already follow it, or the parent itself.
 */
export function placeAfter(
  windows: RexWindow[],
  parentWindow: string,
  childPrefix: string,
  child: string,
): string | undefined {
  const start = windows.findIndex((w) => w.window_id === parentWindow);
  if (start < 0) return undefined;
  let last = windows[start].window_id;
  for (const w of windows.slice(start + 1)) {
    if (w.window_id === child || !w.label?.startsWith(childPrefix)) break;
    last = w.window_id;
  }
  return last;
}

/** Rex app clients, from `rex client ls --json`: the ones that can mute a tab. */
export function appClients(output: string): string[] {
  const clients = JSON.parse(output)?.clients;
  if (!Array.isArray(clients)) return [];
  return clients
    .filter((c: any) => c?.info?.kind === "app" && typeof c.client_id === "string")
    .map((c: any) => c.client_id);
}

/**
 * Mute a subagent's tab in every connected Rex app, so its finish does not
 * chime and badge: the parent reports the result. Needs Remote Control in the
 * app's settings; without it, or with PI_SUBAGENT_REX_MUTE=0, the tab alerts.
 */
function muteRexTab(window: string): void {
  if (process.env.PI_SUBAGENT_REX_MUTE === "0") return;
  execFile(rexBin(), ["client", "ls", "--json"], { encoding: "utf8" }, (error, stdout) => {
    if (error) return;
    let clients: string[];
    try {
      clients = appClients(stdout);
    } catch {
      return;
    }
    for (const client of clients) {
      execFile(rexBin(), ["do", "-C", client, "client.tab.mute", `window_id=${window}`, "muted=true"], () => {});
    }
  });
}

interface PendingLaunch {
  kind: "tab" | "pane";
  label: string;
  anchor: string;
  direction: "right" | "down";
  cwd: string;
  parentWindow?: string;
  siblingPrefix: string;
}

const pending = new Map<string, PendingLaunch>();
/** Started surfaces, handle → block id. */
const launched = new Map<string, string>();

export function isPendingRexSurface(surface: string): boolean {
  return pending.has(surface);
}

/** The block behind a surface handle. */
function blockOf(surface: string): string {
  if (pending.has(surface)) throw new Error(`Subagent surface ${surface} has not started yet.`);
  return launched.get(surface) ?? surface;
}

/** Reserve a subagent surface and return its handle; launchRexSurface starts it. */
export function createRexSurface(
  name: string,
  kind: "tab" | "pane",
  direction: "right" | "down",
): string {
  const anchor = process.env.REX_BLOCK?.trim();
  if (!anchor) throw new Error("Cannot place a subagent: REX_BLOCK is not set.");

  let parentWindow: RexWindow | undefined;
  try {
    const windows = parseWindows(rex(["window", "ls", "-s", anchor, "--json"]));
    parentWindow = windows.find((w) => w.blocks.includes(anchor));
  } catch {
    // Labels and ordering are cosmetic; spawn without them.
  }
  const parent =
    kind === "tab" ? meaningfulLabel(parentWindow?.label) : process.env.PI_SUBAGENT_NAME?.trim();

  const handle = `rex-surface:${randomBytes(6).toString("hex")}`;
  pending.set(handle, {
    kind,
    label: lineageLabel(name, parent),
    anchor,
    direction,
    cwd: process.cwd(),
    parentWindow: parentWindow?.window_id,
    siblingPrefix: parent ? `${parent} › ` : "↳ ",
  });
  return handle;
}

/** Start a reserved surface's block on the launch script. */
export function launchRexSurface(surface: string, scriptPath: string): void {
  const launch = pending.get(surface);
  if (!launch) throw new Error(`No pending subagent surface "${surface}"`);
  pending.delete(surface);

  const output = rex(createArgs({ ...launch, argv: ["bash", scriptPath] }));
  const block = createdBlock(output);
  launched.set(surface, block);
  try {
    rex(["block", "rename", block, launch.label]);
  } catch {}

  const child = JSON.parse(output)?.window_id;
  if (launch.kind !== "tab" || typeof child !== "string") return;
  muteRexTab(child);
  if (!launch.parentWindow) return;
  try {
    const windows = parseWindows(rex(["window", "ls", "-s", launch.anchor, "--json"]));
    const after = placeAfter(windows, launch.parentWindow, launch.siblingPrefix, child);
    if (after) rex(["window", "move", child, "-s", launch.anchor, "--after", after]);
  } catch {}
}

/** Type a line into a block and press Enter. */
export function sendRexCommand(surface: string, command: string): void {
  const block = blockOf(surface);
  rex(["send", "-b", block, command]);
  rex(["send-key", "-b", block, "enter"]);
}

interface ProgramStatusRecord {
  state?: string;
  kind?: string;
  app?: string;
  effective_app?: string;
}

/** Programs whose OSC 7501 report speaks for the agent in a subagent block. */
const AGENT_APPS = new Set(["pi", "claude-code"]);

/**
 * Whether a message may be typed into a subagent, from its block's OSC 7501
 * records: refused while the agent is blocked on a dialog or failed, and
 * unless a current record says an agent is running.
 */
export function steeringRefusal(records: unknown): string | null {
  const own = (Array.isArray(records) ? records : []).filter(
    (r: ProgramStatusRecord) => !!r && AGENT_APPS.has(r.effective_app ?? r.app ?? ""),
  ) as ProgramStatusRecord[];
  const blocked = own.find((r) => r.state === "blocked");
  if (blocked) return `the subagent is waiting on a ${blocked.kind ? `${blocked.kind} ` : ""}dialog`;
  if (own.some((r) => r.state === "error")) return "the subagent reports an error";
  if (!own.some((r) => r.state === "working" || r.state === "idle" || r.state === "done")) {
    return "no status report confirms the subagent is running yet";
  }
  return null;
}

/**
 * Deliver a message to the agent in a block as one paste, then Enter, so a
 * multi-line message is not split into keystrokes. Nothing is sent when it throws.
 */
export function sendRexMessage(surface: string, message: string): void {
  const block = blockOf(surface);
  const records = JSON.parse(rex(["block", "call", "-b", block, "program_status"]))?.records;
  const refusal = steeringRefusal(records);
  if (refusal) throw new Error(`Message not sent: ${refusal}. Answer it in its Rex tab instead.`);
  const event = { block_id: block, event: { type: "paste", payload: { text: message } } };
  rex(["api", "call", "-s", block, "block.event", JSON.stringify(event)]);
  rex(["send-key", "-b", block, "enter"]);
}

const captureArgs = (block: string) => ["capture", "-b", block, "--trim", "--unwrap"];

export function readRexScreen(surface: string, lines: number): string {
  return lastLines(rex(captureArgs(blockOf(surface))), lines);
}

export async function readRexScreenAsync(surface: string, lines: number): Promise<string> {
  if (pending.has(surface)) return "";
  return lastLines(await rexAsync(captureArgs(blockOf(surface))), lines);
}

export type RexExitState =
  | { finished: false }
  | { finished: true; exitCode: number }
  | { gone: true };

/** `block call process` reports `last_exit: null` while the program runs. */
export function exitStateOf(record: any): { finished: false } | { finished: true; exitCode: number } {
  const last = record?.last_exit;
  if (last === null) return { finished: false };
  if (typeof last?.exit_code !== "number") {
    throw new Error(`Malformed Rex process record: ${JSON.stringify(record)}`);
  }
  return { finished: true, exitCode: last.exit_code >= 0 ? last.exit_code : 1 };
}

/** Whether a subagent's block has ended, from Rex's process record rather than its screen. */
export async function rexExitState(surface: string): Promise<RexExitState> {
  try {
    return exitStateOf(JSON.parse(await rexAsync(["block", "call", "-b", blockOf(surface), "process"])));
  } catch (error) {
    if (isBlockGone(error)) return { gone: true };
    throw error;
  }
}

export function closeRexSurface(surface: string): void {
  if (pending.delete(surface)) return;
  const block = launched.get(surface) ?? surface;
  launched.delete(surface);
  try {
    rex(["block", "close", block]);
  } catch {
    // Already closed by the person.
  }
}
