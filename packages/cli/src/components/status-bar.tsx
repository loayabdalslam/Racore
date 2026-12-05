import { useEffect, useState } from "react";
import { TextAttributes } from "@opentui/core";
import { CLI_VERSION } from "../lib/app-info";
import { Mode } from "../lib/app-schema";
import {
  formatTokenCount,
  getContextUsage,
  subscribeContextUsage,
  type ContextUsage,
} from "../lib/context-usage-store";
import { getModeLabel } from "./dialogs/agents-dialog";
import { usePromptConfig } from "../providers/prompt-config";
import { useTheme } from "../providers/theme";

export function StatusBar() {
  const { mode, model, provider, agentTarget, agentModel } = usePromptConfig();
  const { colors } = useTheme();
  const [contextUsage, setContextUsage] = useState<ContextUsage>(() => getContextUsage());

  useEffect(() => subscribeContextUsage(setContextUsage), []);
  const modeLabel = getModeLabel(mode);
  const modeColor =
    mode === Mode.PLAN ? colors.planMode : mode === Mode.ULTRA ? colors.info : colors.primary;
  const activeModel = agentTarget
    ? `${agentTarget.replace(":", "/")} · ${agentModel ?? "default"}`
    : model;

  return (
    <box flexDirection="row" gap={1}>
      <text fg={modeColor}>{modeLabel}</text>
      <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>{">"}</text>
      <text>{agentTarget ? "acp" : provider}</text>
      <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>{">"}</text>
      <text>{activeModel}</text>
      <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>{">"}</text>
      <text attributes={TextAttributes.DIM}>v{CLI_VERSION}</text>
      {contextUsage.estimatedTokens > 0 ? (
        <>
          <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>{">"}</text>
          <text attributes={TextAttributes.DIM}>
            {formatTokenCount(contextUsage.estimatedTokens)} ctx{contextUsage.compacted ? " (compacted)" : ""}
          </text>
        </>
      ) : null}
    </box>
  );
}
