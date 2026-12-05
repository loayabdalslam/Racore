/**
 * Shared types for the local agent mesh: discovered CLIs, IDEs, their models,
 * and the protocol surfaces they expose (ACP, CLI status).
 *
 * This module is intentionally dependency-free so discovery, the ACP client,
 * the registry, and the UI can all share it.
 */

export type AgentKind = "cli" | "ide";

export type DiscoveredModel = {
  /** Stable identifier passed back to the agent when a model is selected. */
  id: string;
  /** Human label when the source exposes one. */
  label?: string;
  /** Where the model came from: a probe output, config file, or extension manifest. */
  source: string;
  /** Upstream vendor when known (e.g. "anthropic", "openai"). */
  provider?: string;
};

export type AcpDescriptor = {
  /** True when the agent advertises or is known to expose the Agent Client Protocol. */
  supported: boolean;
  /** Command that starts the ACP server over stdio, if known. */
  command: string[] | null;
  /** npm package that provides the ACP adapter, when relevant. */
  packageName?: string;
  /** Why ACP is considered supported/unsupported, for the status protocol. */
  evidence?: string;
};

export type CliAgentInfo = {
  /** Stable slug, e.g. "claude", "codex", "gemini". */
  id: string;
  name: string;
  kind: "cli";
  /** Absolute path of the resolved executable, or null when not found. */
  executable: string | null;
  version: string | null;
  status: "available" | "missing" | "error";
  acp: AcpDescriptor;
  models: DiscoveredModel[];
  /** Environment variables the CLI reads for authentication. */
  envKeys: string[];
  detail?: string;
};

export type IdeExtensionInfo = {
  id: string;
  name: string;
  version?: string;
  /** Models the extension exposes, read from its manifest or settings. */
  models: DiscoveredModel[];
  /** True when the extension ships or can host an ACP agent. */
  acpCapable: boolean;
  detail?: string;
};

export type IdeInfo = {
  /** Stable slug, e.g. "vscode", "cursor", "windsurf", "zed", "jetbrains". */
  id: string;
  name: string;
  kind: "ide";
  installed: boolean;
  version: string | null;
  executable: string | null;
  /** Directory that holds user settings / extension state. */
  userDataDir: string | null;
  extensionsDir: string | null;
  aiExtensions: IdeExtensionInfo[];
  detail?: string;
};

export type AgentCatalog = {
  generatedAt: string;
  platform: string;
  clis: CliAgentInfo[];
  ides: IdeInfo[];
  warnings: string[];
};

export type AgentTarget = {
  /** "cli:<id>" or "ide:<id>". */
  id: string;
  name: string;
  kind: AgentKind;
  /** Null when the target is not launched over ACP. */
  acpCommand: string[] | null;
  models: DiscoveredModel[];
  defaultModel?: string;
};

export function toTargetId(kind: AgentKind, id: string) {
  return `${kind}:${id}`;
}

export function parseTargetId(targetId: string): { kind: AgentKind; id: string } | null {
  const separator = targetId.indexOf(":");
  if (separator <= 0) return null;

  const kind = targetId.slice(0, separator);
  const id = targetId.slice(separator + 1);
  if (!id) return null;
  if (kind !== "cli" && kind !== "ide") return null;

  return { kind, id };
}
