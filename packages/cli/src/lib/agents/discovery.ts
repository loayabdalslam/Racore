/**
 * Local agent discovery: finds the supported CLI agents on PATH, finds the
 * supported desktop IDEs, resolves versions, and reads AI model lists from
 * cheap local sources only (probe output, extension manifests, settings).
 *
 * Every file-system or probe failure degrades to null/[] and records a short
 * warning; discoverAgents never throws.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, platform as hostPlatform } from "node:os";
import { posix, win32 } from "node:path";

import type {
  AcpDescriptor,
  AgentCatalog,
  CliAgentInfo,
  DiscoveredModel,
  IdeExtensionInfo,
  IdeInfo,
} from "./types";

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

export type VersionRunner = (executable: string, args: string[]) => { ok: boolean; stdout: string };

export type DiscoveryOptions = {
  /** Defaults to process.platform. */
  platform?: string;
  /** Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** Defaults to splitting the PATH environment variable by the platform delimiter. */
  pathDirs?: string[];
  homeDir?: string;
  /** %APPDATA% on Windows, ~/.config elsewhere. */
  appDataDir?: string;
  /** %LOCALAPPDATA% on Windows, ~/.local/share elsewhere. */
  localAppDataDir?: string;
  /** %ProgramFiles% on Windows, /usr/local elsewhere. */
  programFilesDir?: string;
  cwd?: string;
  /** Defaults to spawnSync with a 4s timeout, shell:false and windowsHide. */
  runVersion?: VersionRunner;
  readTextFile?: (path: string) => string | null;
  listDirectory?: (path: string) => string[];
  exists?: (path: string) => boolean;
  /** Version/model probe timeout in milliseconds. Defaults to 4000. */
  timeoutMs?: number;
};

export type KnownCliDefinition = {
  id: string;
  name: string;
  /** Binary base names for Windows and unix; Windows extensions are appended automatically. */
  executables: string[];
  versionArgs: string[];
  acp: AcpDescriptor;
  /** Environment variables the CLI reads for authentication. */
  envKeys: string[];
  /** Optional cheap subcommand that prints known model ids, one per line. */
  modelProbeArgs?: string[];
};

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

const DEFAULT_TIMEOUT_MS = 4_000;
const MAX_MODEL_COUNT = 40;
const MAX_EXTENSION_MODEL_COUNT = 25;
const MAX_VERSION_LENGTH = 120;
const MAX_WARNINGS = 50;
const MAX_LINE_LENGTH = 119;

const WINDOWS_EXECUTABLE_EXTENSIONS = [".exe", ".cmd", ".bat", ".ps1"] as const;

const MODEL_SETTING_PATTERN = /\.(?:model|models|defaultmodel)$/iu;
const USER_MODEL_KEY_PATTERN = /(model|models|defaultModel)$/iu;

const AI_EXTENSION_PREFIXES = [
  "github.copilot",
  "github.copilot-chat",
  "saoudrizwan.claude-dev",
  "rooveterinaryinc.roo-cline",
  "kilocode.kilo-code",
  "continue.continue",
  "codeium.codeium",
  "windsurf.windsurf",
  "augment.vscode-augment",
  "sourcegraph.cody-ai",
  "tabnine.tabnine-vscode",
  "amazonwebservices.amazon-q-vscode",
  "google.geminicodeassist",
  "anthropic.claude-code",
] as const;

const ACP_CAPABLE_EXTENSION_IDS = new Set<string>(["anthropic.claude-code", "github.copilot-chat"]);

const JETBRAINS_INSTALL_PATTERN =
  /JetBrains|IntelliJ|WebStorm|PyCharm|GoLand|CLion|Rider|PhpStorm|RubyMine|DataGrip|RustRover|Aqua/iu;
const JETBRAINS_DATA_PATTERN =
  /^(IntelliJ|WebStorm|PyCharm|GoLand|CLion|Rider|PhpStorm|RubyMine|DataGrip|RustRover|Aqua)/iu;

/* -------------------------------------------------------------------------- */
/* Known CLI definitions                                                      */
/* -------------------------------------------------------------------------- */

const CLI_DEFINITIONS: KnownCliDefinition[] = [
  {
    id: "claude",
    name: "Claude Code",
    executables: ["claude", "claude.cmd", "claude.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["npx", "-y", "@agentclientprotocol/claude-agent-acp"],
      packageName: "@agentclientprotocol/claude-agent-acp",
      evidence: "ACP adapter package @agentclientprotocol/claude-agent-acp (bin claude-agent-acp), launched over stdio.",
    },
    envKeys: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    executables: ["codex", "codex.cmd", "codex.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["npx", "-y", "@agentclientprotocol/codex-acp"],
      packageName: "@agentclientprotocol/codex-acp",
      evidence: "ACP adapter package @agentclientprotocol/codex-acp (bin codex-acp), launched over stdio.",
    },
    envKeys: ["OPENAI_API_KEY"],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    executables: ["gemini", "gemini.cmd", "gemini.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["gemini", "--acp"],
      evidence: "Documented ACP mode: `gemini --acp`.",
    },
    envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_API_KEY"],
  },
  {
    id: "cursor-agent",
    name: "Cursor Agent",
    executables: ["cursor-agent", "cursor-agent.cmd", "cursor-agent.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["CURSOR_API_KEY"],
  },
  {
    id: "opencode",
    name: "OpenCode",
    executables: ["opencode", "opencode.cmd", "opencode.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["opencode", "acp"],
      evidence: "Documented ACP mode: `opencode acp`.",
    },
    envKeys: ["OPENCODE_API_KEY"],
    modelProbeArgs: ["models"],
  },
  {
    id: "qwen",
    name: "Qwen Code",
    executables: ["qwen", "qwen.cmd", "qwen.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["OPENAI_API_KEY", "DASHSCOPE_API_KEY"],
  },
  {
    id: "aider",
    name: "Aider",
    executables: ["aider", "aider.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "Aider is chat/CLI only and ships no ACP server.",
    },
    envKeys: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
  },
  {
    id: "goose",
    name: "Goose",
    executables: ["goose", "goose.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
  },
  {
    id: "amp",
    name: "Amp",
    executables: ["amp", "amp.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["AMP_API_KEY"],
  },
  {
    id: "crush",
    name: "Crush",
    executables: ["crush", "crush.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "No documented ACP mode for Crush.",
    },
    envKeys: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"],
  },
  {
    id: "copilot",
    name: "GitHub Copilot CLI",
    executables: ["copilot", "copilot.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["copilot", "--acp", "--stdio"],
      evidence: "ACP support is in preview: `copilot --acp --stdio`.",
    },
    envKeys: ["GH_TOKEN", "GITHUB_TOKEN"],
  },
  {
    id: "droid",
    name: "Droid",
    executables: ["droid", "droid.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["FACTORY_API_KEY"],
  },
  {
    id: "kilo",
    name: "Kilo Code CLI",
    executables: ["kilo", "kilo.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["KILO_API_KEY"],
    modelProbeArgs: ["models"],
  },
  {
    id: "cline",
    name: "Cline",
    executables: ["cline", "cline.cmd", "cline.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["CLINE_API_KEY", "OPENROUTER_API_KEY"],
  },
  {
    id: "cn",
    name: "Continue CLI",
    executables: ["cn", "cn.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: false,
      command: null,
      evidence: "ACP launch not confirmed.",
    },
    envKeys: ["CONTINUE_API_KEY"],
  },
  {
    id: "junie",
    name: "Junie",
    executables: ["junie", "junie.cmd", "junie.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["junie", "--acp", "true"],
      evidence: "Documented ACP mode: `junie --acp true`.",
    },
    envKeys: ["JUNIE_API_KEY"],
  },
  {
    id: "kiro-cli",
    name: "Kiro CLI",
    executables: ["kiro-cli", "kiro-cli.cmd", "kiro-cli.exe"],
    versionArgs: ["--version"],
    acp: {
      supported: true,
      command: ["kiro-cli", "acp"],
      evidence: "Documented ACP subcommand: `kiro-cli acp`.",
    },
    envKeys: ["KIRO_API_KEY"],
  },
];

/* -------------------------------------------------------------------------- */
/* Internal types                                                             */
/* -------------------------------------------------------------------------- */

type JsonRecord = Record<string, unknown>;

type DiscoveryContext = {
  platform: string;
  windows: boolean;
  env: Record<string, string | undefined>;
  pathDirs: string[];
  homeDir: string;
  appDataDir: string;
  localAppDataDir: string;
  programFilesDir: string;
  cwd: string;
  runVersion: VersionRunner;
  readTextFile: (path: string) => string | null;
  listDirectory: (path: string) => string[];
  exists: (path: string) => boolean;
  warnings: string[];
};

type IdePathSet = {
  executables: string[];
  userDataDirs: string[];
  extensionsDir: string | null;
  /** Settings files expressed as segments relative to the user data dir. */
  settingsFiles: string[][];
};

type IdeDefinition = {
  id: string;
  name: string;
  paths: (context: DiscoveryContext) => IdePathSet;
};

type SettingsModelValue = { key: string; value: string };

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* -------------------------------------------------------------------------- */

function getPathApi(windows: boolean) {
  return windows ? win32 : posix;
}

function isWindowsPlatform(platform: string): boolean {
  return platform === "win32";
}

function firstString(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function addUnique(target: string[], value: string): void {
  if (!target.includes(value)) target.push(value);
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 100);
}

function finalizeWarnings(warnings: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const warning of warnings) {
    const trimmed = warning.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_WARNINGS) break;
  }
  return result;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseVersion(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const withoutPrefix = trimmed.replace(/^v/iu, "").trim();
    const value = withoutPrefix || trimmed;
    return value.slice(0, MAX_VERSION_LENGTH);
  }
  return null;
}

function parseDigitVersion(text: string): string | null {
  const match = /\d+(?:\.\d+){1,3}/u.exec(text);
  return match ? match[0].slice(0, MAX_VERSION_LENGTH) : null;
}

function looksLikeModelId(line: string): boolean {
  if (!line || line.length > MAX_VERSION_LENGTH) return false;
  if (/\s/u.test(line)) return false;
  return line.includes("/") || line.includes(":") || line.includes("-");
}

function pushModel(models: DiscoveredModel[], rawId: string, source: string): void {
  const id = rawId.trim();
  if (!id || id.length > MAX_VERSION_LENGTH) return;
  if (models.some((model) => model.id === id)) return;
  if (models.length >= MAX_MODEL_COUNT) return;
  models.push({ id, source });
}

function parseModelLines(stdout: string, source: string): DiscoveredModel[] {
  const models: DiscoveredModel[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const candidate = line.trim();
    if (!looksLikeModelId(candidate)) continue;
    pushModel(models, candidate, source);
    if (models.length >= MAX_MODEL_COUNT) break;
  }
  return models;
}

function normalizeExtensionId(folderName: string): string {
  const match = /^(.+?)-\d+\.\d+\.\d+.*$/u.exec(folderName);
  return (match?.[1] ?? folderName).toLowerCase();
}

function cloneAcp(acp: AcpDescriptor): AcpDescriptor {
  const clone: AcpDescriptor = {
    supported: acp.supported,
    command: acp.command ? [...acp.command] : null,
  };
  if (acp.packageName) clone.packageName = acp.packageName;
  if (acp.evidence) clone.evidence = acp.evidence;
  return clone;
}

function cloneDefinition(definition: KnownCliDefinition): KnownCliDefinition {
  const clone: KnownCliDefinition = {
    id: definition.id,
    name: definition.name,
    executables: [...definition.executables],
    versionArgs: [...definition.versionArgs],
    acp: cloneAcp(definition.acp),
    envKeys: [...definition.envKeys],
  };
  if (definition.modelProbeArgs) clone.modelProbeArgs = [...definition.modelProbeArgs];
  return clone;
}

/* -------------------------------------------------------------------------- */
/* Failure-tolerant IO wrappers                                               */
/* -------------------------------------------------------------------------- */

function tryExists(context: DiscoveryContext, path: string): boolean {
  try {
    return context.exists(path) === true;
  } catch (error) {
    context.warnings.push(`exists check failed: ${path} (${describeError(error)})`);
    return false;
  }
}

function tryReadText(context: DiscoveryContext, path: string): string | null {
  try {
    const content = context.readTextFile(path);
    return typeof content === "string" ? content : null;
  } catch (error) {
    context.warnings.push(`read failed: ${path} (${describeError(error)})`);
    return null;
  }
}

function tryListDirectory(context: DiscoveryContext, path: string): string[] {
  try {
    const entries = context.listDirectory(path);
    if (!Array.isArray(entries)) return [];
    return entries.filter((entry): entry is string => typeof entry === "string");
  } catch (error) {
    context.warnings.push(`list failed: ${path} (${describeError(error)})`);
    return [];
  }
}

function tryRunVersion(
  context: DiscoveryContext,
  executable: string,
  args: string[],
): { ok: boolean; stdout: string } | null {
  try {
    const result = context.runVersion(executable, args);
    if (!result || typeof result.stdout !== "string") {
      context.warnings.push(`version probe returned no output: ${executable}`);
      return null;
    }
    return { ok: result.ok === true, stdout: result.stdout };
  } catch (error) {
    context.warnings.push(`version probe failed: ${executable} (${describeError(error)})`);
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Context construction                                                       */
/* -------------------------------------------------------------------------- */

function createDefaultVersionRunner(timeoutMs: number): VersionRunner {
  return (executable, args) => {
    // npm shims on Windows are .cmd/.bat and cannot be spawned without a shell.
    const isCommandShim =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
    const quote = (value: string) => (/[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value);
    const result = isCommandShim
      ? spawnSync(`"${executable}" ${args.map(quote).join(" ")}`, {
          timeout: timeoutMs,
          shell: true,
          windowsHide: true,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        })
      : spawnSync(executable, args, {
          timeout: timeoutMs,
          shell: false,
          windowsHide: true,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
    const stdout = typeof result.stdout === "string" ? result.stdout : "";
    return { ok: !result.error && result.status === 0, stdout };
  };
}

function defaultReadTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function defaultListDirectory(path: string): string[] {
  return readdirSync(path);
}

function createContext(options: DiscoveryOptions, warnings: string[]): DiscoveryContext {
  const platform = options.platform ?? hostPlatform();
  const windows = isWindowsPlatform(platform);
  const pathApi = getPathApi(windows);
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? firstString(env.HOME, env.USERPROFILE) ?? homedir();

  const appDataDir =
    options.appDataDir ??
    firstString(env.APPDATA) ??
    (windows ? pathApi.join(homeDir, "AppData", "Roaming") : pathApi.join(homeDir, ".config"));

  const localAppDataDir =
    options.localAppDataDir ??
    firstString(env.LOCALAPPDATA) ??
    (windows ? pathApi.join(homeDir, "AppData", "Local") : pathApi.join(homeDir, ".local", "share"));

  const programFilesDir =
    options.programFilesDir ??
    firstString(env.ProgramFiles, env.PROGRAMFILES, env["ProgramFiles(x86)"]) ??
    (windows ? "C:\\Program Files" : "/usr/local");

  const pathValue = firstString(env.PATH, env.Path, env.path);
  const pathDirs =
    options.pathDirs ??
    (pathValue
      ? pathValue
          .split(pathApi.delimiter)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : []);

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;

  return {
    platform,
    windows,
    env,
    pathDirs,
    homeDir,
    appDataDir,
    localAppDataDir,
    programFilesDir,
    cwd: options.cwd ?? process.cwd(),
    runVersion: options.runVersion ?? createDefaultVersionRunner(timeoutMs),
    readTextFile: options.readTextFile ?? defaultReadTextFile,
    listDirectory: options.listDirectory ?? defaultListDirectory,
    exists: options.exists ?? existsSync,
    warnings,
  };
}

/* -------------------------------------------------------------------------- */
/* Executable resolution                                                      */
/* -------------------------------------------------------------------------- */

function candidateExecutableNames(executables: string[], windows: boolean): string[] {
  const names: string[] = [];
  for (const executable of executables) {
    const trimmed = executable.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    const hasWindowsExtension = WINDOWS_EXECUTABLE_EXTENSIONS.some((extension) => lower.endsWith(extension));

    if (!windows) {
      if (!hasWindowsExtension) addUnique(names, trimmed);
      continue;
    }

    if (hasWindowsExtension) {
      addUnique(names, trimmed);
      continue;
    }

    for (const extension of WINDOWS_EXECUTABLE_EXTENSIONS) addUnique(names, `${trimmed}${extension}`);
  }
  return names;
}

function normalizePathEntry(entry: string): string | null {
  const trimmed = entry.trim().replace(/^"(.*)"$/u, "$1").trim();
  return trimmed ? trimmed : null;
}

function findExecutable(context: DiscoveryContext, executables: string[]): string | null {
  const pathApi = getPathApi(context.windows);
  const names = candidateExecutableNames(executables, context.windows);
  for (const name of names) {
    for (const rawDir of context.pathDirs) {
      const dir = normalizePathEntry(rawDir);
      if (!dir) continue;
      const absoluteDir = pathApi.isAbsolute(dir) ? dir : pathApi.resolve(context.cwd, dir);
      const candidate = pathApi.join(absoluteDir, name);
      if (tryExists(context, candidate)) return candidate;
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* CLI discovery                                                              */
/* -------------------------------------------------------------------------- */

function buildCliAgent(context: DiscoveryContext, definition: KnownCliDefinition): CliAgentInfo {
  const executable = findExecutable(context, definition.executables);
  if (!executable) {
    return {
      id: definition.id,
      name: definition.name,
      kind: "cli",
      executable: null,
      version: null,
      status: "missing",
      acp: cloneAcp(definition.acp),
      models: [],
      envKeys: [...definition.envKeys],
      detail: "not found on PATH",
    };
  }

  const probe = tryRunVersion(context, executable, definition.versionArgs);
  const version = probe?.ok ? parseVersion(probe.stdout) : null;
  const status: CliAgentInfo["status"] = probe?.ok ? "available" : "error";

  if (!probe) {
    context.warnings.push(`${definition.id}: version probe unavailable`);
  }

  let models: DiscoveredModel[] = [];
  if (probe?.ok && definition.modelProbeArgs && definition.modelProbeArgs.length > 0) {
    const modelProbe = tryRunVersion(context, executable, definition.modelProbeArgs);
    if (modelProbe?.ok) {
      models = parseModelLines(modelProbe.stdout, `probe:${definition.modelProbeArgs.join(" ")}`);
    } else if (modelProbe) {
      context.warnings.push(`${definition.id}: model probe failed`);
    }
  }

  return {
    id: definition.id,
    name: definition.name,
    kind: "cli",
    executable,
    version,
    status,
    acp: cloneAcp(definition.acp),
    models,
    envKeys: [...definition.envKeys],
    detail: status === "available" ? "detected via PATH" : "version probe failed",
  };
}

function discoverCliAgentsInternal(context: DiscoveryContext): CliAgentInfo[] {
  return CLI_DEFINITIONS.map((definition) => {
    try {
      return buildCliAgent(context, definition);
    } catch (error) {
      context.warnings.push(`${definition.id}: discovery failed (${describeError(error)})`);
      return {
        id: definition.id,
        name: definition.name,
        kind: "cli",
        executable: null,
        version: null,
        status: "error",
        acp: cloneAcp(definition.acp),
        models: [],
        envKeys: [...definition.envKeys],
        detail: "discovery failed",
      } satisfies CliAgentInfo;
    }
  });
}

/* -------------------------------------------------------------------------- */
/* IDE path resolution                                                        */
/* -------------------------------------------------------------------------- */

function vsCodePathSet(context: DiscoveryContext): IdePathSet {
  const pathApi = getPathApi(context.windows);
  if (context.windows) {
    return {
      executables: [
        pathApi.join(context.localAppDataDir, "Programs", "Microsoft VS Code", "Code.exe"),
        pathApi.join(context.programFilesDir, "Microsoft VS Code", "Code.exe"),
      ],
      userDataDirs: [pathApi.join(context.appDataDir, "Code")],
      extensionsDir: pathApi.join(context.homeDir, ".vscode", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  if (context.platform === "darwin") {
    return {
      executables: [
        "/Applications/Visual Studio Code.app",
        "/usr/local/bin/code",
        "/opt/homebrew/bin/code",
      ],
      userDataDirs: [pathApi.join(context.homeDir, "Library", "Application Support", "Code")],
      extensionsDir: pathApi.join(context.homeDir, ".vscode", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  return {
    executables: ["/usr/bin/code", "/usr/share/code/code", "/snap/bin/code"],
    userDataDirs: [pathApi.join(context.homeDir, ".config", "Code")],
    extensionsDir: pathApi.join(context.homeDir, ".vscode", "extensions"),
    settingsFiles: [["User", "settings.json"]],
  };
}

function vscodiumPathSet(context: DiscoveryContext): IdePathSet {
  const pathApi = getPathApi(context.windows);
  if (context.windows) {
    return {
      executables: [
        pathApi.join(context.localAppDataDir, "Programs", "VSCodium", "VSCodium.exe"),
        pathApi.join(context.programFilesDir, "VSCodium", "VSCodium.exe"),
      ],
      userDataDirs: [pathApi.join(context.appDataDir, "VSCodium")],
      extensionsDir: pathApi.join(context.homeDir, ".vscode-oss", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  if (context.platform === "darwin") {
    return {
      executables: ["/Applications/VSCodium.app", "/usr/local/bin/codium"],
      userDataDirs: [pathApi.join(context.homeDir, "Library", "Application Support", "VSCodium")],
      extensionsDir: pathApi.join(context.homeDir, ".vscode-oss", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  return {
    executables: ["/usr/bin/codium", "/usr/share/codium/codium", "/snap/bin/codium"],
    userDataDirs: [pathApi.join(context.homeDir, ".config", "VSCodium")],
    extensionsDir: pathApi.join(context.homeDir, ".vscode-oss", "extensions"),
    settingsFiles: [["User", "settings.json"]],
  };
}

function cursorPathSet(context: DiscoveryContext): IdePathSet {
  const pathApi = getPathApi(context.windows);
  if (context.windows) {
    return {
      executables: [pathApi.join(context.localAppDataDir, "Programs", "cursor", "Cursor.exe")],
      userDataDirs: [pathApi.join(context.appDataDir, "Cursor")],
      extensionsDir: pathApi.join(context.homeDir, ".cursor", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  if (context.platform === "darwin") {
    return {
      executables: ["/Applications/Cursor.app", "/usr/local/bin/cursor"],
      userDataDirs: [pathApi.join(context.homeDir, "Library", "Application Support", "Cursor")],
      extensionsDir: pathApi.join(context.homeDir, ".cursor", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  return {
    executables: ["/usr/bin/cursor", "/opt/Cursor/cursor", pathApi.join(context.homeDir, ".local", "bin", "cursor")],
    userDataDirs: [pathApi.join(context.homeDir, ".config", "Cursor")],
    extensionsDir: pathApi.join(context.homeDir, ".cursor", "extensions"),
    settingsFiles: [["User", "settings.json"]],
  };
}

function windsurfPathSet(context: DiscoveryContext): IdePathSet {
  const pathApi = getPathApi(context.windows);
  if (context.windows) {
    return {
      executables: [pathApi.join(context.localAppDataDir, "Programs", "Windsurf", "Windsurf.exe")],
      userDataDirs: [pathApi.join(context.appDataDir, "Windsurf")],
      extensionsDir: pathApi.join(context.homeDir, ".windsurf", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  if (context.platform === "darwin") {
    return {
      executables: ["/Applications/Windsurf.app", "/usr/local/bin/windsurf"],
      userDataDirs: [pathApi.join(context.homeDir, "Library", "Application Support", "Windsurf")],
      extensionsDir: pathApi.join(context.homeDir, ".windsurf", "extensions"),
      settingsFiles: [["User", "settings.json"]],
    };
  }
  return {
    executables: ["/usr/bin/windsurf", "/opt/Windsurf/windsurf"],
    userDataDirs: [pathApi.join(context.homeDir, ".config", "Windsurf")],
    extensionsDir: pathApi.join(context.homeDir, ".windsurf", "extensions"),
    settingsFiles: [["User", "settings.json"]],
  };
}

function zedPathSet(context: DiscoveryContext): IdePathSet {
  const pathApi = getPathApi(context.windows);
  if (context.windows) {
    return {
      executables: [pathApi.join(context.localAppDataDir, "Programs", "Zed", "zed.exe")],
      userDataDirs: [pathApi.join(context.appDataDir, "Zed")],
      extensionsDir: null,
      settingsFiles: [["settings.json"]],
    };
  }
  if (context.platform === "darwin") {
    return {
      executables: ["/Applications/Zed.app"],
      userDataDirs: [
        pathApi.join(context.homeDir, "Library", "Application Support", "Zed"),
        pathApi.join(context.homeDir, ".config", "zed"),
        pathApi.join(context.homeDir, ".zed"),
      ],
      extensionsDir: null,
      settingsFiles: [["settings.json"]],
    };
  }
  return {
    executables: ["/usr/bin/zed", pathApi.join(context.homeDir, ".local", "bin", "zed")],
    userDataDirs: [pathApi.join(context.homeDir, ".config", "zed"), pathApi.join(context.homeDir, ".zed")],
    extensionsDir: null,
    settingsFiles: [["settings.json"]],
  };
}

const IDE_DEFINITIONS: IdeDefinition[] = [
  { id: "vscode", name: "Visual Studio Code", paths: vsCodePathSet },
  { id: "vscodium", name: "VSCodium", paths: vscodiumPathSet },
  { id: "cursor", name: "Cursor", paths: cursorPathSet },
  { id: "windsurf", name: "Windsurf", paths: windsurfPathSet },
  { id: "zed", name: "Zed", paths: zedPathSet },
];

function resolveFirstExisting(context: DiscoveryContext, candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (tryExists(context, candidate)) return candidate;
  }
  return null;
}

function buildIdeDetail(installed: boolean, extensionCount: number): string {
  if (!installed) return "not installed";
  return extensionCount > 0 ? `detected · ${extensionCount} AI extension(s)` : "detected · no AI extensions";
}

/* -------------------------------------------------------------------------- */
/* IDE extension scanning                                                     */
/* -------------------------------------------------------------------------- */

function parseJsonWithComments(raw: string): JsonRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    // VS Code settings are JSONC: strip comments and trailing commas, then retry once.
    try {
      const stripped = stripJsonComments(raw).replace(/,\s*([}\]])/gu, "$1");
      const parsed: unknown = JSON.parse(stripped);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

function stripJsonComments(raw: string): string {
  let result = "";
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index] ?? "";
    const next = raw[index + 1] ?? "";

    if (inLineComment) {
      if (character === "\n") {
        inLineComment = false;
        result += character;
      }
      continue;
    }
    if (inBlockComment) {
      if (character === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      result += character;
      continue;
    }
    if (character === "/" && next === "/") {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }
    result += character;
  }
  return result;
}

function configurationBlocks(contributes: JsonRecord): unknown[] {
  const configuration = contributes.configuration;
  if (Array.isArray(configuration)) return configuration;
  if (configuration) return [configuration];
  return [];
}

function readManifestModels(manifest: JsonRecord, extensionId: string): DiscoveredModel[] {
  const contributes = isRecord(manifest.contributes) ? manifest.contributes : null;
  if (!contributes) return [];

  const models: DiscoveredModel[] = [];
  const source = `extension:${extensionId}`;

  for (const block of configurationBlocks(contributes)) {
    if (!isRecord(block)) continue;
    const properties = isRecord(block.properties) ? block.properties : null;
    if (!properties) continue;

    for (const [key, value] of Object.entries(properties)) {
      if (!MODEL_SETTING_PATTERN.test(key) || !isRecord(value)) continue;

      if (Array.isArray(value.enum)) {
        for (const entry of value.enum.slice(0, MAX_EXTENSION_MODEL_COUNT)) {
          if (typeof entry === "string") pushModel(models, entry, source);
        }
      }

      if (typeof value.default === "string") pushModel(models, value.default, source);
    }
  }

  return models;
}

function readSettingsModelValues(
  context: DiscoveryContext,
  userDataDir: string | null,
  settingsFiles: string[][],
): SettingsModelValue[] {
  if (!userDataDir) return [];
  const pathApi = getPathApi(context.windows);

  let settingsPath: string | null = null;
  for (const segments of settingsFiles) {
    const candidate = pathApi.join(userDataDir, ...segments);
    if (tryExists(context, candidate)) {
      settingsPath = candidate;
      break;
    }
  }
  if (!settingsPath) return [];

  const raw = tryReadText(context, settingsPath);
  if (!raw) return [];
  const settings = parseJsonWithComments(raw);
  if (!settings) {
    context.warnings.push(`settings.json could not be parsed: ${settingsPath}`);
    return [];
  }

  const values: SettingsModelValue[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!USER_MODEL_KEY_PATTERN.test(key)) continue;
    if (typeof value === "string") {
      if (value.trim()) values.push({ key, value: value.trim() });
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, MAX_EXTENSION_MODEL_COUNT)) {
        if (typeof entry === "string" && entry.trim()) values.push({ key, value: entry.trim() });
      }
    }
  }
  return values;
}

function settingsValuesForExtension(extensionId: string, values: SettingsModelValue[]): string[] {
  const extensionTokens = extensionId.split(/[.-]/u).filter((token) => token.length > 0);
  if (extensionTokens.length === 0) return [];

  const matches: string[] = [];
  for (const { key, value } of values) {
    const keyTokens = key.toLowerCase().split(/[.-]/u).filter((token) => token.length > 0);
    let cursor = 0;
    for (const token of keyTokens) {
      if (token === extensionTokens[cursor]) cursor += 1;
      if (cursor === extensionTokens.length) {
        matches.push(value);
        break;
      }
    }
  }
  return matches;
}

function readAiExtensions(
  context: DiscoveryContext,
  extensionsDir: string | null,
  userDataDir: string | null,
  settingsFiles: string[][],
): IdeExtensionInfo[] {
  if (!extensionsDir) return [];
  if (!tryExists(context, extensionsDir)) return [];

  const pathApi = getPathApi(context.windows);
  const entries = tryListDirectory(context, extensionsDir);
  const settingsValues = readSettingsModelValues(context, userDataDir, settingsFiles);
  const extensions: IdeExtensionInfo[] = [];

  for (const entry of entries) {
    if (!entry || entry.startsWith(".")) continue;
    const id = normalizeExtensionId(entry);
    if (!AI_EXTENSION_PREFIXES.some((prefix) => id.startsWith(prefix))) continue;

    const manifestPath = pathApi.join(extensionsDir, entry, "package.json");
    const manifest = parseJsonWithComments(tryReadText(context, manifestPath) ?? "");
    if (!manifest) context.warnings.push(`extension manifest unreadable: ${entry}`);

    const models = manifest ? readManifestModels(manifest, id) : [];
    for (const value of settingsValuesForExtension(id, settingsValues)) {
      pushModel(models, value, "ide-settings");
    }

    const acpCapable = ACP_CAPABLE_EXTENSION_IDS.has(id);
    const version = manifest ? readString(manifest.version) : undefined;
    const displayName = manifest ? readString(manifest.displayName) : undefined;
    const manifestName = manifest ? readString(manifest.name) : undefined;

    extensions.push({
      id,
      name: displayName ?? manifestName ?? id,
      ...(version ? { version } : {}),
      models,
      acpCapable,
      detail: acpCapable
        ? "ACP-capable: exposes an Agent Client Protocol surface"
        : "not ACP-capable: no known ACP adapter",
    });
  }

  return extensions;
}

/* -------------------------------------------------------------------------- */
/* IDE assembly                                                               */
/* -------------------------------------------------------------------------- */

function buildIdeInfo(context: DiscoveryContext, definition: IdeDefinition): IdeInfo {
  const paths = definition.paths(context);
  const executable = resolveFirstExisting(context, paths.executables);
  const userDataDir = resolveFirstExisting(context, paths.userDataDirs);
  const installed = executable !== null || userDataDir !== null;

  let version: string | null = null;
  if (installed && executable) {
    const probe = tryRunVersion(context, executable, ["--version"]);
    if (probe?.ok) version = parseVersion(probe.stdout);
  }

  const aiExtensions = installed
    ? readAiExtensions(context, paths.extensionsDir, userDataDir, paths.settingsFiles)
    : [];

  return {
    id: definition.id,
    name: definition.name,
    kind: "ide",
    installed,
    version,
    executable,
    userDataDir: userDataDir ?? (installed ? paths.userDataDirs[0] ?? null : null),
    extensionsDir: installed ? paths.extensionsDir : null,
    aiExtensions,
    detail: buildIdeDetail(installed, aiExtensions.length),
  };
}

function jetBrainsInstallRoots(context: DiscoveryContext): string[] {
  const pathApi = getPathApi(context.windows);
  if (context.windows) {
    return [
      pathApi.join(context.localAppDataDir, "Programs"),
      pathApi.join(context.programFilesDir, "JetBrains"),
    ];
  }
  if (context.platform === "darwin") return ["/Applications"];
  return [pathApi.join(context.homeDir, ".local", "share", "JetBrains", "Toolbox", "apps"), "/opt"];
}

function jetBrainsDataRoots(context: DiscoveryContext): string[] {
  const pathApi = getPathApi(context.windows);
  if (context.windows) return [pathApi.join(context.appDataDir, "JetBrains")];
  if (context.platform === "darwin") {
    return [pathApi.join(context.homeDir, "Library", "Application Support", "JetBrains")];
  }
  return [
    pathApi.join(context.homeDir, ".config", "JetBrains"),
    pathApi.join(context.homeDir, ".local", "share", "JetBrains"),
  ];
}

function findJetBrainsExecutable(context: DiscoveryContext, installDirs: string[]): string | null {
  const pathApi = getPathApi(context.windows);
  for (const installDir of installDirs) {
    const binDir = pathApi.join(installDir, "bin");
    if (!tryExists(context, binDir)) continue;
    const entries = tryListDirectory(context, binDir);
    const preferred = context.windows
      ? entries.filter((entry) => entry.toLowerCase().endsWith(".exe"))
      : entries.filter((entry) => !entry.startsWith(".") && !entry.includes("."));
    for (const entry of preferred) {
      const candidate = pathApi.join(binDir, entry);
      if (tryExists(context, candidate)) return candidate;
    }
  }
  return null;
}

function findJetBrainsDataDir(context: DiscoveryContext): string | null {
  const pathApi = getPathApi(context.windows);
  const candidates: string[] = [];
  for (const root of jetBrainsDataRoots(context)) {
    if (!tryExists(context, root)) continue;
    for (const entry of tryListDirectory(context, root)) {
      if (!JETBRAINS_DATA_PATTERN.test(entry)) continue;
      candidates.push(pathApi.join(root, entry));
    }
  }
  candidates.sort((left, right) => right.localeCompare(left));
  const existing = candidates.find((candidate) => tryExists(context, candidate));
  return existing ?? null;
}

function findJetBrainsInstallDirs(context: DiscoveryContext): string[] {
  const pathApi = getPathApi(context.windows);
  const installDirs: string[] = [];
  for (const root of jetBrainsInstallRoots(context)) {
    if (!tryExists(context, root)) continue;
    for (const entry of tryListDirectory(context, root)) {
      if (!JETBRAINS_INSTALL_PATTERN.test(entry)) continue;
      const candidate = pathApi.join(root, entry);
      if (tryExists(context, candidate) && !installDirs.includes(candidate)) installDirs.push(candidate);
    }
  }
  installDirs.sort((left, right) => right.localeCompare(left));
  return installDirs;
}

function readJetBrainsInfo(context: DiscoveryContext): IdeInfo {
  const pathApi = getPathApi(context.windows);
  const installDirs = findJetBrainsInstallDirs(context);
  const executable = findJetBrainsExecutable(context, installDirs);
  const userDataDir = findJetBrainsDataDir(context);

  let version: string | null = null;
  if (userDataDir) {
    const buildFile = pathApi.join(userDataDir, "build.txt");
    if (tryExists(context, buildFile)) {
      const raw = tryReadText(context, buildFile);
      if (raw) version = parseDigitVersion(raw);
    }
  }

  const installed = installDirs.length > 0 || userDataDir !== null;
  return {
    id: "jetbrains",
    name: "JetBrains",
    kind: "ide",
    installed,
    version,
    executable,
    userDataDir,
    extensionsDir: null,
    aiExtensions: [],
    detail: installed
      ? `detected · ${installDirs.length} installation(s), plugins are not scanned`
      : "not installed",
  };
}

function discoverIdesInternal(context: DiscoveryContext): IdeInfo[] {
  const ides: IdeInfo[] = [];
  for (const definition of IDE_DEFINITIONS) {
    try {
      ides.push(buildIdeInfo(context, definition));
    } catch (error) {
      context.warnings.push(`${definition.id}: discovery failed (${describeError(error)})`);
      ides.push({
        id: definition.id,
        name: definition.name,
        kind: "ide",
        installed: false,
        version: null,
        executable: null,
        userDataDir: null,
        extensionsDir: null,
        aiExtensions: [],
        detail: "discovery failed",
      });
    }
  }

  try {
    ides.push(readJetBrainsInfo(context));
  } catch (error) {
    context.warnings.push(`jetbrains: discovery failed (${describeError(error)})`);
    ides.push({
      id: "jetbrains",
      name: "JetBrains",
      kind: "ide",
      installed: false,
      version: null,
      executable: null,
      userDataDir: null,
      extensionsDir: null,
      aiExtensions: [],
      detail: "discovery failed",
    });
  }

  return ides;
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Definitions for every CLI this build knows how to detect. */
export function getKnownCliDefinitions(): KnownCliDefinition[] {
  return CLI_DEFINITIONS.map(cloneDefinition);
}

/** Detects every known CLI agent. Never throws. */
export function discoverCliAgents(options: DiscoveryOptions = {}): CliAgentInfo[] {
  const warnings: string[] = [];
  try {
    return discoverCliAgentsInternal(createContext(options, warnings));
  } catch {
    return [];
  }
}

/** Detects every known IDE. Never throws. */
export function discoverIdes(options: DiscoveryOptions = {}): IdeInfo[] {
  const warnings: string[] = [];
  try {
    return discoverIdesInternal(createContext(options, warnings));
  } catch {
    return [];
  }
}

/** Detects CLIs and IDEs into one catalog with warnings. Never throws. */
export function discoverAgents(options: DiscoveryOptions = {}): AgentCatalog {
  const warnings: string[] = [];
  const fallbackPlatform = options.platform ?? hostPlatform();

  try {
    const context = createContext(options, warnings);
    const clis = discoverCliAgentsInternal(context);
    const ides = discoverIdesInternal(context);
    return {
      generatedAt: new Date().toISOString(),
      platform: context.platform,
      clis,
      ides,
      warnings: finalizeWarnings(warnings),
    };
  } catch (error) {
    warnings.push(`discovery aborted: ${describeError(error)}`);
    return {
      generatedAt: new Date().toISOString(),
      platform: fallbackPlatform,
      clis: [],
      ides: [],
      warnings: finalizeWarnings(warnings),
    };
  }
}
