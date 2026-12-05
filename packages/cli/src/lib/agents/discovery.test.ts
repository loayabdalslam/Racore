import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";

import {
  discoverAgents,
  discoverCliAgents,
  discoverIdes,
  getKnownCliDefinitions,
} from "./discovery";
import { buildStatusDocument, CLI_STATUS_PROTOCOL, parseStatusDocument, renderStatusText } from "./status-protocol";
import type { AgentCatalog, CliAgentInfo, IdeInfo } from "./types";
import type { DiscoveryOptions } from "./discovery";

/* -------------------------------------------------------------------------- */
/* Fake discovery environment                                                 */
/* -------------------------------------------------------------------------- */

const WIN = {
  bin: "C:\\fake\\bin",
  home: "C:\\Users\\tester",
  appData: "C:\\Users\\tester\\AppData\\Roaming",
  localAppData: "C:\\Users\\tester\\AppData\\Local",
  programFiles: "C:\\Program Files",
  cwd: "C:\\project",
};

function joinWin(...parts: string[]): string {
  return win32.join(...parts);
}

type FakeDiscovery = {
  existing?: Iterable<string>;
  files?: Record<string, string>;
  directories?: Record<string, string[]>;
  versions?: Record<string, { ok: boolean; stdout: string }>;
  throwOnFs?: boolean;
  platform?: string;
  pathDirs?: string[];
  homeDir?: string;
};

function fakeOptions(config: FakeDiscovery = {}): DiscoveryOptions {
  const platform = config.platform ?? "win32";
  const windows = platform === "win32";
  const existing = new Set(config.existing ?? []);
  const files = new Map(Object.entries(config.files ?? {}));
  const directories = new Map(Object.entries(config.directories ?? {}));
  const versions = new Map(Object.entries(config.versions ?? {}));
  const throwOnFs = config.throwOnFs === true;

  const homeDir = config.homeDir ?? (windows ? WIN.home : "/home/dev");
  const appDataDir = windows ? WIN.appData : `${homeDir}/.config`;
  const localAppDataDir = windows ? WIN.localAppData : `${homeDir}/.local/share`;
  const programFilesDir = windows ? WIN.programFiles : "/usr/local";

  return {
    platform,
    env: windows
      ? {
          APPDATA: WIN.appData,
          LOCALAPPDATA: WIN.localAppData,
          ProgramFiles: WIN.programFiles,
          HOME: WIN.home,
          PATH: WIN.bin,
        }
      : { HOME: homeDir, PATH: "/usr/local/bin" },
    pathDirs: config.pathDirs ?? (windows ? [WIN.bin] : ["/usr/local/bin"]),
    homeDir,
    appDataDir,
    localAppDataDir,
    programFilesDir,
    cwd: windows ? WIN.cwd : "/repo",
    exists: (path: string) => {
      if (throwOnFs) throw new Error("fs exists failure");
      return existing.has(path);
    },
    readTextFile: (path: string) => {
      if (throwOnFs) throw new Error("fs read failure");
      return files.get(path) ?? null;
    },
    listDirectory: (path: string) => {
      if (throwOnFs) throw new Error("fs list failure");
      return directories.get(path) ?? [];
    },
    runVersion: (executable: string, args: string[]) => {
      if (throwOnFs) throw new Error("version probe failure");
      return versions.get(`${executable}|${args.join(" ")}`) ?? { ok: false, stdout: "" };
    },
  };
}

function requireAgent(agents: CliAgentInfo[], id: string): CliAgentInfo {
  const agent = agents.find((candidate) => candidate.id === id);
  if (!agent) throw new Error(`expected agent ${id}`);
  return agent;
}

function requireIde(ides: IdeInfo[], id: string): IdeInfo {
  const ide = ides.find((candidate) => candidate.id === id);
  if (!ide) throw new Error(`expected ide ${id}`);
  return ide;
}

const VSCODE = {
  exe: joinWin(WIN.localAppData, "Programs", "Microsoft VS Code", "Code.exe"),
  userData: joinWin(WIN.appData, "Code"),
  extensions: joinWin(WIN.home, ".vscode", "extensions"),
  settings: joinWin(WIN.appData, "Code", "User", "settings.json"),
  copilotFolder: "github.copilot-chat-0.26.0",
};

function vscodeManifestPath(): string {
  return joinWin(VSCODE.extensions, VSCODE.copilotFolder, "package.json");
}

const COPILOT_MANIFEST = JSON.stringify({
  name: "copilot-chat",
  displayName: "GitHub Copilot Chat",
  version: "0.26.0",
  contributes: {
    configuration: {
      properties: {
        "github.copilot.chat.model": {
          type: "string",
          enum: ["gpt-4o", "claude-3.5-sonnet", "gpt-4o"],
        },
        "github.copilot.chat.defaultModel": { type: "string", default: "o3-mini" },
        "github.copilot.chat.temperature": { type: "number", default: 0.2 },
      },
    },
  },
});

const VSCODE_SETTINGS = `// JSONC: comments are common in VS Code settings.
{
  "github.copilot.chat.model": "gpt-4o",
  "github.copilot.chat.defaultModel": "claude-sonnet-4",
  "editor.fontSize": 14,
}`;

/* -------------------------------------------------------------------------- */
/* CLI resolution                                                             */
/* -------------------------------------------------------------------------- */

describe("discoverCliAgents executable resolution", () => {
  test("resolves Windows executables across .exe and .cmd variants", () => {
    const claudePath = joinWin(WIN.bin, "claude.exe");
    const geminiPath = joinWin(WIN.bin, "gemini.cmd");
    const options = fakeOptions({
      existing: [claudePath, geminiPath],
      versions: {
        [`${claudePath}|--version`]: { ok: true, stdout: "v1.2.3\nextra line\n" },
        [`${geminiPath}|--version`]: { ok: true, stdout: "0.9.0\n" },
      },
    });

    const agents = discoverCliAgents(options);
    const claude = requireAgent(agents, "claude");
    expect(claude.executable).toBe(claudePath);
    expect(claude.status).toBe("available");
    expect(claude.version).toBe("1.2.3");
    expect(claude.detail).toContain("PATH");

    const gemini = requireAgent(agents, "gemini");
    expect(gemini.executable).toBe(geminiPath);
    expect(gemini.version).toBe("0.9.0");
  });

  test("resolves bare executables on unix without Windows extensions", () => {
    const codexPath = "/usr/local/bin/codex";
    const options = fakeOptions({
      platform: "linux",
      pathDirs: ["/usr/local/bin"],
      existing: [codexPath],
      versions: { [`${codexPath}|--version`]: { ok: true, stdout: "v0.52.0\n" } },
    });

    const codex = requireAgent(discoverCliAgents(options), "codex");
    expect(codex.executable).toBe(codexPath);
    expect(codex.version).toBe("0.52.0");
  });
});

describe("discoverCliAgents status handling", () => {
  test("marks CLIs missing from PATH without probing versions", () => {
    const options = fakeOptions({ existing: [] });
    const agents = discoverCliAgents(options);
    const claude = requireAgent(agents, "claude");

    expect(claude.status).toBe("missing");
    expect(claude.executable).toBeNull();
    expect(claude.version).toBeNull();
    expect(claude.models).toEqual([]);
    expect(claude.detail).toContain("not found");
    expect(agents.every((agent) => agent.status === "missing")).toBe(true);
  });

  test("reports an error status when the version probe fails", () => {
    const claudePath = joinWin(WIN.bin, "claude.exe");
    const options = fakeOptions({
      existing: [claudePath],
      versions: { [`${claudePath}|--version`]: { ok: false, stdout: "" } },
    });

    const claude = requireAgent(discoverCliAgents(options), "claude");
    expect(claude.status).toBe("error");
    expect(claude.version).toBeNull();
    expect(claude.executable).toBe(claudePath);
  });
});

describe("discoverCliAgents model probes", () => {
  test("parses model ids from `opencode models` output and drops noise", () => {
    const opencodePath = joinWin(WIN.bin, "opencode.exe");
    const options = fakeOptions({
      existing: [opencodePath],
      versions: {
        [`${opencodePath}|--version`]: { ok: true, stdout: "v0.6.0\n" },
        [`${opencodePath}|models`]: {
          ok: true,
          stdout: [
            "opencode/gpt-5",
            "anthropic/claude-sonnet-4",
            "",
            "not a model id",
            "acp:primary",
            "opencode/gpt-5",
            "  ",
          ].join("\n"),
        },
      },
    });

    const opencode = requireAgent(discoverCliAgents(options), "opencode");
    expect(opencode.models.map((model) => model.id)).toEqual([
      "opencode/gpt-5",
      "anthropic/claude-sonnet-4",
      "acp:primary",
    ]);
    expect(opencode.models.every((model) => model.source.startsWith("probe:"))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* IDE detection                                                              */
/* -------------------------------------------------------------------------- */

describe("discoverIdes", () => {
  test("detects VS Code with a Copilot extension and merges settings models", () => {
    const options = fakeOptions({
      existing: [VSCODE.exe, VSCODE.userData, VSCODE.extensions, VSCODE.settings],
      directories: {
        [VSCODE.extensions]: [VSCODE.copilotFolder, "esbenp.prettier-vscode-11.0.0", ".obsolete"],
      },
      files: {
        [vscodeManifestPath()]: COPILOT_MANIFEST,
        [VSCODE.settings]: VSCODE_SETTINGS,
      },
      versions: { [`${VSCODE.exe}|--version`]: { ok: true, stdout: "1.94.2\nx64\n" } },
    });

    const ides = discoverIdes(options);
    const vscode = requireIde(ides, "vscode");

    expect(vscode.installed).toBe(true);
    expect(vscode.executable).toBe(VSCODE.exe);
    expect(vscode.version).toBe("1.94.2");
    expect(vscode.userDataDir).toBe(VSCODE.userData);
    expect(vscode.extensionsDir).toBe(VSCODE.extensions);
    expect(vscode.aiExtensions).toHaveLength(1);

    const copilot = vscode.aiExtensions[0];
    if (!copilot) throw new Error("expected copilot extension");
    expect(copilot.id).toBe("github.copilot-chat");
    expect(copilot.name).toBe("GitHub Copilot Chat");
    expect(copilot.version).toBe("0.26.0");
    expect(copilot.acpCapable).toBe(true);
    expect(copilot.detail).toContain("ACP-capable");
    expect(copilot.models.map((model) => model.id)).toEqual([
      "gpt-4o",
      "claude-3.5-sonnet",
      "o3-mini",
      "claude-sonnet-4",
    ]);
    expect(new Set(copilot.models.map((model) => model.id)).size).toBe(copilot.models.length);
  });

  test("returns installed:false for an absent IDE", () => {
    const options = fakeOptions({ existing: [] });
    const ides = discoverIdes(options);
    expect(ides).toHaveLength(6);

    const vscode = requireIde(ides, "vscode");
    expect(vscode.installed).toBe(false);
    expect(vscode.executable).toBeNull();
    expect(vscode.version).toBeNull();
    expect(vscode.aiExtensions).toEqual([]);

    expect(ides.every((ide) => ide.installed === false)).toBe(true);
  });

  test("never throws when fs helpers throw", () => {
    const options = fakeOptions({ throwOnFs: true });

    let catalog: AgentCatalog | undefined;
    expect(() => {
      catalog = discoverAgents(options);
    }).not.toThrow();

    expect(catalog).toBeDefined();
    const result = catalog;
    if (!result) throw new Error("expected catalog");
    expect(result.clis).toHaveLength(getKnownCliDefinitions().length);
    expect(result.ides).toHaveLength(6);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.some((warning) => warning.includes("failed"))).toBe(true);
    expect(result.clis.every((agent) => agent.status === "missing")).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Known definitions                                                          */
/* -------------------------------------------------------------------------- */

describe("getKnownCliDefinitions", () => {
  test("covers every required CLI with honest ACP metadata", () => {
    const definitions = getKnownCliDefinitions();
    const ids = definitions.map((definition) => definition.id);

    for (const id of [
      "claude",
      "codex",
      "gemini",
      "cursor-agent",
      "opencode",
      "qwen",
      "aider",
      "goose",
      "amp",
      "crush",
      "copilot",
      "droid",
      "kilo",
    ]) {
      expect(ids).toContain(id);
    }

    for (const definition of definitions) {
      expect(definition.executables.length).toBeGreaterThan(0);
      expect(definition.versionArgs.length).toBeGreaterThan(0);
      expect(typeof definition.acp.evidence).toBe("string");
      expect((definition.acp.evidence ?? "").length).toBeGreaterThan(0);
      if (!definition.acp.supported) expect(definition.acp.command).toBeNull();
    }

    const claude = definitions.find((definition) => definition.id === "claude");
    expect(claude?.acp.supported).toBe(true);
    expect(claude?.acp.packageName).toBe("@agentclientprotocol/claude-agent-acp");
    expect(claude?.acp.command).toEqual(["npx", "-y", "@agentclientprotocol/claude-agent-acp"]);

    const codex = definitions.find((definition) => definition.id === "codex");
    expect(codex?.acp.packageName).toBe("@agentclientprotocol/codex-acp");

    const gemini = definitions.find((definition) => definition.id === "gemini");
    expect(gemini?.acp.command).toEqual(["gemini", "--acp"]);

    const copilot = definitions.find((definition) => definition.id === "copilot");
    expect(copilot?.acp.supported).toBe(true);
    expect(copilot?.acp.command).toEqual(["copilot", "--acp", "--stdio"]);

    const cursor = definitions.find((definition) => definition.id === "cursor-agent");
    expect(cursor?.acp.supported).toBe(false);

    const opencode = definitions.find((definition) => definition.id === "opencode");
    expect(opencode?.modelProbeArgs).toEqual(["models"]);
  });

  test("returns defensive copies", () => {
    const first = getKnownCliDefinitions();
    const claude = first.find((definition) => definition.id === "claude");
    if (!claude) throw new Error("expected claude definition");
    claude.executables.push("mutated");

    const second = getKnownCliDefinitions();
    expect(second.find((definition) => definition.id === "claude")?.executables).not.toContain("mutated");
  });
});

/* -------------------------------------------------------------------------- */
/* Status protocol                                                            */
/* -------------------------------------------------------------------------- */

function buildCatalog(): AgentCatalog {
  const claudePath = joinWin(WIN.bin, "claude.exe");
  const opencodePath = joinWin(WIN.bin, "opencode.exe");
  const options = fakeOptions({
    existing: [claudePath, opencodePath, VSCODE.exe, VSCODE.userData, VSCODE.extensions, VSCODE.settings],
    directories: {
      [VSCODE.extensions]: [VSCODE.copilotFolder],
    },
    files: {
      [vscodeManifestPath()]: COPILOT_MANIFEST,
      [VSCODE.settings]: VSCODE_SETTINGS,
    },
    versions: {
      [`${claudePath}|--version`]: { ok: true, stdout: "v2.0.0\n" },
      [`${opencodePath}|--version`]: { ok: true, stdout: "v0.6.0\n" },
      [`${opencodePath}|models`]: { ok: true, stdout: "opencode/gpt-5\nanthropic/claude-sonnet-4\nacp:primary\n" },
      [`${VSCODE.exe}|--version`]: { ok: true, stdout: "1.94.2\n" },
    },
  });
  return discoverAgents(options);
}

describe("buildStatusDocument", () => {
  test("maps catalog data and computes consistent summary counts", () => {
    const catalog = buildCatalog();
    const document = buildStatusDocument(catalog, {
      racoreVersion: "2.4.5",
      platform: "win32",
      release: "10.0.19045",
      arch: "x64",
      cwd: WIN.cwd,
      defaultModelFor: (targetId) => (targetId === "cli:opencode" ? "opencode/gpt-5" : undefined),
    });

    expect(document.protocol).toBe(CLI_STATUS_PROTOCOL);
    expect(document.racore.version).toBe("2.4.5");
    expect(document.host).toEqual({
      platform: "win32",
      release: "10.0.19045",
      arch: "x64",
      cwd: WIN.cwd,
    });
    expect(document.agents).toHaveLength(getKnownCliDefinitions().length);

    const opencode = document.agents.find((agent) => agent.id === "cli:opencode");
    expect(opencode?.status).toBe("available");
    expect(opencode?.models).toHaveLength(3);
    expect(opencode?.defaultModel).toBe("opencode/gpt-5");

    const copilotIde = document.ides.find((ide) => ide.id === "ide:vscode");
    expect(copilotIde?.extensions[0]?.acpCapable).toBe(true);
    expect(copilotIde?.extensions[0]?.models).toHaveLength(4);

    expect(document.summary.agents).toBe(getKnownCliDefinitions().length);
    expect(document.summary.available).toBe(2);
    expect(document.summary.acp).toBe(2);
    expect(document.summary.ides).toBe(1);
    expect(document.summary.extensions).toBe(1);
    expect(document.summary.models).toBe(7);
  });
});

describe("renderStatusText", () => {
  test("renders a terminal view with the protocol header and agent rows", () => {
    const document = buildStatusDocument(buildCatalog(), {
      racoreVersion: "2.4.5",
      platform: "win32",
      release: "10.0.19045",
      arch: "x64",
      cwd: WIN.cwd,
    });

    const text = renderStatusText(document);
    expect(text).toContain("R'a Core CLI status — protocol racore.cli-status/v1");
    expect(text).toContain("AGENTS");
    expect(text).toContain("IDES");
    expect(text).toContain("SUMMARY");

    const lines = text.split("\n");
    const agentLine = lines.find((line) => line.includes("[x] claude"));
    expect(agentLine).toBeDefined();
    expect(agentLine ?? "").toContain("2.0.0");
    expect(agentLine ?? "").toContain("acp");
    expect(agentLine ?? "").toContain("claude.exe");

    const extensionLine = lines.find((line) => line.includes("github.copilot-chat"));
    expect(extensionLine).toBeDefined();
    expect(extensionLine ?? "").toContain("4 models");

    for (const line of lines) expect(line.length).toBeLessThan(120);
  });
});

describe("parseStatusDocument", () => {
  test("round-trips a built document", () => {
    const document = buildStatusDocument(buildCatalog(), {
      racoreVersion: "2.4.5",
      platform: "win32",
      release: "10.0.19045",
      arch: "x64",
      cwd: WIN.cwd,
    });

    const parsed = parseStatusDocument(JSON.stringify(document));
    expect(parsed).not.toBeNull();
    expect(parsed).toEqual(document);
  });

  test("rejects a wrong protocol string and malformed shapes", () => {
    const document = buildStatusDocument(buildCatalog(), {
      racoreVersion: "2.4.5",
      platform: "win32",
      release: "10.0.19045",
      arch: "x64",
      cwd: WIN.cwd,
    });

    expect(parseStatusDocument(JSON.stringify({ ...document, protocol: "racore.cli-status/v9" }))).toBeNull();
    expect(parseStatusDocument(JSON.stringify({ ...document, agents: "nope" }))).toBeNull();
    expect(parseStatusDocument(JSON.stringify({ ...document, summary: {} }))).toBeNull();
    expect(parseStatusDocument(JSON.stringify({ ...document, warnings: [1, 2] }))).toBeNull();
    expect(parseStatusDocument("not json at all")).toBeNull();
  });
});
