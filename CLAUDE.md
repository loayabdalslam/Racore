# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

**R'a Core CLI** (`@loai/racore-cli`) is a terminal-based AI coding assistant built as a React application rendered in the terminal via OpenTUI. The repo is an npm workspace monorepo with two packages: `packages/cli` (main app) and `packages/web` (marketing site). All active development is in `packages/cli`.

Tech stack: Bun runtime, React 19, TypeScript ES modules, `@opentui/react` (0.6) for TUI rendering, `ai` SDK 7 + `@ai-sdk/openai` 4 / `@openrouter/ai-sdk-provider` 3 for model calls, Zod 4, React Router 8 for screen navigation.

Runtime data is split: global state (auth, config, models, preferences, usage, agent catalog, worktrees) in `~/.racore/`, and per-project state (sessions, traces, races, cache, checkpoints, skills, commands, `mcp.json`) in `<project>/.racore/`. `RACORE_HOME` and `RACORE_PROJECT_ROOT` override the two roots.

## Development Commands

All commands run from the **repo root** unless noted.

```bash
# Install dependencies (first-time setup)
bun install

# Dev mode (watches packages/cli/src/index.tsx)
bun run dev:cli

# Build CLI to packages/cli/dist/
bun run build:cli

# Run all CLI tests
bun run test:cli

# Run a single test file (from packages/cli/)
node ../../scripts/run-bun.mjs test src/lib/<test-file>.test.ts

# Link CLI binary locally for manual testing
npm run link:cli

# Bump version (patch/minor/major) — updates packages/cli/package.json only
npm run version:patch
```

`scripts/run-bun.mjs` is a thin wrapper that ensures Bun commands run consistently across environments.

## Publishing

```bash
npm publish --workspace @loai/racore-cli --access public
```

`prepublishOnly` runs the build automatically. Update `CHANGELOG.md` before publishing.

## Architecture

### Entry point & routing

`packages/cli/src/index.tsx` bootstraps all React context providers and mounts the React Router router. Screens in `src/screens/` are the top-level route components — this is where to start when changing a user flow.

### Core logic (`src/lib/`)

This directory holds all non-UI behavior:

- **chat-service.ts** — Assembles the four-protocol system prompt (Speed / Task Plan / Completion / Skills) and orchestrates streaming model requests. Auto-injects relevant skills based on task context.
- **agent-accelerator.ts** — Pre-turn intent classifier: categorizes tasks (bug/feature/refactor/docs/config/test/UI), scores risk, selects candidate files from the repo index, and builds an acceleration strategy passed into the prompt.
- **local-tools.ts** — All 21+ built-in tools: file ops, git, task management, skills CRUD, verification, web fetch.
- **tool-registry.ts** — Assembles the active toolset per turn from `CORE_TOOLS + PLANNING_TOOLS + HEAVY_TOOLS` plus any MCP tools.
- **skills.ts** — Reusable expertise packs stored as markdown files. `findRelevantSkills()` handles auto-injection; `createSkill()` lets the agent persist new expertise.
- **todo-store.ts** — Reactive task list. `getPendingTodos()` / `getInProgressTodos()` drive the Task Plan protocol.
- **checkpoint-store.ts** — Snapshots files before edits; supports restore.
- **config-store.ts** — Persistent provider/key/settings config.
- **models.ts** — Model definitions, provider metadata, validation.
- **mcp.ts** — MCP server integration.
- **agents/** — Local agent mesh: `discovery.ts` (agent CLIs + AI IDEs + models), `registry.ts` (`~/.racore/agents.json`), `acp-client.ts` (Agent Client Protocol v1 over stdio), `launch.ts` (Windows `.cmd` shims), `turn.ts` (chat turns through an external agent), `status-protocol.ts` (`racore.cli-status/v1`).
- **trace.ts** — JSONL turn traces under `~/.racore/traces`; surfaced by `/trace`.
- **retry.ts** — Retry policy for transient provider errors.
- **branch-runner.ts**, **branch-store.ts** — Parallel branch races in git worktrees (`raceBranches` tool, `/threads`).

### Auto-continue engine (`src/hooks/use-chat.ts`)

After each assistant turn, `continueAgentLoop()` in `src/lib/agent-loop.ts` inspects the whole turn — unfinished todos, truncation (`metadata.truncated` / finish reason `length`), tool work with no closing text, and continuation signals — and submits continuation rounds until a Final Report appears. The default cap is 24 rounds; three consecutive no-progress rounds stop the loop with `stalled`. Escape sets `abortRef` to interrupt. Every turn writes a JSONL trace under `~/.racore/traces` (view with `/trace`).

### UI layer

- `src/components/app-shell.tsx` — Global layout (header, status bar, child routing).
- `src/components/session-shell.tsx` — Renders and streams AI responses.
- `src/components/input-bar.tsx` — Primary user input.
- `src/components/dialogs/` — Modal stack for config, provider/model selection, API keys, theme, sessions.
- `src/providers/` — React contexts for theme, dialog stack, keyboard layer, toasts, and prompt config.