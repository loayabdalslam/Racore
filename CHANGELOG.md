# Changelog

All notable changes to **R'a Core** should be documented in this file.

## 2.6.0 - Four-Enter onboarding, ACP models in the picker, live agent thinking, per-project state

### Onboarding
- **Enter always moves forward**: theme applies and advances, agents and login advance with defaults, and the fourth Enter finishes setup.
- The agents step keeps the built-in model by default and offers the ACP browser as an optional second row; login is optional (a "skip" row is the default).
- Step rows, counts and the four-press flow are unit-tested, including a real render test that presses Enter four times and lands on the home screen.

### ACP models and thinking
- **Session model selection**: `session/new` config options are captured; the selected model is applied with `session/set_config_option`, falling back to `session/set_model`.
- **`/models` lists discovered ACP models** next to built-in ones (section "ACP agents"); picking one activates that agent + model for BUILD / PLAN / ULTRA chat.
- **Live agent thinking**: `agent_thought_chunk` is streamed into the same thinking panel as built-in reasoning, and the trace records thought/model details.
- Status bar shows `acp · <target> · <model>` when an external agent is active.

### Per-project `.racore`
- **Global state** stays in `~/.racore` (auth, provider config, models, preferences, usage, agent catalog, worktrees, user skills/commands).
- **Project state** now lives in `<project>/.racore` (sessions, traces, races, cache, checkpoints, project skills/commands, `mcp.json`) with a self-ignoring `.gitignore`.
- `RACORE_HOME` and `RACORE_PROJECT_ROOT` override the global and project roots for tests and sandboxes.

### Tests
- **114 tests across 17 files**, adding: onboarding flow + UI render test, project path/session/trace isolation, ACP model selection and thinking stream, and an end-to-end "fix a real bug" task against a mock OpenAI-compatible model (asserts the file changed, project sessions/traces/checkpoints exist, and the trace is project-local).

## 2.5.1 - Dependency security overhaul (0 vulnerabilities) and type-clean build

### Security
- **`npm audit` is now clean**: 47 advisories (2 critical, 35 high, 4 moderate, 6 low) → **0**.
- **Critical/high fixes**: `next` 14.2.5 → 16.5.0 (all Next.js advisories), `react-router` 7 → 8.5.3, `zod` 3.25 → 4.6.7, `ws`/`shell-quote`/`postcss`/`nanoid`/`browserslist`/`source-map-js`/`postcss-selector-parser`/`baseline-browser-mapping`/`diff`/`file-type` resolved through the upgrade and a fresh lockfile.
- **`@opentui/core`/`@opentui/react`** 0.1.x → 0.6.8 removes the vulnerable Jimp/file-type tree while keeping the TUI rendering pixel-identical.
- **Fresh lockfile** generated from scratch; `npm ci`-friendly.

### Upgrades
- `ai` 6 → 7.1.1, `@ai-sdk/openai` 3 → 4.0.130, `@openrouter/ai-sdk-provider` 2 → 3.1.0, `react`/`react-dom` 19.2 → 19.3.1, `@ai-sdk/mcp` 2.0.110 added, `dotenv` 18, `date-fns` 4.4, `pretty-ms` 10, `next` 16.5, `@hcaptcha/react-hcaptcha` 2.2, `postcss` 8.5.34.
- **MCP migrated to AI SDK 7**: `experimental_createMCPClient`/`ai/mcp-stdio` → `createMCPClient` + `StdioMCPTransport` from `@ai-sdk/mcp`.
- **OpenTUI 0.6 API migration**: `color` → `fg`, text `backgroundColor` → `bg`, object `attributes` → `TextAttributes` bitmasks, `onClick` → `onMouseDown`, `attributes` props typed as numbers.
- **Theme aliases defined**: `accent`, `selectionText`, `modeBuild`, `focus` now exist on every theme (previously `undefined` at runtime).
- Removed dead `src/bin.ts` (unused, imported missing workspaces) and the broken `evals` script entry; workspaces trimmed to the packages that exist (`cli`, `web`).
- Build now externalizes OpenTUI's platform-native packages so `bun build` succeeds on every OS.

### Verified
- `npm audit` → **0 vulnerabilities**; `tsc --noEmit` → **0 errors** (was 144 after the upgrades, ~200 before).
- 97 unit tests pass; CLI bundle, headless runner, and `agents status` work; Next web app builds; end-to-end turn (tool call → todo → final report → trace) verified against a mock OpenAI-compatible model.
- README screenshots regenerated from the real TUI on the new renderer.

## 2.5.0 - Local agent mesh (ACP), reliable completion, traces, branch races

### Local agent mesh
- **Agent CLI + AI IDE discovery**: scans PATH for 17 agent CLIs (Claude Code, Codex, Gemini, opencode, Copilot, Qwen, Cursor, Aider, Goose, Amp, Crush, Cline, Kilo, Junie, kiro, …) and for VS Code, Codium, Cursor, Windsurf, Zed, and JetBrains, including their AI extensions and the models those extensions expose. Results are cached in `~/.racore/agents.json`.
- **ACP client**: new stdio JSON-RPC client for the Agent Client Protocol v1 (`initialize`, `authenticate`, `session/new`, `session/prompt`, `session/cancel`, `session/update`, `session/request_permission`, `fs/*`). Windows `.cmd` shims are launched through `cmd.exe` so npm-installed agents work.
- **Chat through any detected ACP agent**: pick a target in `/agents` (also in Settings and onboarding) and turns stream from that agent instead of the built-in model. Headless: `--agent <target>` and `--agent-model <id>`.
- **CLI Status Protocol**: `racore agents status [--json] [--scan]` emits the versioned `racore.cli-status/v1` document.

### Reliable completion
- **Truncation-aware auto-continue**: a turn cut off by the step budget or output limit resumes instead of ending; tool work with no closing message also continues.
- **Stall detection**: consecutive no-progress rounds stop with `stalled` and a clear notice instead of spinning to the round cap.
- **Higher step budgets**: BUILD 16, ULTRA 32, PLAN 6 (override with `RACORE_MAX_STEPS`).
- **Provider retries**: 429/5xx/stream-drop/no-output failures retry with exponential backoff and are recorded in the trace.
- **Structured turn traces**: JSONL in `~/.racore/traces` with model calls, retries, steps, tool calls, todo snapshots, continuation rounds, and the stop reason; view with `/trace`, included as `tracePath` in headless JSON.

### Branch races (trial and error across parallel paths)
- **`raceBranches` tool (ULTRA)**: attempts one task in 2–4 isolated git worktrees in parallel using different models, scores each attempt (completion, diff size, speed), keeps the winner, and can apply it.
- **`/threads`**: live view of the parallel attempts with status, diff, score, and one-click apply.
- **Inject-safe engine**: race orchestration is dependency-injected and covered by unit tests (planning, scoring, winner selection, apply, non-git handling).

### Docs & release
- **Rewritten README**: hero, badges, provider/agent icon tables, real TUI screenshots (onboarding, home, agents, config), completion and branch-race diagrams, protocol documentation.
- **Screenshots from the real components**: `packages/cli/scripts/capture-screens.tsx` renders the actual screens through OpenTUI's test renderer and `scripts/render-frames.py` turns the captured frames into PNGs.
- **Version bump**: 2.4.5 → 2.5.0

## 2.4.0 - AI-generated task decomposition, auto-continue, skills, and speed

- **AI-generated task decomposition**: Tasks are now generated by the prompt, not hardcoded. Any prompt goes to a parallel tasks section with real task splitting and per-task completion signs.
- **Auto-continue engine**: The system never stops until every task is completed. An intent controller detects pending tasks and automatically continues until all are done, then writes a Final Report.
- **Skills system**: Added `listSkills`, `useSkill`, and `createSkill` tools. Skills are reusable expertise packs stored as markdown files. Relevant skills are auto-injected into the system prompt based on task context.
- **Skill creator**: After solving a novel, repeatable problem, the agent can save it as a skill for future runs.
- **MCP integration**: MCP tools are used in the right scenarios (databases, browsers, issue trackers) with proper domain routing.
- **System prompt rework**: Added speed protocol, task plan protocol, completion protocol, and skills protocol. The system prompt is never broken and works correctly with task planning.
- **Speed optimizations**: Fast workspace context, parallel batch tools, and focused verification for maximum speed.
- **Version bump**: 2.3.0 → 2.4.0

## 1.0.0 - Standalone rewrite

- Rebranded the product to **R'a Core**
- Removed server, shared, and database packages
- Switched to local session, config, auth, and theme persistence under `~/.racore/`
- Added OpenAI/Codex and OpenRouter provider configuration
- Added a dedicated configuration screen
- Added npm onboarding, releases screen, and npm update checking
