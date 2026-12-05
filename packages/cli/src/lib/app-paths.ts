import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Storage layout.
 *
 * Global state (per machine / per user) lives in `~/.racore`:
 * auth, provider config, model cache, theme preferences, usage, agent catalog.
 *
 * Project state lives in `<project>/.racore`, so every folder you open with
 * racore keeps its own sessions, traces, races, cache, checkpoints and skills.
 * `RACORE_HOME` overrides the global directory (tests, sandboxes).
 */

const DIR_NAME = ".racore";

export function getAppDir(): string {
  const override = process.env["RACORE_HOME"]?.trim();
  return override ? resolve(override) : join(homedir(), DIR_NAME);
}

export function getProjectRoot(cwd: string = process.cwd()): string {
  const override = process.env["RACORE_PROJECT_ROOT"]?.trim();
  return resolve(override || cwd);
}

export type GlobalPaths = {
  app: string;
  auth: string;
  config: string;
  models: string;
  preferences: string;
  usage: string;
  agents: string;
  skills: string;
  commands: string;
  worktrees: string;
};

export function getGlobalPaths(): GlobalPaths {
  const app = getAppDir();
  return {
    app,
    auth: join(app, "auth.json"),
    config: join(app, "config.json"),
    models: join(app, "models.json"),
    preferences: join(app, "preferences.json"),
    usage: join(app, "usage.json"),
    agents: join(app, "agents.json"),
    skills: join(app, "skills"),
    commands: join(app, "commands"),
    worktrees: join(app, "worktrees"),
  };
}

export type ProjectPaths = {
  root: string;
  sessions: string;
  traces: string;
  races: string;
  checkpoints: string;
  cache: string;
  skills: string;
  commands: string;
  mcpConfig: string;
  gitignore: string;
};

export function getProjectPaths(cwd: string = process.cwd()): ProjectPaths {
  const root = join(getProjectRoot(cwd), DIR_NAME);
  return {
    root,
    sessions: join(root, "sessions"),
    traces: join(root, "traces"),
    races: join(root, "races"),
    checkpoints: join(root, "checkpoints"),
    cache: join(root, "cache"),
    skills: join(root, "skills"),
    commands: join(root, "commands"),
    mcpConfig: join(root, "mcp.json"),
    gitignore: join(root, ".gitignore"),
  };
}

const PROJECT_IGNORE = [
  "# Racore project state: keep it out of git.",
  "*",
  "!.gitignore",
  "",
].join("\n");

export function ensureGlobalDirectories(): GlobalPaths {
  const paths = getGlobalPaths();
  mkdirSync(paths.app, { recursive: true, mode: 0o700 });
  return paths;
}

/** Create the project store and its self-ignoring .gitignore. */
export function ensureProjectDirectories(cwd: string = process.cwd()): ProjectPaths {
  const paths = getProjectPaths(cwd);
  for (const directory of [
    paths.root,
    paths.sessions,
    paths.traces,
    paths.races,
    paths.checkpoints,
    paths.cache,
    paths.skills,
    paths.commands,
  ]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  if (!existsSync(paths.gitignore)) {
    try {
      writeFileSync(paths.gitignore, PROJECT_IGNORE, "utf8");
    } catch {
      // Read-only project: state still works in memory.
    }
  }

  return paths;
}

/** Backwards-compatible alias used by older call sites. */
export function ensureAppDirectories(): void {
  ensureGlobalDirectories();
  ensureProjectDirectories();
}
