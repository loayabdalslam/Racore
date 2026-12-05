import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureProjectDirectories,
  getGlobalPaths,
  getProjectPaths,
} from "./app-paths";

const created: string[] = [];

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

const originalHome = process.env["RACORE_HOME"];
const originalRoot = process.env["RACORE_PROJECT_ROOT"];

beforeAll(() => {
  process.env["RACORE_HOME"] = tempDir("racore-home-");
});

afterAll(() => {
  if (originalHome === undefined) delete process.env["RACORE_HOME"];
  else process.env["RACORE_HOME"] = originalHome;
  if (originalRoot === undefined) delete process.env["RACORE_PROJECT_ROOT"];
  else process.env["RACORE_PROJECT_ROOT"] = originalRoot;
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("project-scoped .racore", () => {
  it("places every kind of project state inside <project>/.racore", () => {
    const project = tempDir("racore-project-");
    const paths = getProjectPaths(project);

    expect(paths.root).toBe(join(project, ".racore"));
    expect(paths.sessions).toBe(join(project, ".racore", "sessions"));
    expect(paths.traces).toBe(join(project, ".racore", "traces"));
    expect(paths.races).toBe(join(project, ".racore", "races"));
    expect(paths.cache).toBe(join(project, ".racore", "cache"));
    expect(paths.checkpoints).toBe(join(project, ".racore", "checkpoints"));
    expect(paths.skills).toBe(join(project, ".racore", "skills"));
    expect(paths.mcpConfig).toBe(join(project, ".racore", "mcp.json"));

    ensureProjectDirectories(project);

    for (const directory of [
      paths.sessions,
      paths.traces,
      paths.races,
      paths.cache,
      paths.checkpoints,
      paths.skills,
    ]) {
      expect(existsSync(directory)).toBe(true);
    }

    expect(readFileSync(paths.gitignore, "utf8")).toContain("!");
  });

  it("keeps global config in RACORE_HOME", () => {
    expect(getGlobalPaths().config).toBe(join(process.env["RACORE_HOME"]!, "config.json"));
    expect(getGlobalPaths().auth).toBe(join(process.env["RACORE_HOME"]!, "auth.json"));
    expect(getGlobalPaths().agents).toBe(join(process.env["RACORE_HOME"]!, "agents.json"));
  });

  it("writes sessions to the current project, not the home directory", async () => {
    const project = tempDir("racore-session-project-");
    process.env["RACORE_PROJECT_ROOT"] = project;
    try {
      const { createSession, getSession, listSessions } = await import("./session-store");
      const session = createSession("Project session");
      expect(existsSync(join(project, ".racore", "sessions", `${session.id}.json`))).toBe(true);
      expect(existsSync(join(getGlobalPaths().app, "sessions", `${session.id}.json`))).toBe(false);
      expect(getSession(session.id)?.title).toBe("Project session");
      expect(listSessions().some((item) => item.id === session.id)).toBe(true);
    } finally {
      delete process.env["RACORE_PROJECT_ROOT"];
    }
  });

  it("writes traces to the project trace directory by default", async () => {
    const project = tempDir("racore-trace-project-");
    process.env["RACORE_PROJECT_ROOT"] = project;
    try {
      const { startTrace } = await import("./trace");
      const trace = startTrace({ kind: "test" });
      expect(trace.path).toContain(join(".racore", "traces"));
      expect(trace.path?.startsWith(join(project, ".racore", "traces"))).toBe(true);
      trace.end({ stopReason: "completed" });
    } finally {
      delete process.env["RACORE_PROJECT_ROOT"];
    }
  });

  it("supports a project-root override for sandboxed runs", () => {
    const project = tempDir("racore-override-");
    process.env["RACORE_PROJECT_ROOT"] = project;
    try {
      const paths = ensureProjectDirectories("/some/other/cwd");
      expect(paths.root).toBe(join(project, ".racore"));
    } finally {
      delete process.env["RACORE_PROJECT_ROOT"];
    }
  });
});

describe("project store contents", () => {
  it("ignores its own state in git", () => {
    const project = tempDir("racore-ignore-");
    const paths = ensureProjectDirectories(project);
    writeFileSync(join(paths.root, "state.bin"), "x");
    const ignore = readFileSync(paths.gitignore, "utf8");
    expect(ignore.split("\n")).toContain("*");
  });
});
