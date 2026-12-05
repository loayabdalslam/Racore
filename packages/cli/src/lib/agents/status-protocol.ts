/**
 * "CLI Status Protocol": a versioned, machine-readable snapshot of discovered
 * agents plus a plain-text renderer and a strict parser.
 *
 * This module is intentionally dependency-free so any tool (including other
 * languages) can consume the document and reproduce the text view.
 */

import { arch as hostArch, release as hostRelease } from "node:os";

import type { AgentCatalog, AgentKind, DiscoveredModel } from "./types";

export const CLI_STATUS_PROTOCOL = "racore.cli-status/v1";

const STATUS_HEADER = "R'a Core CLI status — protocol racore.cli-status/v1";
const MAX_LINE_LENGTH = 119;

export type CliStatusModel = {
  id: string;
  label?: string;
  source: string;
};

export type CliStatusAgent = {
  /** "cli:<id>". */
  id: string;
  name: string;
  kind: AgentKind;
  status: "available" | "missing" | "error";
  version: string | null;
  executable: string | null;
  acp: { supported: boolean; command: string[] | null; packageName?: string; evidence?: string };
  models: CliStatusModel[];
  defaultModel?: string;
};

export type CliStatusExtension = {
  id: string;
  name: string;
  version?: string;
  models: CliStatusModel[];
  acpCapable: boolean;
};

export type CliStatusIde = {
  /** "ide:<id>". */
  id: string;
  name: string;
  installed: boolean;
  version: string | null;
  executable: string | null;
  extensions: CliStatusExtension[];
};

export type CliStatusDocument = {
  protocol: typeof CLI_STATUS_PROTOCOL;
  generatedAt: string;
  racore: { version: string };
  host: { platform: string; release: string; arch: string; cwd: string };
  agents: CliStatusAgent[];
  ides: CliStatusIde[];
  summary: {
    agents: number;
    available: number;
    acp: number;
    ides: number;
    extensions: number;
    models: number;
  };
  warnings: string[];
};

export type StatusContext = {
  racoreVersion: string;
  platform?: string;
  release?: string;
  arch?: string;
  cwd?: string;
  defaultModelFor?: (targetId: string) => string | undefined;
};

/* -------------------------------------------------------------------------- */
/* Build                                                                      */
/* -------------------------------------------------------------------------- */

function toStatusModels(models: DiscoveredModel[]): CliStatusModel[] {
  return models.map((model) => ({
    id: model.id,
    ...(model.label ? { label: model.label } : {}),
    source: model.source,
  }));
}

function resolveDefaultModel(context: StatusContext, targetId: string): string | undefined {
  try {
    const value = context.defaultModelFor?.(targetId);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

function resolveGeneratedAt(catalog: AgentCatalog): string {
  return typeof catalog.generatedAt === "string" && catalog.generatedAt.trim()
    ? catalog.generatedAt
    : new Date().toISOString();
}

/**
 * Converts a discovery catalog into the wire document.
 * `summary.acp` counts ACP-capable agents that are actually available,
 * `summary.ides` counts installed IDEs, and `summary.models` counts unique ids.
 */
export function buildStatusDocument(catalog: AgentCatalog, context: StatusContext): CliStatusDocument {
  const agents: CliStatusAgent[] = catalog.clis.map((cli) => {
    const defaultModel = resolveDefaultModel(context, `cli:${cli.id}`);
    return {
      id: `cli:${cli.id}`,
      name: cli.name,
      kind: "cli",
      status: cli.status,
      version: cli.version,
      executable: cli.executable,
      acp: {
        supported: cli.acp.supported,
        command: cli.acp.command ? [...cli.acp.command] : null,
        ...(cli.acp.packageName ? { packageName: cli.acp.packageName } : {}),
        ...(cli.acp.evidence ? { evidence: cli.acp.evidence } : {}),
      },
      models: toStatusModels(cli.models),
      ...(defaultModel ? { defaultModel } : {}),
    };
  });

  const ides: CliStatusIde[] = catalog.ides.map((ide) => ({
    id: `ide:${ide.id}`,
    name: ide.name,
    installed: ide.installed,
    version: ide.version,
    executable: ide.executable,
    extensions: ide.aiExtensions.map((extension) => ({
      id: extension.id,
      name: extension.name,
      ...(extension.version ? { version: extension.version } : {}),
      models: toStatusModels(extension.models),
      acpCapable: extension.acpCapable,
    })),
  }));

  const available = agents.filter((agent) => agent.status === "available").length;
  const acp = agents.filter((agent) => agent.status === "available" && agent.acp.supported).length;
  const installedIdes = ides.filter((ide) => ide.installed);
  const extensions = installedIdes.reduce((total, ide) => total + ide.extensions.length, 0);

  const modelIds = new Set<string>();
  for (const agent of agents) for (const model of agent.models) modelIds.add(model.id);
  for (const ide of ides) {
    for (const extension of ide.extensions) {
      for (const model of extension.models) modelIds.add(model.id);
    }
  }

  return {
    protocol: CLI_STATUS_PROTOCOL,
    generatedAt: resolveGeneratedAt(catalog),
    racore: { version: context.racoreVersion },
    host: {
      platform: context.platform ?? process.platform,
      release: context.release ?? hostRelease(),
      arch: context.arch ?? hostArch(),
      cwd: context.cwd ?? process.cwd(),
    },
    agents,
    ides,
    summary: {
      agents: agents.length,
      available,
      acp,
      ides: installedIdes.length,
      extensions,
      models: modelIds.size,
    },
    warnings: Array.isArray(catalog.warnings) ? [...catalog.warnings] : [],
  };
}

/* -------------------------------------------------------------------------- */
/* Text rendering                                                             */
/* -------------------------------------------------------------------------- */

function padEnd(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function modelLabel(count: number): string {
  return `${count} ${count === 1 ? "model" : "models"}`;
}

function statusMarker(status: CliStatusAgent["status"]): string {
  if (status === "available") return "[x]";
  if (status === "error") return "[!]";
  return "[ ]";
}

function truncateLine(line: string): string {
  return line.length <= MAX_LINE_LENGTH ? line : `${line.slice(0, MAX_LINE_LENGTH - 3)}...`;
}

function renderAgentRow(agent: CliStatusAgent): string {
  const displayId = agent.id.startsWith("cli:") ? agent.id.slice(4) : agent.id;
  return [
    statusMarker(agent.status),
    padEnd(displayId, 16),
    padEnd(agent.version ?? "-", 14),
    padEnd(agent.acp.supported ? "acp" : "-", 4),
    padEnd(modelLabel(agent.models.length), 10),
    agent.executable ?? "-",
  ].join(" ");
}

function renderIdeRow(ide: CliStatusIde): string {
  const displayId = ide.id.startsWith("ide:") ? ide.id.slice(4) : ide.id;
  return [
    ide.installed ? "[x]" : "[ ]",
    padEnd(displayId, 16),
    padEnd(ide.version ?? "-", 14),
    padEnd(modelLabel(ide.extensions.length), 12),
    ide.executable ?? "-",
  ].join(" ");
}

function renderExtensionRow(extension: CliStatusExtension): string {
  return [
    "    -",
    padEnd(extension.id, 30),
    padEnd(extension.version ?? "-", 10),
    padEnd(extension.acpCapable ? "acp" : "-", 4),
    `${extension.models.length} models`,
  ].join(" ");
}

/** Renders aligned plain text for a terminal; every line stays under 120 chars. */
export function renderStatusText(document: CliStatusDocument): string {
  const lines: string[] = [];
  lines.push(STATUS_HEADER);
  lines.push(
    `generated ${document.generatedAt} · ${document.host.platform} ${document.host.release} · ${document.host.arch}`,
  );
  lines.push(`cwd ${document.host.cwd}`);
  lines.push("");

  lines.push("AGENTS");
  if (document.agents.length === 0) lines.push("  none");
  for (const agent of document.agents) lines.push(renderAgentRow(agent));

  lines.push("");
  lines.push("IDES");
  const installedIdes = document.ides.filter((ide) => ide.installed);
  if (installedIdes.length === 0) lines.push("  none detected");
  for (const ide of installedIdes) {
    lines.push(renderIdeRow(ide));
    for (const extension of ide.extensions) lines.push(renderExtensionRow(extension));
    if (ide.extensions.length === 0) lines.push("      no AI extensions detected");
  }
  const missingIdes = document.ides.filter((ide) => !ide.installed).map((ide) => ide.id);
  if (missingIdes.length > 0) lines.push(`  not installed: ${missingIdes.join(", ")}`);

  lines.push("");
  const { summary } = document;
  lines.push(
    `SUMMARY agents ${summary.available}/${summary.agents} available · acp ${summary.acp} · ides ${summary.ides} · extensions ${summary.extensions} · models ${summary.models}`,
  );

  if (document.warnings.length > 0) {
    lines.push("");
    lines.push("WARNINGS");
    for (const warning of document.warnings) lines.push(`  ! ${warning}`);
  }

  return lines.map(truncateLine).join("\n");
}

/* -------------------------------------------------------------------------- */
/* Parsing                                                                    */
/* -------------------------------------------------------------------------- */

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isStatusModel(value: unknown): value is CliStatusModel {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.source === "string" && isOptionalString(value.label);
}

function isStatusAcp(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.supported !== "boolean") return false;
  if (value.command !== null && !isStringArray(value.command)) return false;
  return isOptionalString(value.packageName) && isOptionalString(value.evidence);
}

function isStatusAgent(value: unknown): value is CliStatusAgent {
  if (!isRecord(value)) return false;
  const status = value.status;
  const statusValid = status === "available" || status === "missing" || status === "error";
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    (value.kind === "cli" || value.kind === "ide") &&
    statusValid &&
    (value.version === null || typeof value.version === "string") &&
    (value.executable === null || typeof value.executable === "string") &&
    isStatusAcp(value.acp) &&
    Array.isArray(value.models) &&
    value.models.every(isStatusModel) &&
    isOptionalString(value.defaultModel)
  );
}

function isStatusExtension(value: unknown): value is CliStatusExtension {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isOptionalString(value.version) &&
    Array.isArray(value.models) &&
    value.models.every(isStatusModel) &&
    typeof value.acpCapable === "boolean"
  );
}

function isStatusIde(value: unknown): value is CliStatusIde {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.installed === "boolean" &&
    (value.version === null || typeof value.version === "string") &&
    (value.executable === null || typeof value.executable === "string") &&
    Array.isArray(value.extensions) &&
    value.extensions.every(isStatusExtension)
  );
}

function isSummary(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = ["agents", "available", "acp", "ides", "extensions", "models"] as const;
  return keys.every((key) => typeof value[key] === "number" && Number.isFinite(value[key]));
}

/**
 * Parses a status document, returning null when the JSON, the protocol string,
 * or the document shape does not match this version of the protocol.
 */
export function parseStatusDocument(raw: string): CliStatusDocument | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.protocol !== CLI_STATUS_PROTOCOL) return null;
  if (typeof parsed.generatedAt !== "string") return null;
  if (!isRecord(parsed.racore) || typeof parsed.racore.version !== "string") return null;
  if (!isRecord(parsed.host)) return null;

  const host = parsed.host;
  if (
    typeof host.platform !== "string" ||
    typeof host.release !== "string" ||
    typeof host.arch !== "string" ||
    typeof host.cwd !== "string"
  ) {
    return null;
  }

  if (!Array.isArray(parsed.agents) || !parsed.agents.every(isStatusAgent)) return null;
  if (!Array.isArray(parsed.ides) || !parsed.ides.every(isStatusIde)) return null;
  if (!isSummary(parsed.summary)) return null;
  if (!isStringArray(parsed.warnings)) return null;

  return parsed as unknown as CliStatusDocument;
}
