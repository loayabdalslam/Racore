import { getProviderModels } from "../../lib/models";
import { getAgentTargets } from "../../lib/agents/registry";
import { performSelfUpdate } from "../../lib/self-update";
import { emitSessionAction } from "../../lib/session-actions";
import {
  AgentsDialogContent,
  ModelsDialogContent,
  SessionsDialogContent,
  ThemeDialogContent,
  McpDialogContent,
  SkillsDialogContent,
  TraceDialogContent,
  ThreadsDialogContent,
} from "../dialogs";
import type { Command } from "./types";

export const COMMANDS: Command[] = [
  {
    name: "new",
    description: "Start a new conversation",
    value: "/new",
    action: (ctx) => {
      ctx.navigate("/");
    },
  },
  {
    name: "config",
    description: "Open provider and model configuration",
    value: "/config",
    action: (ctx) => {
      ctx.navigate("/config");
    },
  },
  {
    name: "onboarding",
    description: "Show setup and npm publish onboarding",
    value: "/onboarding",
    action: (ctx) => {
      ctx.navigate("/onboarding");
    },
  },
  {
    name: "releases",
    description: "Show version history and changelog",
    value: "/releases",
    action: (ctx) => {
      ctx.navigate("/releases");
    },
  },
  {
    name: "update",
    description: "Update the global CLI directly from npm",
    value: "/update",
    action: async (ctx) => {
      ctx.toast.show({ message: "Updating R'a Core from npm..." });
      const result = await performSelfUpdate();
      ctx.toast.show({
        variant: result.ok ? "success" : "error",
        duration: result.ok ? 6000 : 8000,
        message: result.message,
      });
    },
  },
  {
    name: "mode",
    description: "Switch Normal, Plan, and Ultra modes",
    value: "/mode",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Select Mode",
        children: <AgentsDialogContent currentMode={ctx.mode} onSelectMode={ctx.setMode} />,
      });
    },
  },
  {
    name: "agents",
    description: "Detect local agent CLIs and IDEs (ACP) and run their models",
    value: "/agents",
    action: (ctx) => {
      ctx.navigate("/agents");
    },
  },
  {
    name: "trace",
    description: "Show the last turn trace: steps, retries, tool calls, stop reason",
    value: "/trace",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Last Turn Trace",
        children: <TraceDialogContent />,
      });
    },
  },
  {
    name: "threads",
    description: "Watch parallel branch attempts and apply the best result",
    value: "/threads",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Parallel Threads",
        children: <ThreadsDialogContent />,
      });
    },
  },
  {
    name: "models",
    description: "Pick a built-in model or a model exposed by a local ACP agent",
    value: "/models",
    action: (ctx) => {
      const builtin = getProviderModels(ctx.provider).map((model) => ({
        value: `builtin::${model.id}`,
        label: model.id,
        section: `Built-in · ${ctx.provider}`,
      }));

      const acp = getAgentTargets()
        .filter((target) => target.acpCommand && target.models.length > 0)
        .flatMap((target) =>
          target.models.map((model) => ({
            value: `acp::${target.id}::${model.id}`,
            label: `${target.name} · ${model.id}`,
            section: "ACP agents (detected)",
          })),
        );

      ctx.dialog.open({
        title: "Select Model",
        children: (
          <ModelsDialogContent
            options={[...acp, ...builtin]}
            onSelectModel={(value) => {
              if (value.startsWith("acp::")) {
                const rest = value.slice("acp::".length);
                const separator = rest.indexOf("::");
                const targetId = separator === -1 ? "" : rest.slice(0, separator);
                const modelId = separator === -1 ? "" : rest.slice(separator + 2);
                if (!targetId || !modelId) return;
                ctx.setAgentTarget(targetId);
                ctx.setAgentModel(modelId);
                ctx.toast.show({
                  variant: "success",
                  message: `Chat now uses ${targetId.replace(":", " / ")} · ${modelId}`,
                });
                return;
              }

              if (value.startsWith("builtin::")) {
                ctx.setAgentTarget(null);
                ctx.setAgentModel(null);
                ctx.setModel(value.slice("builtin::".length));
              }
            }}
          />
        ),
      });
    },
  },
  {
    name: "sessions",
    description: "Browse past local sessions",
    value: "/sessions",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Sessions",
        children: <SessionsDialogContent />,
      });
    },
  },
  {
    name: "theme",
    description: "Change color theme",
    value: "/theme",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Select Theme",
        children: <ThemeDialogContent />,
      });
    },
  },
  {
    name: "mcp",
    description: "Manage MCP servers and tools",
    value: "/mcp",
    action: (ctx) => {
      ctx.dialog.open({
        title: "MCP Servers",
        children: <McpDialogContent />,
      });
    },
  },
  {
    name: "skills",
    description: "Manage skills and expertise packs",
    value: "/skills",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Skills",
        children: <SkillsDialogContent />,
      });
    },
  },
  {
    name: "compact",
    description: "Compact the current conversation to free context window",
    value: "/compact",
    action: (ctx) => {
      emitSessionAction("compact");
      ctx.toast.show({ variant: "success", message: "Conversation context compacted" });
    },
  },
  {
    name: "usage",
    description: "View token usage, cost, and session statistics",
    value: "/usage",
    action: (ctx) => {
      ctx.navigate("/usage");
    },
  },
  {
    name: "exit",
    description: "Quit the application",
    value: "/exit",
    action: (ctx) => {
      ctx.exit();
    },
  },
];
