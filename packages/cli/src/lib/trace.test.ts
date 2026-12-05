import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatTraceSummary,
  getLatestTraceEvents,
  listTraceFiles,
  readTraceFile,
  startTrace,
  summarizeTrace,
} from "./trace";

const dirs: string[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "racore-trace-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("turn trace", () => {
  it("writes a JSONL file with ordered events and a summary", () => {
    const dir = tempDir();
    const trace = startTrace({ kind: "turn", label: "fix tests", sessionId: "s1", dir });
    trace.event("round.start", { round: 1, reason: "truncated" });
    trace.event("model.request", { model: "m" });
    trace.event("model.retry", { attempt: 1 });
    trace.event("tool.call", { name: "readFile" });
    trace.event("tool.call", { name: "editFile" });
    trace.end({ stopReason: "completed", continuationRounds: 1 });

    expect(trace.path).toBeTruthy();
    const lines = readFileSync(trace.path!, "utf8").trim().split("\n");
    expect(lines).toHaveLength(7);

    const events = readTraceFile(trace.path!);
    expect(events[0]?.type).toBe("turn.start");
    expect(events.at(-1)?.type).toBe("turn.end");

    const summary = summarizeTrace(events);
    expect(summary.stopReason).toBe("completed");
    expect(summary.rounds).toBe(1);
    expect(summary.modelRequests).toBe(1);
    expect(summary.retries).toBe(1);
    expect(summary.toolCalls).toBe(2);
    expect(formatTraceSummary(summary)).toContain("stop: completed");
  });

  it("is idempotent when end is called twice", () => {
    const trace = startTrace({ dir: tempDir() });
    trace.end({ stopReason: "stalled" });
    trace.end({ stopReason: "completed" });

    const events = readTraceFile(trace.path!);
    expect(events.filter((event) => event.type === "turn.end")).toHaveLength(1);
  });

  it("never throws when the directory cannot be written", () => {
    const trace = startTrace({ dir: "\u0000invalid" });
    expect(trace.path).toBeNull();
    expect(() => trace.event("note", { ok: true })).not.toThrow();
    trace.end({ stopReason: "completed" });
    expect(trace.events.length).toBe(3);
  });

  it("lists the newest traces first and can read the latest", () => {
    const dir = tempDir();
    startTrace({ kind: "one", dir }).end({ stopReason: "completed" });
    startTrace({ kind: "two", dir }).end({ stopReason: "completed" });

    process.env["RACORE_TRACE_DIR"] = dir;
    try {
      const files = listTraceFiles(5);
      expect(files.length).toBe(2);
      const latest = getLatestTraceEvents();
      expect(latest.events.length).toBeGreaterThan(0);
      expect(latest.path).toBe(files[0]?.path ?? latest.path);
    } finally {
      delete process.env["RACORE_TRACE_DIR"];
    }
  });
});
