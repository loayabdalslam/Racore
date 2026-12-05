import { useMemo } from "react";
import { TextAttributes } from "@opentui/core";
import { formatTraceSummary, getLatestTraceEvents, summarizeTrace } from "../../lib/trace";
import { useTheme } from "../../providers/theme";

/**
 * `/trace` - shows the newest turn trace so a stop can be explained without
 * reading files by hand. The JSONL file is still the source of truth.
 */
export function TraceDialogContent() {
  const { colors } = useTheme();
  const { path, events } = useMemo(() => getLatestTraceEvents(), []);

  if (!path || events.length === 0) {
    return (
      <box flexDirection="column" gap={1} padding={1}>
        <text fg={colors.dimSeparator}>
          No trace recorded yet. Traces are written to ~/.racore/traces when a turn runs.
        </text>
      </box>
    );
  }

  const summary = summarizeTrace(events, path);
  const recent = events.slice(-40);

  return (
    <box flexDirection="column" gap={1} padding={1}>
      <text attributes={TextAttributes.BOLD}>Turn trace</text>
      <text fg={colors.dimSeparator} wrapMode="word">
        {path}
      </text>
      <text fg={colors.info} wrapMode="word">
        {formatTraceSummary(summary)}
      </text>
      <box flexDirection="column" gap={0}>
        {recent.map((event) => {
          const time = new Date(event.ts).toISOString().slice(11, 19);
          const details = Object.entries(event.data)
            .filter(([, value]) => value !== undefined && value !== null && value !== "")
            .map(([key, value]) => {
              const rendered = typeof value === "string" ? value : JSON.stringify(value);
              return `${key}=${rendered.length > 90 ? `${rendered.slice(0, 87)}...` : rendered}`;
            })
            .join(" ");
          const isError = event.type === "model.error" || event.type === "error";
          const isRetry = event.type === "model.retry" || event.type === "stall";
          return (
            <text
              key={event.seq}
              fg={isError ? colors.error : isRetry ? colors.thinking : "white"}
              wrapMode="word"
            >
              {time} {event.type} {details}
            </text>
          );
        })}
      </box>
      <text fg={colors.dimSeparator}>Press Escape to close</text>
    </box>
  );
}
