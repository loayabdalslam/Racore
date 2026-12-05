import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRaceWinner,
  pickWinner,
  planBranches,
  resolveRunnerCommand,
  runBranchRace,
  scoreBranch,
  type BranchResult,
  type BranchSpec,
  type RaceDeps,
} from "./branch-runner";

beforeAll(() => {
  process.env["RACORE_DISABLE_RACE_PERSIST"] = "1";
});

afterAll(() => {
  delete process.env["RACORE_DISABLE_RACE_PERSIST"];
});

const spec = (id: string, model: string, strategy: BranchSpec["strategy"] = "alternate-model"): BranchSpec => ({
  id,
  label: model,
  model,
  strategy,
});

function branch(overrides: Partial<BranchResult> = {}): BranchResult {
  return {
    spec: spec("b1", "m1"),
    status: "succeeded",
    worktreePath: "/tmp/wt",
    exitCode: 0,
    durationMs: 1_000,
    score: 0,
    diff: { files: 1, insertions: 5, deletions: 1 },
    tracePath: null,
    stopReason: "completed",
    outputTail: "",
    error: null,
    ...overrides,
  };
}

function fakeDeps(overrides: Partial<RaceDeps> = {}): RaceDeps {
  return {
    isRepository: () => true,
    async prepareWorktree(_root, raceId, branchSpec) {
      return join(tmpdir(), raceId, branchSpec.id);
    },
    cleanupWorktree: () => {},
    async runBranch() {
      return {
        exitCode: 0,
        outputTail: "done",
        stopReason: "completed",
        tracePath: "/tmp/trace.jsonl",
        timedOut: false,
        error: null,
      };
    },
    diffStat: () => ({ files: 2, insertions: 10, deletions: 3 }),
    applyPatch: () => ({ ok: true, message: "applied" }),
    now: () => Date.now(),
    ...overrides,
  };
}

describe("branch race planning", () => {
  it("deduplicates models and clamps the branch count", () => {
    const branches = planBranches({ models: ["a", "a", "b"], primaryModel: "a", count: 3 });
    expect(branches.map((entry) => entry.model)).toEqual(["a", "b", "a"]);
    expect(branches[0]?.strategy).toBe("primary");
    expect(planBranches({ models: [], primaryModel: "only", count: 9 })).toHaveLength(4);
    expect(planBranches({ models: [], primaryModel: "only" })).toHaveLength(2);
  });

  it("scores a completed small diff above a failed attempt", () => {
    const good = scoreBranch({ status: "succeeded", diff: { files: 1, insertions: 4, deletions: 0 }, durationMs: 5_000, stopReason: "completed", spec: spec("b1", "m", "primary") });
    const bad = scoreBranch({ status: "failed", diff: { files: 9, insertions: 900, deletions: 400 }, durationMs: 300_000, stopReason: null, spec: spec("b2", "m") });
    expect(good).toBeGreaterThan(bad);
  });

  it("prefers a successful branch even when a failed one has a bigger diff", () => {
    const winner = pickWinner([
      branch({ spec: spec("failed", "m2"), status: "failed", score: 99 }),
      branch({ spec: spec("ok", "m1", "primary"), status: "succeeded", score: 10 }),
    ]);
    expect(winner?.spec.id).toBe("ok");
  });
});

describe("runBranchRace", () => {
  it("runs every branch, scores them, and picks the winner", async () => {
    const cleaned: string[] = [];
    const race = await runBranchRace({
      task: "add a feature",
      repoRoot: mkdtempSync(join(tmpdir(), "racore-race-")),
      primaryModel: "model-a",
      models: ["model-a", "model-b"],
      deps: fakeDeps({
        cleanupWorktree: (_root, path) => cleaned.push(path),
      }),
    });

    expect(race.branches).toHaveLength(2);
    expect(race.status).toBe("completed");
    expect(race.winnerId).toBe("branch-1");
    expect(race.branches.every((item) => item.status === "succeeded")).toBe(true);
    // The losing worktree is cleaned up, the winner is kept for applying.
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]).toContain("branch-2");
  });

  it("marks a race failed when no branch succeeds and keeps the error", async () => {
    const race = await runBranchRace({
      task: "impossible",
      repoRoot: mkdtempSync(join(tmpdir(), "racore-race-")),
      primaryModel: "model-a",
      models: ["model-a", "model-b"],
      deps: fakeDeps({
        async runBranch() {
          return {
            exitCode: 2,
            outputTail: "loop stopped",
            stopReason: "stalled",
            tracePath: null,
            timedOut: false,
            error: null,
          };
        },
        diffStat: () => ({ files: 0, insertions: 0, deletions: 0 }),
      }),
    });

    expect(race.status).toBe("failed");
    expect(race.winnerId).toBeNull();
    expect(race.error).toContain("No branch finished successfully");
  });

  it("refuses to race outside a git repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "racore-nogit-"));
    const race = await runBranchRace({ task: "x", repoRoot: dir, primaryModel: "m" });
    expect(race.status).toBe("failed");
    expect(race.error).toContain("git repository");
  });
});

describe("resolveRunnerCommand", () => {
  it("maps the TUI entrypoint to the sibling headless entrypoint", () => {
    const dir = mkdtempSync(join(tmpdir(), "racore-runner-"));
    const indexEntry = join(dir, "index.tsx");
    const headlessEntry = join(dir, "headless.ts");
    writeFileSync(indexEntry, "// tui");
    writeFileSync(headlessEntry, "// headless");

    const command = resolveRunnerCommand(indexEntry);
    expect(command[1]).toBe(headlessEntry);
    expect(command[0]).toBe(process.execPath);
  });

  it("keeps an explicit headless entrypoint", () => {
    const dir = mkdtempSync(join(tmpdir(), "racore-runner-"));
    const headlessEntry = join(dir, "headless.js");
    writeFileSync(headlessEntry, "// headless");
    expect(resolveRunnerCommand(headlessEntry)[1]).toBe(headlessEntry);
  });

  it("refuses an arbitrary entrypoint instead of re-entering it", () => {
    const dir = mkdtempSync(join(tmpdir(), "racore-runner-"));
    const script = join(dir, "race.ts");
    writeFileSync(script, "// script");
    expect(() => resolveRunnerCommand(script)).toThrow("no headless entrypoint");
  });
});

describe("applyRaceWinner", () => {  it("applies the winning worktree changes", () => {
    const worktree = mkdtempSync(join(tmpdir(), "racore-apply-"));
    const race = {
      id: "race-1",
      task: "t",
      repoRoot: tmpdir(),
      baseBranch: "main",
      mode: "BUILD" as const,
      startedAt: Date.now(),
      finishedAt: Date.now(),
      status: "completed" as const,
      winnerId: "b1",
      error: null,
      branches: [
        branch({ spec: spec("b1", "m"), worktreePath: worktree }),
      ],
    };

    const result = applyRaceWinner(race, { applyPatch: () => ({ ok: true, message: "applied" }) });
    expect(result.ok).toBe(true);
    expect(result.message).toBe("applied");
  });

  it("fails clearly when the worktree is gone", () => {
    const race = {
      id: "race-2",
      task: "t",
      repoRoot: tmpdir(),
      baseBranch: null,
      mode: "BUILD" as const,
      startedAt: 0,
      finishedAt: 0,
      status: "completed" as const,
      winnerId: "b1",
      error: null,
      branches: [branch({ worktreePath: join(tmpdir(), "does-not-exist-racore") })],
    };

    const result = applyRaceWinner(race);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("no longer exists");
  });
});
