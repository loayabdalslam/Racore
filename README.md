<div align="center">

<img src="docs/brand/logo.svg" width="96" alt="R'a Core" />

# R'a Core

**The terminal coding agent that runs every AI CLI and IDE you already have.**

One UI in your terminal. Every model, every local agent, every IDE — over ACP.
Traced, retried, and designed to never stop halfway.

[![npm version](https://img.shields.io/npm/v/@loai/racore-cli?style=flat-square&color=6C5CE7&label=npm)](https://www.npmjs.com/package/@loai/racore-cli)
[![npm downloads](https://img.shields.io/npm/dm/@loai/racore-cli?style=flat-square&color=00B4D8)](https://www.npmjs.com/package/@loai/racore-cli)
[![license](https://img.shields.io/npm/l/@loai/racore-cli?style=flat-square&color=22C55E)](LICENSE)
[![tests](https://img.shields.io/badge/tests-114%20passing-22C55E?style=flat-square)](packages/cli/src/lib)
[![ACP](https://img.shields.io/badge/ACP-v1-00B4D8?style=flat-square)](https://agentclientprotocol.com)
[![CLI status protocol](https://img.shields.io/badge/cli--status-v1-8B5CF6?style=flat-square)](packages/cli/src/lib/agents/status-protocol.ts)
[![platforms](https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-12141A?style=flat-square)](#requirements)

[Quick start](#quick-start) ·
[Screenshots](#screenshots) ·
[Models](#supported-models) ·
[Local agents](#local-agent-mesh-acp) ·
[Tools](#built-in-tools) ·
[Architecture](#architecture) ·
[Development](#development)

</div>

---

```bash
npm install -g @loai/racore-cli
racore
```

---

## Why R'a Core

- **Stop switching apps.** Racore scans your machine for agent CLIs (Claude Code, Codex, Gemini, opencode, Copilot…) and AI IDEs (VS Code, Cursor, Windsurf, Zed, JetBrains…) with their models, then drives any ACP-capable one from one terminal UI.
- **Stop losing half-finished tasks.** Truncated turns, dropped streams, and "I'll continue later" endings resume automatically. Real stall detection stops dead loops with a clear reason instead of burning your quota.
- **Stop guessing why it stopped.** Every turn writes a JSONL trace: model calls, retries, tool calls, todo snapshots, and the stop reason. `/trace` shows it, `/threads` shows parallel attempts.

## Screenshots

<div align="center">
  <img src="docs/screenshots/home.png" alt="R'a Core home screen" width="100%" />
  <sub><b>Home</b> — sessions, mode, provider and model in one line.</sub>
</div>

| Onboarding | Local agents & IDEs |
|:---:|:---:|
| <a href="docs/screenshots/onboarding-theme.png"><img src="docs/screenshots/onboarding-theme.png" width="440" alt="Onboarding — theme step" /></a> | <a href="docs/screenshots/agents.png"><img src="docs/screenshots/agents.png" width="440" alt="Agents and IDEs browser" /></a> |
| Theme, agents, login, finish — four steps, no config file editing. | Every detected CLI and IDE with version, ACP readiness and model count. |
| <a href="docs/screenshots/onboarding-agents.png"><img src="docs/screenshots/onboarding-agents.png" width="440" alt="Onboarding — agents step" /></a> | <a href="docs/screenshots/config.png"><img src="docs/screenshots/config.png" width="440" alt="Configuration screen" /></a> |
| The agents step shows what Racore found before you connect anything. | Settings stay small: provider, login, mode, theme, font, agents. |

> Screenshots are rendered from the real TUI components and theme, not mockups.

## Features

### Local agent mesh (ACP)
- **Discover every agent CLI** — 17 known CLIs: Claude Code, Codex, Gemini CLI, opencode, Copilot CLI, Qwen Code, Cursor Agent, Aider, Goose, Amp, Crush, Cline, Kilo, Junie, kiro, Continue CLI and more. Version probe, ACP readiness, model list, launch command.
- **Discover every AI IDE** — VS Code, VSCodium, Cursor, Windsurf, Zed, JetBrains plus their AI extensions (Copilot Chat, Cline, Roo Code, Kilo Code, Continue, Codeium, Augment, Cody, Gemini Code Assist) and the models those extensions expose.
- **Run turns through them** — pick a target in `/agents`; chat streams from that agent over the [Agent Client Protocol](https://agentclientprotocol.com) with the same TUI, input bar and history.
- **Models in the picker** — every model a detected agent exposes appears in `/models` (section “ACP agents”), so switching between a built-in model and an agent model is one Enter; the choice is applied to the ACP session.
- **Live thinking** — `agent_thought_chunk` streams into the same thinking panel as built-in reasoning while the answer streams separately.
- **Four-Enter onboarding** — first-run setup finishes with four Enter presses on sensible defaults; browsing agents is optional.
- **CLI Status Protocol** — `racore agents status --json` emits a versioned `racore.cli-status/v1` document for scripts and dashboards.

### Reliable completion
- **Truncation-aware continue** — a turn cut by the step budget or output limit resumes from where it stopped.
- **Mid-work detection** — tool calls with no closing message are treated as unfinished, not done.
- **Stall detection** — three consecutive no-progress rounds end with `stalled` and an explanation.
- **Provider retries** — 429/5xx/stream drops/no-output errors retry with exponential backoff.

### Tracing & trial and error
- **JSONL turn traces** — `<project>/.racore/traces`, viewable with `/trace`, included in headless JSON as `tracePath`.
- **Branch races** — `raceBranches` (ULTRA) tries the same task in 2–4 isolated git worktrees, scores completion/diff/speed, and keeps the winner. `/threads` shows the attempts live.
- **Checkpoints** — every edit is snapshotted and restorable.

### Intent, planning and memory
- **AI task decomposition** — prompts become 2–6 concrete, verifiable tasks with live status.
- **Repo intelligence** — symbols, imports, exports, headings, affected tests, project memory.
- **Skills** — reusable markdown expertise packs, auto-injected by task context, creatable by the agent.
- **MCP** — external tool servers, preferred for their domains.

### Terminal UX
- **35 built-in tools**, three modes (BUILD / PLAN / ULTRA), 32 themes, three font sizes.
- **Streaming reasoning**, inline tool activity, task panel, diff and checkpoint views.
- **Full keyboard and mouse** navigation, command palette, session sidebar.

## Supported models

Racore speaks the OpenAI-compatible protocol, so it can reach every family below through OpenRouter, direct keys, or a local runtime.

| | Family | Example models | Route |
|:---:|---|---|---|
| <img src="docs/icons/openai.svg" width="22" alt="OpenAI" /> | **OpenAI** | `gpt-5`, `gpt-4.1`, `gpt-4o`, `gpt-4o-mini` | Direct key · OpenRouter |
| <img src="docs/icons/anthropic.svg" width="22" alt="Anthropic" /> | **Anthropic Claude** | `claude-sonnet-4`, `claude-3.5-haiku` | Direct key · OpenRouter |
| <img src="docs/icons/googlegemini.svg" width="22" alt="Google Gemini" /> | **Google Gemini** | `gemini-2.5-pro`, `gemini-2.5-flash` | Direct key · OpenRouter |
| <img src="docs/icons/qwen.svg" width="22" alt="Qwen" /> | **Qwen** | `qwen/qwen3-coder:free` *(default)* | OpenRouter · local |
| <img src="docs/icons/meta.svg" width="22" alt="Meta" /> | **Meta Llama** | `meta-llama/llama-3.1-8b-instruct` | OpenRouter · local |
| <img src="docs/icons/deepseek.svg" width="22" alt="DeepSeek" /> | **DeepSeek** | `deepseek/*` | OpenRouter |
| <img src="docs/icons/mistralai.svg" width="22" alt="Mistral" /> | **Mistral** | `mistralai/*` | OpenRouter |
| <img src="docs/icons/x.svg" width="22" alt="xAI" /> | **xAI** | `x-ai/*` | OpenRouter |
| <img src="docs/icons/ollama.svg" width="22" alt="Ollama" /> | **Local runtimes** | any Ollama / LM Studio model | `OLLAMA_HOST` |
| <img src="docs/icons/openrouter.svg" width="22" alt="OpenRouter" /> | **Everything else** | the full OpenRouter catalog | OAuth · API key |

Models auto-refresh from OpenRouter when connected. Capabilities (tools, reasoning, streaming) are detected per model.

<sub>Brand icons are from [Simple Icons](https://simpleicons.org) (CC0). The OpenAI knot and the neutral editor mark are original approximations, not official logos.</sub>

## Local agent mesh (ACP)

Racore is a **client** for the [Agent Client Protocol](https://agentclientprotocol.com): it starts a local agent over stdio JSON-RPC, creates a session in your repo, streams the agent's output, and forwards permission requests.

### Agent CLIs it detects

| | Agent | ACP | How it launches |
|:---:|---|:---:|---|
| <img src="docs/icons/claude.svg" width="20" alt="Claude Code" /> | **Claude Code** | ✅ | `npx -y @agentclientprotocol/claude-agent-acp` |
| <img src="docs/icons/openai.svg" width="20" alt="Codex" /> | **OpenAI Codex** | ✅ | `npx -y @agentclientprotocol/codex-acp` |
| <img src="docs/icons/googlegemini.svg" width="20" alt="Gemini CLI" /> | **Gemini CLI** | ✅ | `gemini --acp` |
| <img src="docs/icons/opencode.svg" width="20" alt="opencode" /> | **opencode** | ✅ | `opencode acp` |
| <img src="docs/icons/githubcopilot.svg" width="20" alt="Copilot CLI" /> | **GitHub Copilot CLI** | ✅ preview | `copilot --acp --stdio` |
| <img src="docs/icons/cline.svg" width="20" alt="Cline" /> | **Cline** | — | detected, no ACP mode |
| <img src="docs/icons/cursor.svg" width="20" alt="Cursor CLI" /> | **Cursor Agent** | — | detected, no confirmed ACP mode |
| <img src="docs/icons/qwen.svg" width="20" alt="Qwen Code" /> | **Qwen Code** | — | detected |
| <img src="docs/icons/amp.svg" width="20" alt="Amp" /> | **Amp · Aider · Goose · Crush · Kilo · Junie · kiro · Continue** | mixed | detected with honest ACP evidence |

### IDEs it detects

| | IDE | What is read |
|:---:|---|---|
| <img src="docs/icons/vscode.svg" width="20" alt="VS Code" /> | **VS Code** | install path, user settings, extension manifests and their model enums |
| <img src="docs/icons/vscodium.svg" width="20" alt="VSCodium" /> | **VSCodium** | install path, settings, extensions |
| <img src="docs/icons/cursor.svg" width="20" alt="Cursor" /> | **Cursor** | install path, settings, extensions |
| <img src="docs/icons/windsurf.svg" width="20" alt="Windsurf" /> | **Windsurf** | install path, settings, extensions |
| <img src="docs/icons/zedindustries.svg" width="20" alt="Zed" /> | **Zed** | install path, settings, agent servers |
| <img src="docs/icons/jetbrains.svg" width="20" alt="JetBrains" /> | **JetBrains** | install dirs, data dirs, build number |

> Only targets with a **confirmed** ACP launch command can host chat turns. Everything else is listed with the reason, so nothing is promised that cannot work.

### Use it

```bash
racore                              # → /agents (or config → Agents & IDEs)
racore run -p "fix the build" --agent cli:opencode --agent-model opencode/gpt-5.1
racore agents status               # aligned table
racore agents status --json        # racore.cli-status/v1 document
racore agents status --scan        # force a fresh scan
```

```json
{
  "protocol": "racore.cli-status/v1",
  "racore": { "version": "2.6.0" },
  "agents": [
    {
      "id": "cli:opencode",
      "status": "available",
      "version": "1.18.33",
      "acp": { "supported": true, "command": ["opencode", "acp"] },
      "models": [{ "id": "opencode/claude-sonnet-4-5", "source": "probe:models" }]
    }
  ],
  "summary": { "agents": 17, "available": 2, "acp": 2, "ides": 1, "extensions": 0, "models": 40 }
}
```

## Quick start

### Requirements

- [Bun](https://bun.sh) 1.1+ (the CLI runs on Bun)
- Node.js 20+ (for npm installs)
- Windows, macOS or Linux

### Install

```bash
npm install -g @loai/racore-cli
# or: bun add -g @loai/racore-cli
```

### Run

```bash
racore
```

First launch opens onboarding: **theme → agents → login → finish**. Four Enter presses finish it with defaults — the agents step only reports what was detected and keeps the built-in model unless you open the browser. Connect OpenRouter with OAuth, or set a key:

```bash
export OPENROUTER_API_KEY="sk-or-..."
# optional direct providers
export OPENAI_API_KEY="..."
export ANTHROPIC_API_KEY="..."
export GEMINI_API_KEY="..."
export OLLAMA_HOST="http://localhost:11434"
```

## Usage

### Modes

| Mode | Tools | Use it for |
|---|---|---|
| `BUILD` | read, write, edit, shell, tasks, skills | everyday coding |
| `PLAN` | read-only + repo intelligence | reviews and exploration |
| `ULTRA` | everything + batch ops + sub-agents + branch races | hard multi-file work |

Cycle with `Tab`, or pick from `/mode`.

### Command palette

| Command | Description |
|---|---|
| `/new` | New conversation |
| `/config` | Provider, login, mode, theme, font, agents |
| `/models` | Pick a built-in model or any model exposed by a local ACP agent |
| `/mode` | Switch BUILD / PLAN / ULTRA |
| `/agents` | Detected agent CLIs and AI IDEs (ACP) |
| `/trace` | Last turn trace: steps, retries, tool calls, stop reason |
| `/threads` | Parallel branch attempts, scores, apply winner |
| `/sessions` | Browse saved sessions |
| `/theme` | Change theme |
| `/compact` | Compact the conversation context |
| `/usage` | Token and cost statistics |
| `/mcp` · `/skills` | MCP servers · skills |
| `/update` · `/releases` | Self-update · changelog |
| `/onboarding` · `/exit` | Re-run onboarding · quit |

### Keyboard

| Key | Action |
|---|---|
| `Tab` | Cycle modes |
| `←` / `→` | Sessions sidebar ↔ chat |
| `↑` / `↓` | Navigate lists |
| `Enter` | Select / send |
| `Esc` | Interrupt the current turn |
| `/` | Command palette |

### Headless mode

```bash
racore run -p "fix the failing tests" --json
racore --headless --prompt-file prompt.md --mode ultra --yolo
echo "summarize this repo" | racore --stdin --json
racore "create a README for this package"
```

Exits `0` when the task completes, `1` on error, `2` if the continuation safety limit is reached.

| Option | Description |
|---|---|
| `-p, --prompt <text>` | Prompt text |
| `-f, --prompt-file <path>` | Read prompt from a file |
| `--stdin` | Read prompt from stdin |
| `--cwd <path>` | Run from another project directory |
| `--provider <id>` | `openrouter`, `openai`, `anthropic`, `gemini`, `ollama` |
| `--model <id>` | Override the configured model |
| `--mode <mode>` | `build`, `plan`, `ultra` |
| `--agent <target>` | Run turns through a local ACP agent, e.g. `cli:claude` |
| `--agent-model <id>` | Model for the ACP agent |
| `--max-rounds <n>` | Auto-continue round cap |
| `--session <id>` · `--continue` | Resume a session |
| `--json` · `--output <path>` | Machine-readable output (includes `stopReason`, `tracePath`) |
| `--no-stream` · `--quiet` | Output control |
| `--yolo` | Auto-approve dangerous actions |

## How completion works

```mermaid
flowchart LR
  P[Prompt] --> T["Turn: model + tools"]
  T --> I{Inspect turn}
  I -->|truncated · mid-work · pending todos| C[Continue round]
  C --> T
  I -->|Final Report| D[Trace + done]
  I -->|3 rounds, no progress| S["Stop: stalled + reason"]
```

Three layers keep a task moving:

1. **Pre-turn intent** — the prompt is classified and decomposed into verifiable tasks.
2. **Per-turn completion protocol** — the system prompt forbids stopping with pending work and requires a Final Report.
3. **Post-turn loop** — truncation, unfinished todos and tool-work-without-text trigger continuation rounds (up to 24, configurable), with retries and stall detection.

Every round is recorded in `<project>/.racore/traces/<turn>.jsonl`:

```
model.request → model.retry → step → tool.call → todo.snapshot → round.start/end → turn.end
```

Failures become diagnosable instead of mysterious.

### Branch races

```mermaid
flowchart TB
  T[Task] --> A["worktree A · model 1"]
  T --> B["worktree B · model 2"]
  T --> C["worktree C · same model, retry"]
  A --> S["score: completion · diff · speed"]
  B --> S
  C --> S
  S --> W["winner applied to your tree"]
```

`raceBranches` is available to the agent in **ULTRA** mode. Each branch runs the real headless agent inside its own `git worktree`, so attempts cannot clobber each other or your working tree. Losers are cleaned up; the winner can be applied from `/threads` or by the tool itself.

## Built-in tools

<details>
<summary><b>35 tools</b> across files, search, git, shells, tasks, skills, checkpoints and web</summary>

### Files
| Tool | Mode | Description |
|---|---|---|
| `readFile` · `readManyFiles` | All | Read one or up to 12 files |
| `listDirectory` · `glob` · `grep` · `grepManyPatterns` | All | Explore the workspace |
| `writeFile` · `writeManyFiles` | BUILD, ULTRA | Create or overwrite files |
| `editFile` · `patchFile` | BUILD, ULTRA | Precise find-replace and multi-patch edits |

### Intelligence
| Tool | Mode | Description |
|---|---|---|
| `agentPlan` · `repoIndex` · `searchSymbols` | PLAN, ULTRA | Repo map, symbols, task strategy |
| `affectedTests` | All | Tests related to changed files |
| `readProjectMemory` · `rememberProjectFact` | ULTRA | Durable project facts |

### Tasks & skills
| Tool | Mode | Description |
|---|---|---|
| `updateTodoList` · `getTodoList` | All | Live task plan |
| `listSkills` · `useSkill` · `createSkill` | All / BUILD+ | Reusable expertise packs |
| `raceBranches` | ULTRA | Parallel attempts in isolated worktrees |

### Execution
| Tool | Mode | Description |
|---|---|---|
| `bash` · `cmd` · `powershell` | BUILD, ULTRA | Shell commands |
| `verifyChanges` | BUILD, ULTRA | Typecheck + lint changed files |
| `invokeAI` | ULTRA | Focused sub-agent pass |

### Git, checkpoints, web
| Tool | Mode | Description |
|---|---|---|
| `gitStatus` · `gitDiff` · `gitLog` · `gitCommit` | All / BUILD+ | Grounded git workflow |
| `listCheckpoints` · `restoreCheckpoint` | All / BUILD+ | Undo agent edits |
| `webFetch` · `duckduckgo_search` | All | Docs and changelogs |

</details>

<details>
<summary><b>System prompt protocols</b></summary>

- **Speed** — fast workspace context first, batch tools, focused verification, git grounding.
- **Task plan** — always check `getTodoList`, create only missing tasks, mark `in_progress` / `completed` live.
- **Completion** — never stop with pending work; resume after truncation; end with a Final Report.
- **Skills & MCP** — apply injected skills, prefer MCP tools for their domains, save new skills.

</details>

## Configuration

State is split so every project keeps its own history.

**Global — `~/.racore/`** (machine/user scoped):

| File | Purpose |
|---|---|
| `config.json` | Provider, model per provider, mode, active agent target, tuning |
| `auth.json` | Provider API keys |
| `preferences.json` | Theme and font size |
| `agents.json` | Cached CLI/IDE scan, enabled targets, chosen models, ACP commands |
| `usage.json` | Token and cost statistics |
| `skills/*.md` · `commands/*.md` | User-level skills and slash commands |
| `worktrees/` | Isolated git worktrees used by branch races |

**Per project — `<project>/.racore/`** (created on first run, self-ignoring):

| File | Purpose |
|---|---|
| `sessions/*.json` | Chat history for this project |
| `traces/*.jsonl` | Turn traces for this project |
| `races/*.json` | Branch race results and scores |
| `cache/*.index.json` · `cache/*.memory.json` | Repo index · project memory |
| `checkpoints/` | Edit snapshots for safe restore |
| `skills/*.md` · `commands/*.md` | Project-level skills and slash commands |
| `mcp.json` | Project-level MCP servers |
| `.gitignore` | Automatically ignores the whole store in git |
### Skills

```markdown
---
name: deploy-frontend
description: Deploy the frontend to production
triggers: deploy, frontend, production, vercel
---

## Steps
1. Run `npm run build`
2. Run `vercel --prod`
3. Verify the deployment URL
```

Locations (project wins on name conflicts):

- `<project>/.racore/skills/*.md`
- `~/.racore/skills/*.md`

### MCP

MCP servers add tools prefixed `mcp_`; they are auto-available outside PLAN mode. Local tools win on name clashes.

## Architecture

```text
bin/racore                 binary entry (Bun)
src/
├── index.tsx              app bootstrap + router
├── headless.ts            non-interactive runner (-p / --json)
├── agents-cli.ts          `racore agents status` (CLI Status Protocol)
├── screens/               home, config, onboarding, agents, session, usage, releases
├── components/            input bar, messages, dialogs, command menu, task panel
├── providers/             theme, dialog, keyboard layers, toast, prompt config
├── hooks/use-chat.ts      chat state + auto-continue wiring
└── lib/
    ├── chat-service.ts    streaming, retries, system prompt, ACP routing
    ├── agent-loop.ts      continuation rounds, stall detection, tracing
    ├── agents/            discovery, ACP client, launch, registry, status protocol
    ├── trace.ts           JSONL turn traces
    ├── branch-runner.ts   git-worktree branch races + scoring
    ├── retry.ts           transient-error policy
    ├── local-tools.ts     tool implementations
    ├── tool-registry.ts   mode-aware toolset
    └── …                  skills, todos, checkpoints, models, mcp, sessions
```

```mermaid
flowchart LR
  U[User] --> TUI[OpenTUI React]
  TUI --> CS[chat-service]
  CS --> SP[system prompt + tools]
  CS --> M[Model providers]
  CS --> ACP[ACP client]
  ACP --> EXT[Local agent CLIs]
  CS --> TR[Trace JSONL]
  LOOP[agent-loop] --> CS
  LOOP --> BR[branch runner · git worktrees]
```

### Tech stack

| Layer | Technology |
|---|---|
| Runtime | <img src="docs/icons/bun.svg" width="16" alt="" /> Bun |
| Language | <img src="docs/icons/typescript.svg" width="16" alt="" /> TypeScript (strict) |
| UI | [OpenTUI](https://github.com/opentui/opentui) — React rendered in the terminal |
| AI SDK | [Vercel AI SDK](https://sdk.vercel.ai) |
| Providers | OpenRouter, OpenAI, Anthropic, Google Gemini, Ollama / LM Studio |
| Agent protocol | [Agent Client Protocol v1](https://agentclientprotocol.com) (stdio JSON-RPC) |
| Routing | React Router |
| Validation | Zod |

## Development

```bash
git clone https://github.com/loayabdalslam/racore.git
cd racore/packages/cli
npm install

npm run dev      # watch mode
npm run build    # bundle to dist/
npm test         # 114 tests
```

Single test:

```bash
node ../../scripts/run-bun.mjs test src/lib/<file>.test.ts
```

Regenerate README screenshots (uses the real components via OpenTUI's test renderer):

```bash
cd packages/cli && bun scripts/capture-screens.tsx
python ../../scripts/render-frames.py
```

### Publishing

```bash
npm run version:minor   # or patch / major
npm publish --workspace @loai/racore-cli --access public
```

### Dependency & security policy

- `npm audit` reports **0 vulnerabilities** across the workspace; the lockfile is regenerated from a clean install.
- Runtime dependencies stay on current releases (AI SDK 7, Zod 4, React Router 8, Next 16, OpenTUI 0.6).
- Every change is gated by `tsc --noEmit` (0 errors), 114 unit tests, the CLI bundle, and the Next web build.
- Re-run `npm audit` and `npm ci` after pulling to verify the tree.

## Benchmark

<img width="1536" height="1024" alt="R'a Core benchmark" src="https://github.com/user-attachments/assets/0c5c3c23-a7fd-4ac4-9166-961e6d9cd01e" />

## License

[MIT](LICENSE)

<div align="center">
  <sub>Built for people who live in a terminal and refuse to babysit their agent.</sub><br/>
  <sub>If R'a Core saves you a context switch, a ⭐ helps a lot.</sub>
</div>
