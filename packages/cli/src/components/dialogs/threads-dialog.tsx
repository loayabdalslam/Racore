import { useEffect, useState } from "react";
import { TextAttributes } from "@opentui/core";
import { applyRaceWinner } from "../../lib/branch-runner";
import { getRaces, subscribeRaces, type Race } from "../../lib/branch-store";
import { useTheme } from "../../providers/theme";
import { useToast } from "../../providers/toast";

function statusColor(status: string, colors: { success: string; error: string; thinking: string; dimSeparator: string }) {
  if (status === "succeeded" || status === "completed") return colors.success;
  if (status === "failed" || status === "timeout") return colors.error;
  if (status === "running") return colors.thinking;
  return colors.dimSeparator;
}

/**
 * `/threads` - live view of the parallel attempts ("threads") the agent is
 * running for the same task, with scores, diffs, and a one-click apply.
 */
export function ThreadsDialogContent() {
  const { colors } = useTheme();
  const toast = useToast();
  const [races, setRaces] = useState<Race[]>(() => getRaces());

  useEffect(() => subscribeRaces(setRaces), []);

  if (races.length === 0) {
    return (
      <box flexDirection="column" gap={1} padding={1}>
        <text fg={colors.dimSeparator} wrapMode="word">
          No branch races yet. Ask the agent to try several approaches in Ultra mode; it calls
          raceBranches and the attempts appear here.
        </text>
      </box>
    );
  }

  return (
    <box flexDirection="column" gap={1} padding={1}>
      {races.slice(0, 3).map((race) => (
        <box key={race.id} flexDirection="column" gap={0}>
          <text attributes={TextAttributes.BOLD} wrapMode="word">
            {race.id} · {race.status} · {race.branches.length} threads
          </text>
          <text fg={colors.dimSeparator} wrapMode="word">
            {race.task.length > 160 ? `${race.task.slice(0, 157)}...` : race.task}
          </text>
          {race.branches.map((branch) => (
            <box key={branch.spec.id} flexDirection="row" gap={1} width="100%">
              <text fg={statusColor(branch.status, colors)}>[{branch.status}]</text>
              <text wrapMode="word">
                {branch.spec.id} {branch.spec.label} · score {branch.score} · {branch.diff.files}f +
                {branch.diff.insertions}/-{branch.diff.deletions}
                {branch.spec.id === race.winnerId ? " · WINNER" : ""}
              </text>
            </box>
          ))}
          {race.winnerId ? (
            <text
              fg={colors.info}
              onMouseDown={() => {
                const result = applyRaceWinner(race);
                toast.show({
                  variant: result.ok ? "success" : "error",
                  message: result.message,
                });
              }}
            >
              [apply winner {race.winnerId}]
            </text>
          ) : null}
        </box>
      ))}
      <text fg={colors.dimSeparator}>Press Escape to close</text>
    </box>
  );
}
