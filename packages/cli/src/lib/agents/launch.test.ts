import { describe, expect, it } from "bun:test";
import { buildSpawnSpec } from "./launch";

const isWindows = process.platform === "win32";

describe("buildSpawnSpec", () => {
  it("passes a normal executable through untouched", () => {
    expect(buildSpawnSpec(["node", "--version"])).toEqual({ command: "node", args: ["--version"] });
  });

  it("rejects an empty command", () => {
    expect(() => buildSpawnSpec([])).toThrow();
  });

  it.skipIf(!isWindows)("wraps Windows .cmd shims in cmd.exe", () => {
    const spec = buildSpawnSpec(["C:\\Program Files\\nodejs\\npx.cmd", "-y", "@scope/pkg"]);
    expect(spec.command.toLowerCase()).toContain("cmd.exe");
    expect(spec.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    const commandLine = spec.args[3] ?? "";
    expect(commandLine).toContain('"C:\\Program Files\\nodejs\\npx.cmd"');
    expect(commandLine).toContain("-y @scope/pkg");
  });

  it.skipIf(!isWindows)("quotes arguments that contain spaces", () => {
    const spec = buildSpawnSpec(["C:\\tools\\agent.cmd", "--path", "C:\\my dir\\file.ts"]);
    expect(spec.args[3] ?? "").toContain('"C:\\my dir\\file.ts"');
  });
});
