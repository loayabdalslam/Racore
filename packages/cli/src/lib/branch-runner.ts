/**
 * Trial-and-error across multiple paths ("branch race").
 *
 * The same task is attempted independently by several agents, each in its own
 * git worktree, so no attempt can clobber another or the user's working tree.
 * Every branch runs the real headless agent loop, writes its own trace, and is
 * scored on: completion, verification, diff size, and speed. The winner can be
 * applied back to the repository with one call.
 *
 * The engine is dependency-injected so it can be unit-tested without git.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensureProjectDirectories, getGlobalPaths, getProjectPaths } from "./app-paths";
import type { ModeType } from "./app-schema";

export type BranchStrategy = "primary" | "alternate-model" | "replicate";

export type BranchSpec = {
  id: string;
  label: string;
  strategy: BranchStrategy;
  model: string;
};

export type BranchStatus = "pending" | "running" | "succeeded" | "failed" | "timeout";

export type BranchDiffStat = {
  files: number;
  insertions: number;
  deletions: number;
};

export type BranchResult = {
  spec: BranchSpec;
  status: BranchStatus;
  worktreePath: string | null;
  exitCode: number | null;
  durationMs: number;
  score: number;
  diff: BranchDiffStat;
  tracePath: string | null;
  stopReason: string | null;
  outputTail: string;
  error: string | null;
};

export type Race = {
  id: string;
  task: string;
  repoRoot: string;
  baseBranch: string | null;
  mode: ModeType;
  startedAt: number;
  finishedAt: number | null;
  status: "running" | "completed" | "failed";
  branches: BranchResult[];
  winnerId: string | null;
  error: string | null;
};

export type BranchRunInput = {
  spec: BranchSpec;
  task: string;
  worktreePath: string;
  repoRoot: string;
  mode: ModeType;
  timeoutMs: number;
  onProgress?: (chunk: string) => void;
};

export type BranchRunOutput = {
  exitCode: number | null;
  outputTail: string;
  stopReason: string | null;
  tracePath: string | null;
  timedOut: boolean;
  error: string | null;
};

export type RaceDeps = {
  isRepository: (repoRoot: string) => boolean;
  prepareWorktree: (repoRoot: string, raceId: string, spec: BranchSpec) => Promise<string>;
  cleanupWorktree: (repoRoot: string, worktreePath: string) => void;
  runBranch: (input: BranchRunInput) => Promise<BranchRunOutput>;
  diffStat: (worktreePath: string) => BranchDiffStat;
  applyPatch: (repoRoot: string, worktreePath: string) => { ok: boolean; message: string };
  now: () => number;
  onUpdate?: (race: Race) => void;
};

const MAX_BRANCHES = 4;
const MIN_BRANCHES = 2;

function runGit(args: string[], cwd: string, input?: string) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
}

export function isGitRepository(dir: string): boolean {
  try {
    return runGit(["rev-parse", "--is-inside-work-tree"], dir).status === 0;
  } catch {
    return false;
  }
}

export function getRepoRoot(dir: string): string | null {
  const result = runGit(["rev-parse", "--show-toplevel"], dir);
  if (result.status !== 0) return null;
  return (result.stdout ?? "").trim() || null;
}

export function getCurrentBranch(repoRoot: string): string | null {
  const result = runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
  if (result.status !== 0) return null;
  const branch = (result.stdout ?? "").trim();
  return branch && branch !== "HEAD" ? branch : null;
}

function sanitizeId(value: string) {
  return value.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 60);
}

/** Build one branch per model, deduplicated, clamped to a sane count. */
export function planBranches(params: {
  models: string[];
  primaryModel: string;
  count?: number;
}): BranchSpec[] {
  const requested = Math.min(
    MAX_BRANCHES,
    Math.max(MIN_BRANCHES, params.count ?? Math.max(MIN_BRANCHES, params.models.length)),
  );

  const uniqueModels: string[] = [];
  for (const model of [params.primaryModel, ...params.models]) {
    const trimmed = model?.trim();
    if (trimmed && !uniqueModels.includes(trimmed)) uniqueModels.push(trimmed);
  }

  const specs: BranchSpec[] = [];
  for (let index = 0; index < requested; index += 1) {
    const model = uniqueModels[index % Math.max(1, uniqueModels.length)] ?? params.primaryModel;
    const replicate = index >= uniqueModels.length && uniqueModels.length > 0;
    specs.push({
      id: `branch-${index + 1}`,
      label: replicate ? `Attempt ${index + 1} (${model})` : model,
      strategy: index === 0 ? "primary" : replicate ? "replicate" : "alternate-model",
      model,
    });
  }

  return specs;
}

export function scoreBranch(result: Pick<BranchResult, "status" | "diff" | "durationMs" | "stopReason" | "spec">): number {
  let score = 0;
  if (result.status === "succeeded") score += 60;
  if (result.status === "failed") score -= 25;
  if (result.status === "timeout") score -= 15;

  if (result.stopReason === "completed") score += 20;
  else if (result.stopReason === "max-rounds" || result.stopReason === "stalled") score += 5;

  // Prefer focused changes: reward small diffs, never reward doing nothing.
  if (result.diff.files > 0) {
    score += Math.max(0, 20 - result.diff.files * 2);
    if (result.diff.insertions + result.diff.deletions > 0) score += 5;
  } else {
    score -= 10;
  }

  score += Math.max(0, 10 - Math.floor(result.durationMs / 30_000));
  if (result.spec.strategy === "primary") score += 2;
  return Math.round(score);
}

export function pickWinner(branches: BranchResult[]): BranchResult | null {
  const rank: Record<BranchStatus, number> = {
    succeeded: 0,
    timeout: 1,
    failed: 2,
    running: 3,
    pending: 4,
  };

  return (
    [...branches].sort((left, right) => {
      const statusDelta = rank[left.status] - rank[right.status];
      if (statusDelta !== 0) return statusDelta;
      return right.score - left.score;
    })[0] ?? null
  );
}

/**
 * Resolve the command that runs the headless agent.
 *
 * A branch must run the headless entrypoint, never the TUI and never an
 * arbitrary script: in development the entrypoint is `src/index.tsx`, in the
 * published CLI it is `bin/racore`, and both map to their sibling `headless`
 * build. Anything else is refused so a branch can never re-enter itself.
 */
export function resolveRunnerCommand(argv1: string | undefined = process.argv[1]): string[] {
  const override = process.env["RACORE_BIN"];
  if (override) return [override];

  if (!argv1) {
    throw new Error(
      "Cannot launch a branch: no entrypoint to resolve. Set RACORE_BIN to the racore executable.",
    );
  }

  const directory = dirname(argv1);
  const entry = basename(argv1);

  if (/^headless\.(ts|js|mjs)$/.test(entry)) {
    return [process.execPath, argv1];
  }

  if (/^index\.(tsx|ts|js|mjs)$/.test(entry)) {
    for (const candidate of ["headless.ts", "headless.tsx", "headless.js", "headless.mjs"]) {
      const headless = join(directory, candidate);
      if (existsSync(headless)) return [process.execPath, headless];
    }
  }

  // bin/racore -> <package>/dist/headless.js
  const distHeadless = join(directory, "..", "dist", "headless.js");
  if (existsSync(distHeadless)) return [process.execPath, distHeadless];

  throw new Error(
    `Cannot launch a branch: no headless entrypoint found next to ${argv1}. Set RACORE_BIN to the racore executable.`,
  );
}

function readBranchOutputFile(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as {
      ok?: boolean;
      stopReason?: string;
      tracePath?: string;
    };
  } catch {
    return null;
  }
}

const DEFAULT_DEPS: RaceDeps = {
  isRepository: isGitRepository,

  async prepareWorktree(repoRoot, raceId, spec) {
    const directory = join(getGlobalPaths().worktrees, raceId);
    mkdirSync(directory, { recursive: true });
    const worktreePath = join(directory, sanitizeId(spec.id));
    rmSync(worktreePath, { recursive: true, force: true });
    const result = runGit(["worktree", "add", "--detach", worktreePath, "HEAD"], repoRoot);
    if (result.status !== 0) {
      throw new Error(`git worktree add failed: ${(result.stderr ?? "").trim().slice(0, 400)}`);
    }
    return worktreePath;
  },

  cleanupWorktree(repoRoot, worktreePath) {
    if (process.env["RACORE_KEEP_WORKTREES"] === "1") return;
    try {
      const removed = runGit(["worktree", "remove", "--force", worktreePath], repoRoot);
      if (removed.status !== 0) {
        // Windows can hold file handles; drop the directory and prune the entry.
        rmSync(worktreePath, { recursive: true, force: true });
      }
      runGit(["worktree", "prune"], repoRoot);
    } catch {
      // Leave the worktree for inspection if git refuses.
    }
  },

  async runBranch(input) {
    const startedAt = Date.now();
    const outputFile = join(input.worktreePath, ".racore-branch-output.json");
    const runner = resolveRunnerCommand();
    const [command, ...baseArgs] = runner;
    if (!command) {
      return {
        exitCode: null,
        outputTail: "",
        stopReason: null,
        tracePath: null,
        timedOut: false,
        error: "No runner command available",
      };
    }

    return await new Promise<BranchRunOutput>((resolve) => {
      let tail = "";
      let timedOut = false;
      let settled = false;

      const finish = (exitCode: number | null, error: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const output = readBranchOutputFile(outputFile);
        resolve({
          exitCode,
          outputTail: tail.slice(-4_000),
          stopReason: output?.stopReason ?? null,
          tracePath: output?.tracePath ?? null,
          timedOut,
          error,
        });
      };

      const child = spawn(command, baseArgs, {
        cwd: input.worktreePath,
        env: {
          ...process.env,
          RACORE_PROMPT: input.task,
          RACORE_JSON: "1",
          RACORE_QUIET: "1",
          RACORE_MODEL: input.spec.model,
          RACORE_MODE: input.mode,
          RACORE_OUTPUT: outputFile,
          RACORE_TRACE_DIR: join(getProjectPaths(input.repoRoot).traces, "branches"),
          RACORE_SESSION_TITLE: `branch ${input.spec.label}`.slice(0, 80),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {
          // Already gone.
        }
      }, Math.max(10_000, input.timeoutMs));

      child.stdout?.on("data", (chunk: Buffer) => {
        tail += chunk.toString("utf8");
        if (tail.length > 12_000) tail = tail.slice(-8_000);
        input.onProgress?.(chunk.toString("utf8"));
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        tail += chunk.toString("utf8");
        if (tail.length > 12_000) tail = tail.slice(-8_000);
      });
      child.on("error", (error) => finish(null, error.message));
      child.on("close", (code) => {
        finish(code, timedOut ? `Timed out after ${Math.round((Date.now() - startedAt) / 1000)}s` : null);
      });
    });
  },

  diffStat(worktreePath) {
    runGit(["add", "-A"], worktreePath);
    const numstat = runGit(["diff", "--cached", "--numstat", "HEAD"], worktreePath);
    let files = 0;
    let insertions = 0;
    let deletions = 0;
    for (const line of (numstat.stdout ?? "").split("\n")) {
      const [added, removed] = line.split("\t");
      if (!line.trim()) continue;
      files += 1;
      insertions += Number.parseInt(added ?? "0", 10) || 0;
      deletions += Number.parseInt(removed ?? "0", 10) || 0;
    }
    return { files, insertions, deletions };
  },

  applyPatch(repoRoot, worktreePath) {
    runGit(["add", "-A"], worktreePath);
    const diff = runGit(["diff", "--cached", "--binary", "HEAD"], worktreePath);
    if (diff.status !== 0) {
      return { ok: false, message: (diff.stderr ?? "git diff failed").slice(0, 400) };
    }
    const patch = diff.stdout ?? "";
    if (!patch.trim()) return { ok: false, message: "The winning branch produced no changes to apply." };

    const applied = runGit(["apply", "--3way", "--whitespace=nowarn", "-"], repoRoot, patch);
    if (applied.status === 0) return { ok: true, message: "Applied the winning branch to the working tree." };
    return { ok: false, message: (applied.stderr ?? "git apply failed").slice(0, 600) };
  },
  now: () => Date.now(),
};

export function persistRace(race: Race) {
  if (process.env["RACORE_DISABLE_RACE_PERSIST"] === "1") return;
  try {
    ensureProjectDirectories();
    mkdirSync(getProjectPaths(race.repoRoot).races, { recursive: true, mode: 0o700 });
    writeFileSync(join(getProjectPaths(race.repoRoot).races, `${sanitizeId(race.id)}.json`), JSON.stringify(race, null, 2), "utf8");
  } catch {
    // Race persistence is best-effort.
  }
}

export function listRaces(limit = 10, cwd: string = process.cwd()): Race[] {
  if (process.env["RACORE_DISABLE_RACE_PERSIST"] === "1") return [];
  if (!existsSync(getProjectPaths(cwd).races)) return [];
  try {
    return readdirSync(getProjectPaths(cwd).races)
      .filter((file) => file.endsWith(".json"))
      .map((file) => {
        try {
          return JSON.parse(readFileSync(join(getProjectPaths(cwd).races, file), "utf8")) as Race;
        } catch {
          return null;
        }
      })
      .filter((race): race is Race => race !== null)
      .sort((left, right) => right.startedAt - left.startedAt)
      .slice(0, limit);
  } catch {
    return [];
  }
}

export async function runBranchRace(params: {
  task: string;
  repoRoot?: string;
  mode?: ModeType;
  models?: string[];
  primaryModel: string;
  branches?: number;
  concurrency?: number;
  timeoutMs?: number;
  deps?: Partial<RaceDeps>;
}): Promise<Race> {
  const now = params.deps?.now ?? DEFAULT_DEPS.now;
  const repoRoot = params.repoRoot ?? getRepoRoot(process.cwd());
  const deps: RaceDeps = { ...DEFAULT_DEPS, ...params.deps };

  const race: Race = {
    id: `race-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    task: params.task,
    repoRoot: repoRoot ?? process.cwd(),
    baseBranch: repoRoot ? getCurrentBranch(repoRoot) : null,
    mode: params.mode ?? "BUILD",
    startedAt: now(),
    finishedAt: null,
    status: "running",
    branches: [],
    winnerId: null,
    error: null,
  };

  if (!repoRoot || !deps.isRepository(repoRoot)) {
    race.status = "failed";
    race.error = "Branch races need a git repository; run inside a repo or initialize one with `git init`.";
    race.finishedAt = now();
    persistRace(race);
    return race;
  }

  const specs = planBranches({
    models: params.models ?? [],
    primaryModel: params.primaryModel,
    count: params.branches,
  });

  // Fail fast with an actionable message instead of one failure per branch.
  if (!params.deps?.runBranch) {
    try {
      resolveRunnerCommand();
    } catch (error) {
      race.status = "failed";
      race.error = error instanceof Error ? error.message : String(error);
      race.finishedAt = now();
      persistRace(race);
      return race;
    }
  }

  race.branches = specs.map((spec) => ({
    spec,
    status: "pending" as BranchStatus,
    worktreePath: null,
    exitCode: null,
    durationMs: 0,
    score: 0,
    diff: { files: 0, insertions: 0, deletions: 0 },
    tracePath: null,
    stopReason: null,
    outputTail: "",
    error: null,
  }));

  const emit = () => {
    params.deps?.onUpdate?.(race);
    persistRace(race);
  };
  emit();

  const publish = (branch: BranchResult) => {
    const index = race.branches.findIndex((item) => item.spec.id === branch.spec.id);
    if (index >= 0) race.branches[index] = { ...branch };
    deps.onUpdate?.(race);
  };

  const concurrency = Math.max(1, Math.min(specs.length, params.concurrency ?? 2));
  const queue = [...specs];

  const runOne = async (spec: BranchSpec) => {
    const branch = race.branches.find((item) => item.spec.id === spec.id)!;
    const startedAt = now();
    branch.status = "running";
    publish(branch);

    try {
      const worktreePath = await deps.prepareWorktree(race.repoRoot, race.id, spec);
      branch.worktreePath = worktreePath;
      publish(branch);

      const output = await deps.runBranch({
        spec,
        task: params.task,
        worktreePath,
        repoRoot: race.repoRoot,
        mode: race.mode,
        timeoutMs: params.timeoutMs ?? 20 * 60_000,
      });

      branch.exitCode = output.exitCode;
      branch.outputTail = output.outputTail.slice(-1_500);
      branch.stopReason = output.stopReason;
      branch.tracePath = output.tracePath;
      branch.diff = deps.diffStat(worktreePath);
      branch.status = output.timedOut
        ? "timeout"
        : output.error
          ? "failed"
          : output.exitCode === 0
            ? "succeeded"
            : "failed";
      branch.error = output.error;
      branch.durationMs = now() - startedAt;
      branch.score = scoreBranch({
        status: branch.status,
        diff: branch.diff,
        durationMs: branch.durationMs,
        stopReason: branch.stopReason,
        spec: branch.spec,
      });
    } catch (error) {
      branch.status = "failed";
      branch.durationMs = now() - startedAt;
      branch.error = error instanceof Error ? error.message : String(error);
      branch.score = scoreBranch({
        status: branch.status,
        diff: branch.diff,
        durationMs: branch.durationMs,
        stopReason: branch.stopReason,
        spec: branch.spec,
      });
    }

    publish(branch);
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (queue.length > 0) {
      const spec = queue.shift()!;
      await runOne(spec);
    }
  });

  await Promise.all(workers);

  const winner = pickWinner(race.branches);
  race.winnerId = winner?.status === "succeeded" ? winner.spec.id : null;
  race.status = race.winnerId ? "completed" : "failed";
  race.error = race.winnerId ? null : "No branch finished successfully.";
  race.finishedAt = now();
  emit();

  for (const branch of race.branches) {
    if (branch.worktreePath && branch.spec.id !== race.winnerId) {
      deps.cleanupWorktree(race.repoRoot, branch.worktreePath);
    }
  }

  try {
    runGit(["worktree", "prune"], race.repoRoot);
  } catch {
    // Pruning is housekeeping.
  }

  return race;
}

export function applyRaceWinner(race: Race, deps: Partial<RaceDeps> = {}): { ok: boolean; message: string } {
  const winner = race.branches.find((branch) => branch.spec.id === race.winnerId);
  if (!winner) return { ok: false, message: "This race has no winning branch." };
  if (!winner.worktreePath || !existsSync(winner.worktreePath)) {
    return { ok: false, message: "The winning worktree no longer exists; rerun the race." };
  }

  const merged: Partial<RaceDeps> = { applyPatch: deps.applyPatch ?? DEFAULT_DEPS.applyPatch };
  const result = merged.applyPatch!(race.repoRoot, winner.worktreePath);
  if (result.ok) {
    (deps.cleanupWorktree ?? DEFAULT_DEPS.cleanupWorktree)(race.repoRoot, winner.worktreePath);
  }
  return result;
}

export function describeRace(race: Race): string {
  const lines = [
    `Race ${race.id} in ${race.repoRoot} (${race.mode})`,
    `Task: ${race.task.slice(0, 200)}`,
    `Status: ${race.status}${race.error ? ` - ${race.error}` : ""}`,
  ];

  for (const branch of race.branches) {
    const diff = branch.diff.files > 0 ? ` +${branch.diff.insertions}/-${branch.diff.deletions} in ${branch.diff.files}f` : " no diff";
    lines.push(
      `- ${branch.spec.id} [${branch.status}] ${branch.spec.label} score=${branch.score}${diff}` +
        (branch.spec.id === race.winnerId ? "  <- winner" : ""),
    );
  }

  if (race.winnerId) lines.push(`Apply with: applyRaceWinner() for ${race.winnerId}`);
  return lines.join("\n");
}
