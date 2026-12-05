/**
 * Runs one chat turn through an external ACP agent (Claude Code, Codex, Gemini,
 * opencode, Copilot, ...) instead of the built-in OpenRouter model, so the CLI
 * can drive the agent tools that are already installed on the machine.
 */
import { existsSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { runAcpTurn } from "./acp-client";
import { getAgentTarget, resolveAcpCommand } from "./registry";
import type { DiscoveredModel } from "./types";

export type ExternalTurnParams = {
  targetId: string;
  prompt: string;
  cwd: string;
  onChunk?: (text: string) => void;
  onThought?: (text: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  model?: string | null;
};

export type ExternalTurnResult = {
  targetId: string;
  text: string;
  stopReason: string;
  durationMs: number;
  model: string | null;
  modelSelected?: boolean;
};

const WINDOWS_EXTENSIONS = [".exe", ".cmd", ".bat", ".ps1"];

function pathDirs(env: Record<string, string | undefined>) {
  return (env["PATH"] ?? env["Path"] ?? "")
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

/**
 * Windows cannot spawn `npx` without its extension, and ACP launchers are
 * usually npm shims. Resolve the first matching file so spawning is reliable.
 */
export function resolveLaunchExecutable(
  name: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const hasExtension = extname(name).length > 0;
  // On Windows prefer real executables/shim scripts over the extensionless
  // shell shim that npm also installs (which cannot be spawned directly).
  const candidates = hasExtension
    ? [name]
    : [WINDOWS_EXTENSIONS.map((extension) => `${name}${extension}`), name].flat();

  if (isAbsolute(name)) {
    return candidates.find((candidate) => existsSync(candidate)) ?? name;
  }

  for (const directory of pathDirs(env)) {
    for (const candidate of candidates) {
      const fullPath = join(directory, candidate);
      if (existsSync(fullPath)) return fullPath;
    }
  }

  return name;
}

export function getTargetModels(targetId: string): DiscoveredModel[] {
  return getAgentTarget(targetId)?.models ?? [];
}

export function buildAgentLaunchCommand(targetId: string): string[] | null {
  const command = resolveAcpCommand(targetId);
  if (!command || command.length === 0) return null;

  const [executable, ...args] = command;
  if (!executable) return null;

  return [resolveLaunchExecutable(executable), ...args];
}

export function formatAgentLaunchCommand(command: string[]) {
  return command
    .map((part) => (/\s/.test(part) ? `"${part}"` : part))
    .join(" ");
}

export async function runAgentTurn(params: ExternalTurnParams): Promise<ExternalTurnResult> {
  const target = getAgentTarget(params.targetId);
  if (!target) {
    throw new Error(
      `Unknown agent target "${params.targetId}". Run /agents to rescan the CLIs and IDEs on this machine.`,
    );
  }

  const command = buildAgentLaunchCommand(params.targetId);
  if (!command) {
    throw new Error(
      `${target.name} has no confirmed ACP launch command. Select a target that supports ACP, or install its ACP adapter (see /agents).`,
    );
  }

  const startedAt = Date.now();
  const result = await runAcpTurn({
    command,
    cwd: params.cwd,
    prompt: params.prompt,
    model: params.model ?? null,
    onChunk: params.onChunk,
    onThought: params.onThought,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? 300_000,
    env: params.env,
  });

  return {
    targetId: params.targetId,
    text: result.text,
    stopReason: result.stopReason,
    durationMs: Date.now() - startedAt,
    model: params.model ?? null,
    modelSelected: result.modelSelected,
  };
}

/** Directory of the running racore entrypoint, used for subprocess launches. */
export function getEntryDirectory() {
  return dirname(process.argv[1] ?? process.cwd());
}
