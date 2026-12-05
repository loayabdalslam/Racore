# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Overview

This repository contains the source for **R'a Core CLI**, a standalone terminal-based AI coding assistant.  
The project is structured as a **monorepo** with the main application implemented in:

```
packages/cli/
```

The CLI is built using:

- **Bun** (via a wrapper script `scripts/run-bun.mjs`)
- **React** (rendered via the OpenTUI framework)
- **TypeScript ES modules**
- **ai-sdk** and **OpenAI client** for model interactions
- **React Router** for screen navigation inside the TUI

The application compiles to a distributable CLI binary exposed as:

```
racore
```

## Key Development Commands

All commands are run from:

```
packages/cli/
```

### Development Mode (with file watching)

```
npm run dev
```

This uses Bun to run `src/index.tsx` in watch mode.

### Build

```
npm run build
```

Produces the CLI output in `packages/cli/dist/` for publishing.

### Run Tests

```
npm test
```

All tests are located at:

```
src/lib/*.test.ts
```

### Run a Single Test

```
node ../../scripts/run-bun.mjs test src/lib/<test-file>.test.ts
```

Replace `<test-file>` with the name of a test to run only that file.

## High-Level Architecture

### 1. Entry Point

```
packages/cli/src/index.tsx
```

This bootstraps:

- Providers (theme, dialogs, keyboard layer, toast, prompt config)
- The root layout
- The router for screen navigation

The CLI is effectively a **React application rendered in the terminal via OpenTUI**.

### 2. Screens (Application States)

Screens represent high-level flows:

```
src/screens/
  home.tsx
  config.tsx
  provider.tsx
  provider-screen.tsx
  new-session.tsx
  session.tsx
  onboarding.tsx
  releases.tsx
```

Each screen manages its own data loading and UI interactions.  
This is the primary place to make changes when altering user flows.

### 3. UI Components

Components live in:

```
src/components/
```

Important groups:

- **dialogs/**: Modal UI for configuration, provider selection, model selection, API keys, font size, theme, sessions, agents.
- **messages/**: User and bot message components for session rendering.
- **command-menu/**: UI and command definitions for palette-like features.
- **app-shell.tsx**: Global layout wrapper including header, status bar, and child routing.
- **input-bar.tsx**: The primary user input interaction component.
- **session-shell.tsx**: Handles rendering and streaming AI responses inside a session.

These components are built atop OpenTUI primitives.

### 4. Providers (App-wide State)

Under:

```
src/providers/
```

Key providers include:

- **theme/** — manages color theme and font sizing.
- **dialog/** — global modal stack.
- **keyboard-layer/** — keybinding layers (intercepts key events).
- **toast/** — notifications.
- **prompt-config/** — model + provider configuration used by session chat logic.

These act as React context providers and unify behavior across screens.

### 5. Core Logic (Chat, Config, Services)

Most non-UI logic lives in:

```
src/lib/
```

Notable files:

- **chat-service.ts** — Orchestrates model requests, streaming responses, and builds the system prompt from four protocols (speed, task plan, completion, skills). Auto-injects relevant skills into the prompt based on task context.
- **agent-accelerator.ts** — Intent controller: classifies tasks (bug/feature/refactor/docs/config/test/UI), assesses risk, selects candidate files from the repo index, suggests verification commands, and builds acceleration strategies.
- **local-tools.ts** — Implements all 21+ built-in tools including file ops, git, skills, task management, verification, and web fetch.
- **tool-registry.ts** — Mode-aware tool registry that assembles the toolset per turn (CORE_TOOLS + PLANNING_TOOLS + HEAVY_TOOLS + MCP tools).
- **skills.ts** — Skills system: stores/retrieves reusable expertise packs as markdown files. Includes `findRelevantSkills()` for auto-injection and `createSkill()` for the skill creator.
- **todo-store.ts** — Task list with reactive listeners. Powers the task plan protocol with `getPendingTodos()`, `getInProgressTodos()`, and `getTodoStats()`.
- **config-store.ts** — Reads/writes persistent CLI config (providers, keys, settings).
- **app-paths.ts** — Storage layout: global state in `~/.racore` (auth, config, models, preferences, usage, agent catalog, worktrees) and per-project state in `<project>/.racore` (sessions, traces, races, cache, checkpoints, skills, commands, `mcp.json`). `RACORE_HOME` / `RACORE_PROJECT_ROOT` override the roots.
- **models.ts** — Defines available model configurations, providers, metadata, and validation.
- **mcp.ts** — MCP server integration for external tool providers.
- **agents/** — Local agent mesh: `discovery.ts` finds agent CLIs and AI IDEs plus their models, `registry.ts` caches them in `~/.racore/agents.json`, `acp-client.ts` speaks the Agent Client Protocol over stdio, `launch.ts` normalizes Windows `.cmd` shims, `turn.ts` runs a chat turn through an external agent, `status-protocol.ts` emits the `racore.cli-status/v1` document.
- **trace.ts** — Append-only JSONL turn traces in `~/.racore/traces` (model calls, retries, steps, tool calls, stop reason).
- **retry.ts** — Shared retry policy for transient provider failures.
- **branch-runner.ts / branch-store.ts** — Parallel "branch race" attempts in isolated git worktrees with scoring and winner apply.
- **checkpoint-store.ts** — Automatic file snapshots before edits with restore capability.
- **tests** for corresponding modules.

This directory contains the bulk of the system's behavior that integrates the API, session logic, task management, skills, and persisted user environment.

### 6. Auto-Continue Engine (Hooks)

```
src/hooks/use-chat.ts  ->  src/lib/agent-loop.ts
```

The auto-continue engine is the core mechanism that ensures the system **never stops until all tasks are done**:

- **`inspectTurn()`** — Decides whether the turn needs more work: unfinished todos (live store + last todo tool output), a truncated turn (`metadata.truncated` / `finishReason: "length"`), tool calls with no closing text, or an explicit continuation signal. A `## Final Report` heading wins over everything else.
- **`continueAgentLoop()`** — Submits continuation rounds (default cap 24, `tuning.maxContinuationRounds`), retries transient provider errors per round, and tracks progress by counting tool calls + todo state.
- **Stall detection** — Three consecutive no-progress rounds end the loop with `stopReason: "stalled"` and a user-visible notice instead of looping silently.
- **`abortRef`** — Allows user interruption via Escape key.
- **Trace** — Each turn writes JSONL to `~/.racore/traces`; `/trace` renders the newest one.

### 7. System Prompt Architecture

The system prompt is built from four protocols:

1. **Speed Protocol** — Fast workspace context, parallel batch tools, focused verification
2. **Task Plan Protocol** — AI-generated task decomposition, never duplicate existing tasks, batch parallel work
3. **Completion Protocol** — Never stop until all tasks done, write Final Report
4. **Skills Protocol** — Apply injected skills, use MCP tools for their domains, save new skills

### 8. Build & Publish Infrastructure

The CLI uses:

```
scripts/run-bun.mjs
```

This wrapper ensures Bun commands run consistently across environments.

Publishing happens with:

```
npm publish
```

(after running the build script automatically via `prepublishOnly`)

### 9. Binary Entry Point

The published CLI exposes:

```
bin/racore
```

which executes the compiled script under `dist/`.

## Cursor / Copilot / Other Rules

There are **no .cursor rules, no .cursorrules, and no GitHub Copilot instruction files** in this repository at the time of generation, so nothing additional is required here.