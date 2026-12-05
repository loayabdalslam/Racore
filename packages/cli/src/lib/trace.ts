/**
 * Turn tracing: every agent turn writes a structured, append-only JSONL trace.
 *
 * The trace is the answer to "why did the agent stop here?" - it records the
 * plan, every model request and streaming error, every retry, every tool call
 * with its result size, todo snapshots, continuation rounds, and a final
 * stop-reason summary. Traces live outside the session file so they survive
 * compaction and can be read after a crash.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { getProjectPaths } from "./app-paths";

export type TraceEventType =
  | "turn.start"
  | "turn.end"
  | "round.start"
  | "round.end"
  | "model.request"
  | "model.response"
  | "model.retry"
  | "model.error"
  | "step"
  | "tool.call"
  | "tool.result"
  | "todo.snapshot"
  | "continuation"
  | "stall"
  | "abort"
  | "error"
  | "note";

export type TraceEvent = {
  seq: number;
  ts: number;
  type: TraceEventType;
  data: Record<string, unknown>;
};

export type TraceHandle = {
  readonly id: string;
  /** Absolute JSONL path, or null when tracing is disabled/unwritable. */
  readonly path: string | null;
  readonly startedAt: number;
  readonly events: TraceEvent[];
  readonly ended: boolean;
  event(type: TraceEventType, data?: Record<string, unknown>): void;
  end(summary: Record<string, unknown>): void;
  /** Human-readable one-line-per-event rendering, for the /trace UI. */
  toLines(): string[];
};

export type TraceFileInfo = {
  id: string;
  path: string;
  mtimeMs: number;
  size: number;
};

export type TraceSummary = {
  id: string;
  startedAt: number | null;
  durationMs: number | null;
  stopReason: string | null;
  rounds: number;
  modelRequests: number;
  retries: number;
  errors: number;
  toolCalls: number;
  events: number;
  label: string | null;
};

function traceDirectory(override?: string) {
  return override ?? process.env["RACORE_TRACE_DIR"] ?? getProjectPaths().traces;
}

function safeId(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 120);
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export { stringifyError as describeError };

function formatEventLine(event: TraceEvent) {
  const time = new Date(event.ts).toISOString().slice(11, 23);
  const details = Object.entries(event.data)
    .map(([key, value]) => {
      const rendered = typeof value === "string" ? value : JSON.stringify(value);
      const short = rendered.length > 160 ? `${rendered.slice(0, 157)}...` : rendered;
      return `${key}=${short}`;
    })
    .join(" ");
  return `${time} ${event.type}${details ? ` ${details}` : ""}`;
}

let activeTrace: TraceHandle | null = null;

export function getActiveTrace(): TraceHandle | null {
  return activeTrace;
}

export function startTrace(options: {
  kind?: string;
  label?: string;
  sessionId?: string;
  meta?: Record<string, unknown>;
  persist?: boolean;
  dir?: string;
} = {}): TraceHandle {
  const startedAt = Date.now();
  let filePath: string | null = null;

  if (options.persist !== false) {
    try {
      const directory = traceDirectory(options.dir);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const id = `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}-${safeId(
        options.kind ?? "turn",
      )}-${Math.random().toString(36).slice(2, 8)}.jsonl`;
      filePath = join(directory, id);
    } catch {
      filePath = null;
    }
  }

  const events: TraceEvent[] = [];
  let ended = false;

  const write = (event: TraceEvent) => {
    if (!filePath) return;
    try {
      appendFileSync(filePath, `${JSON.stringify(event)}\n`, "utf8");
    } catch {
      // Tracing must never break the turn.
    }
  };

  const handle: TraceHandle = {
    id: filePath ? filePath.split(/[\\/]/).pop()!.replace(/\.jsonl$/, "") : `memory-${startedAt}`,
    path: filePath,
    startedAt,
    events,
    get ended() {
      return ended;
    },
    event(type, data = {}) {
      const event: TraceEvent = { seq: events.length + 1, ts: Date.now(), type, data };
      events.push(event);
      write(event);
    },
    end(summary) {
      if (ended) return;
      ended = true;
      const event: TraceEvent = {
        seq: events.length + 1,
        ts: Date.now(),
        type: "turn.end",
        data: { ...summary, durationMs: Date.now() - startedAt },
      };
      events.push(event);
      write(event);
    },
    toLines() {
      return events.map(formatEventLine);
    },
  };

  handle.event("turn.start", {
    ...(options.meta ?? {}),
    kind: options.kind ?? "turn",
    label: options.label,
    sessionId: options.sessionId,
  });
  activeTrace = handle;
  return handle;
}

/** Convenience wrapper so callers can trace a whole turn without bookkeeping. */
export function withTrace<T>(
  options: Parameters<typeof startTrace>[0],
  run: (trace: TraceHandle) => Promise<T>,
): Promise<T> {
  const trace = startTrace(options);
  return run(trace);
}

export function listTraceFiles(limit = 20): TraceFileInfo[] {
  const directory = traceDirectory();
  if (!existsSync(directory)) return [];

  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => {
        const path = join(directory, name);
        const stats = statSync(path);
        return {
          id: name.replace(/\.jsonl$/, ""),
          path,
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, limit);
  } catch {
    return [];
  }
}

export function readTraceFile(path: string): TraceEvent[] {
  try {
    return readFileSync(path, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as TraceEvent)
      .filter((event) => typeof event.type === "string" && typeof event.ts === "number");
  } catch {
    return [];
  }
}

export function getLatestTraceEvents(): { path: string | null; events: TraceEvent[] } {
  const latest = listTraceFiles(1)[0];
  if (!latest) return { path: null, events: [] };
  return { path: latest.path, events: readTraceFile(latest.path) };
}

export function summarizeTrace(events: TraceEvent[], id = "trace"): TraceSummary {
  const summary: TraceSummary = {
    id,
    startedAt: null,
    durationMs: null,
    stopReason: null,
    rounds: 0,
    modelRequests: 0,
    retries: 0,
    errors: 0,
    toolCalls: 0,
    events: events.length,
    label: null,
  };

  for (const event of events) {
    if (event.type === "turn.start") {
      summary.startedAt = event.ts;
      if (typeof event.data["label"] === "string") summary.label = event.data["label"];
    }
    if (event.type === "round.start") summary.rounds += 1;
    if (event.type === "model.request") summary.modelRequests += 1;
    if (event.type === "model.retry") summary.retries += 1;
    if (event.type === "model.error" || event.type === "error") summary.errors += 1;
    if (event.type === "tool.call") summary.toolCalls += 1;
    if (event.type === "turn.end") {
      if (typeof event.data["stopReason"] === "string") {
        summary.stopReason = event.data["stopReason"];
      }
      summary.durationMs =
        typeof event.data["durationMs"] === "number" ? event.data["durationMs"] : null;
    }
  }

  return summary;
}

export function formatTraceSummary(summary: TraceSummary): string {
  const parts = [
    `rounds ${summary.rounds}`,
    `model calls ${summary.modelRequests}`,
    `tool calls ${summary.toolCalls}`,
  ];
  if (summary.retries > 0) parts.push(`retries ${summary.retries}`);
  if (summary.errors > 0) parts.push(`errors ${summary.errors}`);
  if (summary.stopReason) parts.push(`stop: ${summary.stopReason}`);
  if (summary.durationMs != null) parts.push(`${(summary.durationMs / 1000).toFixed(1)}s`);
  return parts.join(" | ");
}
