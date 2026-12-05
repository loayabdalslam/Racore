import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { AppShell } from "../components/app-shell";
import { ModelsDialogContent } from "../components/dialogs";
import {
  getAgentCatalog,
  loadAgentRegistry,
  scanAgentCatalog,
  setTargetEnabled,
  setTargetModel,
} from "../lib/agents/registry";
import { CLI_STATUS_PROTOCOL } from "../lib/agents/status-protocol";
import type { AgentCatalog } from "../lib/agents/types";
import { useDialog } from "../providers/dialog";
import { useKeyboardLayer } from "../providers/keyboard-layer";
import { usePromptConfig } from "../providers/prompt-config";
import { useTheme } from "../providers/theme";
import { useToast } from "../providers/toast";

type RowKind = "builtin" | "cli" | "ide";

type AgentRow = {
  key: string;
  kind: RowKind;
  targetId: string | null;
  title: string;
  status: string;
  detail: string;
  enabled: boolean;
  acpReady: boolean;
  modelCount: number;
};

const ROW_ID = "agent-row";
const STALE_AFTER_MS = 12 * 60 * 60 * 1000;

function isCatalogFresh(catalog: AgentCatalog | null) {
  if (!catalog) return false;
  const generated = Date.parse(catalog.generatedAt);
  return Number.isFinite(generated) && Date.now() - generated < STALE_AFTER_MS;
}

function buildRows(
  catalog: AgentCatalog | null,
  enabledTargets: Record<string, boolean>,
  activeTarget: string | null,
  builtinLabel: string,
): AgentRow[] {
  const rows: AgentRow[] = [
    {
      key: "builtin",
      kind: "builtin",
      targetId: null,
      title: `Built-in model · ${builtinLabel}`,
      status: activeTarget ? "inactive" : "active",
      detail: "Run turns through the configured provider model.",
      enabled: !activeTarget,
      acpReady: true,
      modelCount: 0,
    },
  ];

  if (!catalog) return rows;

  for (const cli of catalog.clis) {
    const targetId = `cli:${cli.id}`;
    const acpReady = cli.acp.supported && Boolean(cli.acp.command);
    // Keep the list short: missing CLIs only appear when already enabled.
    if (cli.status !== "available" && enabledTargets[targetId] !== true) continue;
    rows.push({
      key: targetId,
      kind: "cli",
      targetId,
      title: `${cli.name}${cli.version ? ` ${cli.version}` : ""}`,
      status: cli.status === "available" ? (acpReady ? "ACP ready" : "installed · no ACP") : cli.status,
      detail:
        cli.status === "missing"
          ? "Not installed (not found on PATH)."
          : acpReady
            ? `Launch: ${cli.acp.command?.join(" ") ?? ""}`
            : cli.acp.evidence ?? "No confirmed ACP mode.",
      enabled: enabledTargets[targetId] === true,
      acpReady,
      modelCount: cli.models.length,
    });
  }

  for (const ide of catalog.ides) {
    if (!ide.installed) continue;
    const targetId = `ide:${ide.id}`;
    const extensionNames = ide.aiExtensions.map((extension) => extension.name);
    rows.push({
      key: targetId,
      kind: "ide",
      targetId,
      title: `${ide.name}${ide.version ? ` ${ide.version}` : ""}`,
      status: ide.aiExtensions.length > 0 ? `${ide.aiExtensions.length} AI extensions` : "no AI extension",
      detail:
        extensionNames.length > 0
          ? extensionNames.slice(0, 4).join(", ")
          : "Install an AI extension to expose its models here.",
      enabled: enabledTargets[targetId] === true,
      acpReady: false,
      modelCount: ide.aiExtensions.reduce((sum, extension) => sum + extension.models.length, 0),
    });
  }

  return rows;
}

export function AgentsScreen() {
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const { isTopLayer } = useKeyboardLayer();
  const { colors, fontSize } = useTheme();
  const dimensions = useTerminalDimensions();
  const { provider, model, agentTarget, agentModel, setAgentTarget, setAgentModel } = usePromptConfig();
  const [catalog, setCatalog] = useState<AgentCatalog | null>(() => getAgentCatalog());
  const [enabledMap, setEnabledMap] = useState<Record<string, boolean>>(() => {
    const registry = loadAgentRegistry();
    return Object.fromEntries(
      Object.entries(registry.targets).map(([id, settings]) => [id, settings.enabled === true]),
    );
  });
  const [scanning, setScanning] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const contentHeight = Math.max(10, Math.min(22, dimensions.height - 14));

  const rescan = useCallback(() => {
    setScanning(true);
    setTimeout(() => {
      try {
        const next = scanAgentCatalog();
        setCatalog(next);
        const registry = loadAgentRegistry();
        setEnabledMap(
          Object.fromEntries(
            Object.entries(registry.targets).map(([id, settings]) => [id, settings.enabled === true]),
          ),
        );
        toast.show({
          variant: "success",
          message: `Found ${next.clis.filter((cli) => cli.status === "available").length} CLIs and ${
            next.ides.filter((ide) => ide.installed).length
          } IDEs.`,
        });
      } finally {
        setScanning(false);
      }
    }, 30);
  }, [toast]);

  useEffect(() => {
    if (isCatalogFresh(catalog)) return;
    rescan();
    // Only auto-scan when the cached catalog is stale or missing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(
    () => buildRows(catalog, enabledMap, agentTarget, `${provider} › ${agentModel ?? model}`),
    [agentModel, agentTarget, catalog, enabledMap, model, provider],
  );

  const openModelPicker = useCallback(
    (row: AgentRow) => {
      if (!row.targetId) return;
      const target = catalog
        ? [...catalog.clis.map((cli) => ({ id: `cli:${cli.id}`, models: cli.models }))].find(
            (item) => item.id === row.targetId,
          )
        : undefined;
      const models = target?.models ?? [];
      if (models.length === 0) {
        toast.show({ variant: "error", message: `${row.title} exposes no model list; it will use its default.` });
        return;
      }

      dialog.open({
        title: `Model for ${row.title}`,
        children: (
          <ModelsDialogContent
            options={models.map((entry) => ({
              value: entry.id,
              label: entry.label ?? entry.id,
            }))}
            onSelectModel={(modelId) => {
              setTargetModel(row.targetId!, modelId);
              if (agentTarget === row.targetId) setAgentModel(modelId);
            }}
          />
        ),
      });
    },
    [agentTarget, catalog, dialog, setAgentModel, toast],
  );

  const activateRow = useCallback(
    (row: AgentRow) => {
      if (row.kind === "builtin") {
        setAgentTarget(null);
        setAgentModel(null);
        toast.show({ variant: "success", message: "Chat uses the built-in model again." });
        return;
      }

      if (!row.targetId) return;

      if (!row.acpReady) {
        toast.show({
          variant: "error",
          message:
            row.kind === "ide"
              ? "IDEs expose models and extensions here, but their agents cannot be driven over ACP yet."
              : "This CLI has no confirmed ACP mode. Run it directly, or add an ACP launch command below.",
        });
        return;
      }

      if (agentTarget === row.targetId) {
        setAgentTarget(null);
        setAgentModel(null);
        return;
      }

      setTargetEnabled(row.targetId, true);
      setEnabledMap((current) => ({ ...current, [row.targetId!]: true }));
      const firstModel = catalog?.clis.find((cli) => `cli:${cli.id}` === row.targetId)?.models[0]?.id ?? null;
      setAgentTarget(row.targetId);
      setAgentModel(firstModel);
      toast.show({
        variant: "success",
        message: `Chat now runs through ${row.title} over ACP.`,
      });
    },
    [agentTarget, catalog, setAgentModel, setAgentTarget, toast],
  );

  useKeyboard((key) => {
    if (!isTopLayer("base")) return;

    if (key.name === "up") {
      key.preventDefault();
      setSelectedIndex((current) => Math.max(0, current - 1));
      return;
    }

    if (key.name === "down") {
      key.preventDefault();
      setSelectedIndex((current) => Math.min(Math.max(0, rows.length - 1), current + 1));
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      const row = rows[selectedIndex];
      if (row) activateRow(row);
      return;
    }

    if (key.name === "m") {
      key.preventDefault();
      const row = rows[selectedIndex];
      if (row) openModelPicker(row);
      return;
    }

    if (key.name === "r") {
      key.preventDefault();
      rescan();
      return;
    }

    if (key.name === "escape") {
      key.preventDefault();
      navigate("/config");
    }
  });

  const cliCount = catalog?.clis.filter((cli) => cli.status === "available").length ?? 0;
  const acpCount =
    catalog?.clis.filter((cli) => cli.status === "available" && cli.acp.supported && cli.acp.command)
      .length ?? 0;
  const ideCount = catalog?.ides.filter((ide) => ide.installed).length ?? 0;
  const scrollToElementId = `${ROW_ID}-${Math.min(selectedIndex, Math.max(0, rows.length - 1))}`;

  return (
    <AppShell
      maxWidth={fontSize === "Small" ? 92 : fontSize === "Large" ? 76 : 84}
      contentHeight={contentHeight}
      scrollToElementId={scrollToElementId}
      footer={
        <box flexDirection="row" gap={2}>
          <text fg={colors.info} onMouseDown={() => rescan()}>[Rescan r]</text>
          <text fg={colors.info} onMouseDown={() => navigate("/config")}>[Back]</text>
        </box>
      }
    >
      <box width="100%" justifyContent="center" id={`${ROW_ID}-top`}>
        <text attributes={TextAttributes.BOLD}>LOCAL AGENTS &amp; IDES</text>
      </box>
      <box width="100%" justifyContent="center">
        <text fg={colors.dimSeparator} wrapMode="word">
          {CLI_STATUS_PROTOCOL} · {cliCount} CLIs · {acpCount} ACP-ready · {ideCount} IDEs
          {scanning ? " · scanning..." : ""}
        </text>
      </box>

      {rows.map((row, index) => {
        const selected = selectedIndex === index;
        const active = row.kind === "builtin" ? !agentTarget : agentTarget === row.targetId;
        return (
          <box
            id={`${ROW_ID}-${index}`}
            key={row.key}
            width="100%"
            flexDirection="column"
            paddingX={2}
            paddingY={1}
            gap={0}
            backgroundColor={selected ? colors.selection : colors.dialogSurface}
            onMouseDown={() => {
              setSelectedIndex(index);
              activateRow(row);
            }}
          >
            <box width="100%" flexDirection="row" justifyContent="space-between" gap={1}>
              <text
                fg={selected ? "black" : active ? colors.primary : "white"}
                attributes={active || selected ? TextAttributes.BOLD : undefined}
                wrapMode="word"
              >
                {active ? "[*] " : "[ ] "}
                {row.title}
              </text>
              <text fg={selected ? "black" : row.acpReady ? colors.success : colors.dimSeparator}>
                {row.status}
                {row.modelCount > 0 ? ` · ${row.modelCount} models` : ""}
              </text>
            </box>
            <text fg={selected ? "black" : colors.dimSeparator} wrapMode="word">
              {row.detail}
            </text>
          </box>
        );
      })}

      {catalog && catalog.warnings.length > 0 ? (
        <box width="100%">
          <text fg={colors.dimSeparator} wrapMode="word">
            {catalog.warnings.slice(0, 2).join(" · ")}
          </text>
        </box>
      ) : null}

      <box width="100%" justifyContent="center" id={`${ROW_ID}-bottom`}>
        <text attributes={TextAttributes.DIM}>
          Enter selects the chat agent · m picks its model · r rescans · Esc back
        </text>
      </box>
    </AppShell>
  );
}
