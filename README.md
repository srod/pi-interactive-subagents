# pi-interactive-subagents

Async subagents for [pi](https://github.com/badlogic/pi-mono), running in [Herdr](https://herdr.dev) or [Rex](https://www.superlogical.com/rex) panes. Spawn a sub-agent, keep working in the main session, and get the result steered back when it finishes. Fully non-blocking.

**Herdr and Rex fork** of the Herdr-only [jordyvanvorselen/pi-interactive-subagents](https://github.com/jordyvanvorselen/pi-interactive-subagents), adding a Rex backend. See [Acknowledgements](#acknowledgements) for the upstream projects; the original supports tmux, cmux, zellij, and WezTerm.

## Installation

```bash
pi install git:github.com/srod/pi-interactive-subagents
```

Add `-l` to install for the current project only (`.pi/settings.json`). Update later with `pi update`.

## How it works

`subagent()` returns immediately. The sub-agent runs in its own Herdr surface, created with `--no-focus` so it never steals keyboard focus:

- **Spawned by the main session** — a new tab, labelled with the sub-agent's name. One tab per sub-agent keeps the tab bar readable as a list of what is running.
- **Spawned by another sub-agent** — a split off the parent's pane (`$HERDR_PANE_ID`), so a whole lineage stays inside one tab.

The pane carries the same name in the Herdr sidebar. Set `PI_SUBAGENT_TOP_LEVEL_SURFACE=pane` to put top-level sub-agents in split panes instead of tabs (the default constant is `SUBAGENT_TOP_LEVEL_SURFACE` in `pi-extension/subagents/herdr.ts`). A live widget above the input tracks every running sub-agent, and when one finishes, its result is steered into the main session as a notification that triggers a new turn.

```
╭─ Subagents ──────────────────────────── 2 running ─╮
│ 00:23  map-auth-flow    active · bash 7m           │
│ 00:45  research-oauth   waiting 2m                 │
╰────────────────────────────────────────────────────╯
```

Spawn several in parallel — they run concurrently and steer results back independently as each finishes.

Split direction follows the Herdr geometry rule: a wide parent pane splits right, a narrow or tall one splits down. Force one direction with `PI_SUBAGENT_SPLIT_DIRECTION=right|down|auto` (the default constant is `SUBAGENT_SPLIT_DIRECTION` in `pi-extension/subagents/herdr.ts`).

Panes are kept evenly sized: after every spawn and exit (debounced) the extension reads `herdr pane layout` and issues `herdr pane resize` calls so each column and row gets an equal share. Herdr has no named layouts, so this is the equivalent of tmux's `even-horizontal`.

Steering a running sub-agent goes through `herdr agent prompt`, so the message respects bracketed paste and is refused with `agent_blocked` if the child is sitting at an approval or question dialog.

### Herdr desktop app

In the Herdr desktop app (`herdr-app`), terminals run in herdr-core and the extension drives the `hc` CLI instead of `herdr`. It detects the app by `HC_TERMINAL_ID`. When pi runs in a Herdr TUI pane inside the app, the TUI path above applies.

- Sub-agents land in the same places: a new named tab for the main session, a split in the parent's tab for nested sub-agents. Neither moves your focus.
- The app's Agents list nests every sub-agent under the agent that started it, with its status.
- Nothing is typed into a shell. The launch script runs directly through your login shell, so the pane opens straight into pi with your usual `PATH`. The 500 ms shell-ready delay does not apply.
- The extension learns that a sub-agent ended from herdr-core, not from its screen. The pane closes when the sub-agent exits.
- The app chooses the split side, so `PI_SUBAGENT_SPLIT_DIRECTION` and the even pane sizing apply to the TUI only.

### Rex

In a [Rex](https://www.superlogical.com/rex) terminal the extension drives the `rex` CLI. It detects Rex by `REX_BLOCK` and finds `rex` through `REX_BIN_DIR` or `PATH` (override with `PI_SUBAGENT_REX_BIN`). When pi runs in a Herdr TUI pane inside Rex, the Herdr path applies.

- A sub-agent of the main session gets a new Rex window (tab) in the parent's session. A nested sub-agent splits its parent's block. Neither moves your focus.
- Rex does not track which terminal started which, so the lineage is in the labels and the tab order. A sub-agent is labelled `parent › name`, or `↳ name` when the parent's tab still has Rex's default `Window <id>` label. Its tab is placed right after its parent's tab and any siblings already there.
- Nothing is typed into a shell. The block starts on the launch script, through your interactive login shell, so it sees your usual `PATH` and version managers. The shell-ready delay does not apply.
- The extension learns that a sub-agent ended from Rex's process record, not from its screen. Closing a sub-agent's tab by hand ends its run with an error in the parent.
- `subagent_message` pastes the message into the sub-agent only when its Pi status report says it is running and not waiting on a dialog. Otherwise the message is refused and nothing is typed.
- After a Rex server restart, the parent comes back and reports its running sub-agents as cancelled. Their tabs come back as empty shells, which you close yourself.
- A sub-agent's tab is muted in every connected Rex app, so its finish plays no sound: the parent reports the result. The tab still shows its status pill until it closes. Muting needs **Remote Control** turned on in the Rex app's settings (General); without it the tab alerts as before. Set `PI_SUBAGENT_REX_MUTE=0` to keep the sound. Split panes are never muted, since muting would silence the tab they share.
- `PI_SUBAGENT_SPLIT_DIRECTION=down` splits below. `auto` splits right, and pane sizes are left to Rex.

If your shell startup is slow and launch commands get dropped before the prompt is ready, raise the delay:

```bash
export PI_SUBAGENT_SHELL_READY_DELAY_MS=2500   # default: 500
```

## Tools

| Tool | Description |
| --- | --- |
| `subagent` | Spawn a sub-agent in a dedicated Herdr tab (or pane, when nested) (async) |
| `subagent_message` | Message a sub-agent by name — steers it if running, resumes its session if finished |
| `subagents_list` | List available agent definitions |
| `ask_question` | *(sub-agent sessions only)* Ask the orchestrator a question and wait for the reply |

There is also a `/subagent <agent> <task>` command for spawning directly.

### Spawning

```typescript
subagent({ agent: "scout", task: "Analyze the auth module" });
subagent({ agent: "worker", name: "dark-mode", task: "Implement the dark mode toggle" });
```

| Parameter | Type | Default | Description |
| --------- | ---- | ------- | ----------- |
| `agent` | string | required | Which agent to spawn (must be known and permitted) |
| `task` | string | required | Task prompt |
| `name` | string | agent name | Short descriptive label for the tab/pane and widget, e.g. `auth-token-refactor`. Always set it. Must be unique — duplicates are auto-suffixed (`scout`, `scout-2`, …) |
| `model` | string | agent's model | Override the model for this spawn |
| `cwd` | string | agent's `cwd` | Working directory (see [Role folders](#role-folders)) |

### Messaging

`subagent_message` is addressed **by name only**. Names are unique per session and persist after a sub-agent finishes, so the same name works either way:

```typescript
subagent_message({ name: "scout", message: "Also check the auth middleware" });
```

- **Running** — the message is typed into the live pane (newlines flattened) and picked up at the next turn boundary. The call returns immediately; the eventual completion still arrives as a steer message.
- **Finished** — the session is resumed with the message as the follow-up task, like a fresh spawn: fire-and-forget, always autonomous, result steered back later. The resumed run reclaims its original name.

Every spawn records name → session file in `artifacts/<sessionId>/subagent-registry.json`, so names stay addressable across pi restarts. A nested sub-agent that spawns children gets its own registry keyed by its own session id. Resume is refused with a clear error (listing known names) if the name isn't registered, the session file is gone, or the session predates sandboxed resume.

**Resume replays the original sandbox.** At spawn time the fully-resolved loadout — tool allowlist, backing extensions, model, thinking level, system prompt, spawn whitelist, cwd — is snapshotted to `<session>.loadout.json`. Resume rebuilds the exact same restricted process from that snapshot rather than relaunching unrestricted.

### ask_question

A sub-agent can ask its orchestrator a single freeform question when requirements are ambiguous or a decision materially affects the work. The session **stays open** (parked as `waiting`) instead of exiting; the parent is notified with the sub-agent's name, replies via `subagent_message({ name, message })`, and the reply arrives as the sub-agent's next turn. Parallel questions are supported — each waiting sub-agent has its own name.

If the reply arrives while the sub-agent is still mid-turn, it is absorbed into the current turn — either way the question is marked answered and the session exits normally when the work is done. If the parent never replies, the pane stays open until a human closes it. Only available inside sub-agent sessions.

## Bundled agents

| Agent | Model | Tools | Role |
| ----- | ----- | ----- | ---- |
| **scout** | `openrouter/z-ai/glm-5.3` | `read`, `grep`, `find`, `ls` | Fast read-only codebase recon |
| **researcher** | `openrouter/z-ai/glm-5.3` | `web_search`, `web_fetch`, `safe_bash` | Web research, synthesized into a sourced brief |
| **worker** | `openrouter/z-ai/glm-5.3` | `read`, `write`, `edit`, `bash`, `web_search`, `web_fetch` + spawning | General implementer; may spawn `scout` and `researcher` |

All three are autonomous (`auto-exit: true`) and carry their identity in the system prompt (`system-prompt: append`).

## Custom agents

Place a `.md` file in `.pi/agents/` (project) or `~/.pi/agent/agents/` (global). Discovery priority: **project > global > package-bundled** — a project-local file overrides a bundled agent with the same name.

```markdown
---
name: my-agent
description: Does something specific
model: openrouter/z-ai/glm-5.3
thinking: medium
tools: read, edit, write, safe_bash, web_search
session-mode: lineage-only
auto-exit: true
---

You are a specialized agent that does X...
```

### Frontmatter reference

| Field | Type | Description |
| ----- | ---- | ----------- |
| `name` | string | Agent name (used in `agent: "my-agent"`) |
| `description` | string | Shown in `subagents_list` |
| `model` | string | Default model |
| `thinking` | string | `minimal`, `low`, `medium`, or `high` |
| `tools` | string | Strict tool allowlist. Built-ins: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`. Extension-backed: `web_search`, `web_fetch`, `safe_bash`, `video_extract`, `youtube_search`, `google_image_search`. Only the extensions backing the listed tools are loaded into the child |
| `subagent_agents` | string | Comma-separated agent names this agent may spawn. **Presence of this field grants the spawning toolset** (`subagent`, `subagent_message`, `subagents_list`) and restricts spawn targets to the list. Omit it and the agent cannot spawn at all |
| `extensions` | string | Comma-separated extensions to load into the child when `tools` or `subagent_agents` sandboxes it with `--no-extensions`, e.g. the package that provides the agent's model (`npm:@router-for-me/pi-cliproxyapi-provider`). An `npm:` entry resolves to the copy installed in the agent dir; other entries are paths (`~` expanded) |
| `skills` | string | Comma-separated skill names to auto-load |
| `session-mode` | string | `standalone` (default), `lineage-only`, or `fork` — see below |
| `system-prompt` | string | `append` or `replace`: pass the body as the child's `--append-system-prompt` / `--system-prompt`. Omit and the body is prepended to the task prompt instead |
| `auto-exit` | boolean | Auto-shutdown when the agent finishes (see below) |
| `interactive` | boolean | Whether stall/recovery transitions wake the parent (see below) |
| `cwd` | string | Default working directory |
| `disable-model-invocation` | boolean | Hide from `subagents_list`; still spawnable by explicit name |
| `cli` | string | `claude` runs the agent via the Claude Code CLI instead of pi |

### session-mode

- `standalone` — fresh session, no lineage link to the caller (default)
- `lineage-only` — fresh session with `parentSession` linkage for discovery/fork UX, but no copied turns
- `fork` — child session seeded with the caller's conversation context

### auto-exit

With `auto-exit: true`, the session shuts down when the agent's turn ends — the agent just writes its final message and stops (there is no "done" tool). The last assistant message becomes the summary returned to the parent. Recommended for all autonomous agents.

Notes:

- **Manual input does not strand an auto-exit sub-agent.** If a human types into the pane, the session still closes once that turn completes normally — only an escape/abort leaves it open.
- **Auto-exit is suppressed while work is in flight:** the session parks as `waiting` instead of exiting when an `ask_question` is still unanswered, or when the agent's own child sub-agents are still running (a worker can stop after dispatching children and stays open until the last result returns).
- **Background jobs keep the session open too.** With [pi-background](https://www.npmjs.com/package/pi-background) loaded, a turn that ends while a `bg_run` job (or a `bash` command moved to the background) still runs parks the session instead of killing the job. The job's exit starts a new turn, and that turn's end closes the session. It closes anyway if no job is left and no turn starts within 10 s. After pi-background's `background.exitWait` (30 minutes by default, `0` for no limit) it closes, stopping the jobs, and reports an error to the parent. An error turn exits right away.

### interactive

Controls whether `stalled`/`recovered` status transitions send a steer message to the parent session. Defaults to the inverse of `auto-exit`: autonomous agents get stall pings; user-driven agents stay quiet (the user is already working in that pane — the widget still updates). Set explicitly to override.

## Tool access control

Access is **whitelist-only**. Every sub-agent process is launched with `--no-extensions` (extension discovery disabled) and `--tools <allowlist>`; only the extensions backing the listed tools are loaded back in explicitly. There is no default toolset and no deny-list — an agent gets exactly what its frontmatter lists. The restriction survives resume via the loadout snapshot.

Spawns must name a known agent at **every** depth. A top-level session may spawn anything discoverable; a sub-agent may only spawn the agents in its `subagent_agents` list (enforced via `PI_SUBAGENT_ALLOWED`). There is no agentless spawn route, so a child can never escalate to a full-toolset profile by omitting its agent.

Extensions can register additional tools for sub-agents at runtime via `registerToolExtension(name, path)` on the `__pi_interactive_subagents` process global.

## Role folders

`cwd` starts a sub-agent in a directory with its own config, so role-specific setups (CLAUDE.md, skills, extensions) apply:

```
project/
└── agents/
    ├── game-designer/   ← CLAUDE.md, .pi/…
    └── sre/             ← CLAUDE.md, .pi/…
```

```typescript
subagent({ agent: "worker", cwd: "agents/sre", task: "Review the deployment pipeline" });
```

Set a per-agent default with `cwd:` in frontmatter.

## Status widget & configuration

The widget tracks each sub-agent from a runtime activity snapshot written by the child: `starting`, `active` (turn/provider/tool work), `waiting` (open for input or another stage), `stalled` (no valid snapshot for too long), or `running` (fallback). Sub-agent sessions also show their own tools widget — toggle it with `Ctrl+Alt+O`. Completion messages expand with `Ctrl+O`.

Status display is configured via `config.json` in the extension directory (copy `config.json.example`; it's gitignored):

```json
{
  "status": { "enabled": true }
}
```

## Requirements

- [pi](https://github.com/badlogic/pi-mono)
- [Herdr](https://herdr.dev) 0.9 or later. The extension drives the `herdr` CLI and needs `HERDR_ENV=1`, which Herdr sets in every pane it manages.
- Or the Herdr desktop app, with `hc` on your `PATH`. The extension needs `HC_TERMINAL_ID`, which herdr-core sets in every terminal.
- Or Rex. The extension needs `REX_BLOCK`, which Rex sets in every terminal.

```bash
herdr        # open or attach the Herdr session
pi           # start pi inside a Herdr pane
```

In the desktop app or Rex, start `pi` in any of its terminals. Running pi outside Herdr or Rex disables the `subagent` tools with a setup hint.

## Acknowledgements

Forked from [HazAT/pi-interactive-subagents](https://github.com/HazAT/pi-interactive-subagents), which originated the subagent architecture, the multi-multiplexer surface layer, and the status widget; its supervision features were inspired by [RepoPrompt](https://repoprompt.com/). The Herdr port is [jordyvanvorselen/pi-interactive-subagents](https://github.com/jordyvanvorselen/pi-interactive-subagents), itself forked from the tmux-only [amosblomqvist/pi-interactive-subagents](https://github.com/amosblomqvist/pi-interactive-subagents). The Rex backend's direct launch, exit, and steering approach is adapted from [GerritWanderer's Rex port](https://github.com/GerritWanderer/pi-interactive-subagents).

## License

MIT
