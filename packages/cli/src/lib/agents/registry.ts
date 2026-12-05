/**
 * Persistent registry of local agent CLIs and IDEs.
 *
 * Discovery is expensive (PATH probes, extension manifests), so the catalog is
 * cached in ~/.racore/agents.json together with the user's choices: which
 * targets are enabled for chat, the model per target, and any launch override.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ensureGlobalDirectories, getGlobalPaths } from "../app-paths";
import { discoverAgents, type DiscoveryOptions } from "./discovery";
import { toTargetId, type AgentCatalog, type AgentTarget, type CliAgentInfo, type IdeInfo } from "./types";

export const AGENT_REGISTRY_VERSION = 1;

export type AgentTargetSettings = {
  enabled: boolean;
  model?: string | null;
  /** Overrides the discovered ACP launch command. */
  acpCommand?: string[] | null;
  lastStatus?: string;
  lastCheckedAt?: string;
};

export type AgentRegistryFile = {
  version: number;
  lastScanAt: string | null;
  targets: Record<string, AgentTargetSettings>;
  catalog: AgentCatalog | null;
};

const EMPTY_REGISTRY: AgentRegistryFile = {
  version: AGENT_REGISTRY_VERSION,
  lastScanAt: null,
  targets: {},
  catalog: null,
};

export function loadAgentRegistry(): AgentRegistryFile {
  try {
    if (!existsSync(getGlobalPaths().agents)) return { ...EMPTY_REGISTRY };
    const parsed = JSON.parse(readFileSync(getGlobalPaths().agents, "utf8")) as Partial<AgentRegistryFile>;
    return {
      version: AGENT_REGISTRY_VERSION,
      lastScanAt: typeof parsed.lastScanAt === "string" ? parsed.lastScanAt : null,
      targets: parsed.targets && typeof parsed.targets === "object" ? parsed.targets : {},
      catalog: parsed.catalog ?? null,
    };
  } catch {
    return { ...EMPTY_REGISTRY };
  }
}

export function saveAgentRegistry(registry: AgentRegistryFile) {
  ensureGlobalDirectories();
  writeFileSync(getGlobalPaths().agents, JSON.stringify(registry, null, 2), { encoding: "utf8", mode: 0o600 });
}

/** Run discovery, persist the catalog, and return it. Never throws. */
export function scanAgentCatalog(options?: DiscoveryOptions): AgentCatalog {
  let catalog: AgentCatalog;
  try {
    catalog = discoverAgents(options);
  } catch (error) {
    catalog = {
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      clis: [],
      ides: [],
      warnings: [error instanceof Error ? error.message : String(error)],
    };
  }

  try {
    const registry = loadAgentRegistry();
    const targets = { ...registry.targets };
    for (const target of catalogTargets(catalog)) {
      const existing = targets[target.id];
      targets[target.id] = {
        enabled: existing?.enabled ?? false,
        model: existing?.model ?? target.models[0]?.id ?? null,
        acpCommand: existing?.acpCommand ?? target.acpCommand,
        lastStatus: target.acpCommand ? "ready" : "no-acp",
        lastCheckedAt: catalog.generatedAt,
      };
    }

    saveAgentRegistry({
      version: AGENT_REGISTRY_VERSION,
      lastScanAt: catalog.generatedAt,
      targets,
      catalog,
    });
  } catch {
    // Cache persistence is best-effort; discovery results still return.
  }

  return catalog;
}

export function getAgentCatalog(): AgentCatalog | null {
  return loadAgentRegistry().catalog;
}

function cliTarget(cli: CliAgentInfo): AgentTarget {
  return {
    id: toTargetId("cli", cli.id),
    name: cli.name,
    kind: "cli",
    acpCommand: cli.acp.supported ? cli.acp.command : null,
    models: cli.models,
  };
}

function ideTarget(ide: IdeInfo): AgentTarget {
  return {
    id: toTargetId("ide", ide.id),
    name: ide.name,
    kind: "ide",
    acpCommand: null,
    models: ide.aiExtensions.flatMap((extension) => extension.models),
  };
}

export function catalogTargets(catalog: AgentCatalog): AgentTarget[] {
  return [
    ...catalog.clis.filter((cli) => cli.status === "available").map(cliTarget),
    ...catalog.ides.filter((ide) => ide.installed).map(ideTarget),
  ];
}

export function getAgentTargets(): AgentTarget[] {
  const catalog = getAgentCatalog();
  return catalog ? catalogTargets(catalog) : [];
}

export function getAgentTarget(targetId: string): AgentTarget | null {
  return getAgentTargets().find((target) => target.id === targetId) ?? null;
}

export function getEnabledAgentTargets(): AgentTarget[] {
  const registry = loadAgentRegistry();
  return getAgentTargets().filter((target) => registry.targets[target.id]?.enabled === true);
}

export function getTargetSettings(targetId: string): AgentTargetSettings | null {
  return loadAgentRegistry().targets[targetId] ?? null;
}

function updateTarget(targetId: string, updater: (current: AgentTargetSettings) => AgentTargetSettings) {
  const registry = loadAgentRegistry();
  const current: AgentTargetSettings =
    registry.targets[targetId] ?? { enabled: false, model: null, acpCommand: null };
  registry.targets[targetId] = updater(current);
  saveAgentRegistry(registry);
  return registry.targets[targetId];
}

export function setTargetEnabled(targetId: string, enabled: boolean) {
  return updateTarget(targetId, (current) => ({ ...current, enabled }));
}

export function setTargetModel(targetId: string, model: string) {
  return updateTarget(targetId, (current) => ({ ...current, model }));
}

export function setTargetAcpCommand(targetId: string, acpCommand: string[] | null) {
  return updateTarget(targetId, (current) => ({ ...current, acpCommand }));
}

/** Resolve the command that starts this target's ACP server, or null. */
export function resolveAcpCommand(targetId: string): string[] | null {
  const settings = getTargetSettings(targetId);
  if (settings?.acpCommand && settings.acpCommand.length > 0) return settings.acpCommand;
  return getAgentTarget(targetId)?.acpCommand ?? null;
}
