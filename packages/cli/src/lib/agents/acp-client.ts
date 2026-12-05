/**
 * Minimal Agent Client Protocol (ACP) client over stdio.
 *
 * Protocol facts (verified against the ACP v1 docs and the released
 * `schema.json` from agentclientprotocol/agent-client-protocol):
 *
 * - Transport is JSON-RPC 2.0 over stdio, UTF-8, one JSON message per line
 *   terminated by `\n`. Messages MUST NOT contain embedded newlines and there
 *   are NO Content-Length headers (unlike LSP). Logs go to stderr.
 * - Current stable protocol version is the integer `1`.
 * - `session/cancel` is a notification (no `id`, no response), not a request.
 * - `session/update` notifications carry `params.sessionId` and
 *   `params.update`, discriminated by `update.sessionUpdate`.
 * - Permission requests are agent -> client requests named
 *   `session/request_permission`; the client answers with an outcome object.
 *
 * The transport is injectable so the client can be exercised without spawning
 * a real process. Node builtins only.
 */

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { buildSpawnSpec } from "./launch";

/** Latest stable ACP major protocol version. v2 is still a preview. */
export const ACP_PROTOCOL_VERSION = 1;

const DEFAULT_PROMPT_TIMEOUT_MS = 120_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const STDERR_TAIL_LIMIT = 4 * 1024;

const DEFAULT_CLIENT_INFO: AcpImplementation = {
  name: "racore-acp-client",
  version: "0.0.0",
};

// ---------------------------------------------------------------------------
// JSON-RPC envelope
// ---------------------------------------------------------------------------

export type AcpJsonRpcMessage = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

// ---------------------------------------------------------------------------
// Content blocks
// ---------------------------------------------------------------------------

export type AcpTextContent = {
  type: "text";
  text: string;
  annotations?: unknown;
};

export type AcpImageContent = {
  type: "image";
  data: string;
  mimeType: string;
  uri?: string;
  annotations?: unknown;
};

export type AcpAudioContent = {
  type: "audio";
  data: string;
  mimeType: string;
  annotations?: unknown;
};

export type AcpResourceLinkContent = {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
  title?: string;
  description?: string;
  size?: number;
  annotations?: unknown;
};

export type AcpEmbeddedResourceContent = {
  type: "resource";
  resource: {
    uri: string;
    text?: string;
    blob?: string;
    mimeType?: string;
  };
  annotations?: unknown;
};

/** The subset of ACP `ContentBlock` variants this client understands. */
export type AcpContentBlock =
  | AcpTextContent
  | AcpImageContent
  | AcpAudioContent
  | AcpResourceLinkContent
  | AcpEmbeddedResourceContent;

// ---------------------------------------------------------------------------
// Session updates
// ---------------------------------------------------------------------------

/** A streamed message chunk (`agent_message_chunk` et al.). */
export type AcpContentChunkUpdate = {
  sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk";
  content: AcpContentBlock;
  messageId?: string | null;
  _meta?: Record<string, unknown> | null;
};

export type AcpToolCallStatus = "pending" | "in_progress" | "completed" | "failed" | (string & {});

export type AcpToolCallUpdate = {
  sessionUpdate: "tool_call";
  toolCallId: string;
  title: string;
  name?: string | null;
  kind?: string;
  status?: AcpToolCallStatus;
  content?: readonly unknown[];
  locations?: readonly unknown[];
  rawInput?: unknown;
  rawOutput?: unknown;
  _meta?: Record<string, unknown> | null;
};

export type AcpToolCallStatusUpdate = {
  sessionUpdate: "tool_call_update";
  toolCallId: string;
  title?: string | null;
  name?: string | null;
  kind?: string;
  status?: AcpToolCallStatus;
  content?: readonly unknown[];
  locations?: readonly unknown[];
  rawInput?: unknown;
  rawOutput?: unknown;
  _meta?: Record<string, unknown> | null;
};

export type AcpPlanEntry = {
  content: string;
  priority: string;
  status: string;
};

export type AcpPlanUpdate = {
  sessionUpdate: "plan";
  entries: readonly AcpPlanEntry[];
  _meta?: Record<string, unknown> | null;
};

export type AcpCurrentModeUpdate = {
  sessionUpdate: "current_mode_update";
  currentModeId: string;
  _meta?: Record<string, unknown> | null;
};

export type AcpAvailableCommandsUpdate = {
  sessionUpdate: "available_commands_update";
  availableCommands: readonly {
    name: string;
    description?: string;
    input?: unknown;
  }[];
  _meta?: Record<string, unknown> | null;
};

export type AcpUsageUpdate = {
  sessionUpdate: "usage_update";
  used: number;
  size: number;
  cost?: { amount: number; currency: string };
  _meta?: Record<string, unknown> | null;
};

export type AcpSessionInfoUpdate = {
  sessionUpdate: "session_info_update";
  title?: string | null;
  updatedAt?: string | null;
  _meta?: Record<string, unknown> | null;
};

export type AcpNoticeUpdate = {
  sessionUpdate: "notice";
  severity: string;
  title: string;
  description?: string | null;
  _meta?: Record<string, unknown> | null;
};

/**
 * Fallback for session update variants this client does not model (the
 * protocol adds variants over time). It is forwarded to callers untouched.
 */
export type AcpUnknownSessionUpdate = {
  sessionUpdate: string;
  _meta?: Record<string, unknown> | null;
};

/** All `session/update` payloads this client may receive. */
export type AcpSessionUpdate =
  | AcpContentChunkUpdate
  | AcpToolCallUpdate
  | AcpToolCallStatusUpdate
  | AcpPlanUpdate
  | AcpCurrentModeUpdate
  | AcpAvailableCommandsUpdate
  | AcpUsageUpdate
  | AcpSessionInfoUpdate
  | AcpNoticeUpdate
  | AcpUnknownSessionUpdate;

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export type AcpPermissionOptionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always"
  | (string & {});

export type AcpPermissionOption = {
  optionId: string;
  name: string;
  kind: AcpPermissionOptionKind;
  _meta?: Record<string, unknown> | null;
};

export type AcpToolCallRef = {
  toolCallId: string;
  title?: string | null;
  name?: string | null;
  kind?: string;
  status?: AcpToolCallStatus;
  content?: readonly unknown[];
  locations?: readonly unknown[];
  rawInput?: unknown;
  rawOutput?: unknown;
};

/** Params of an incoming `session/request_permission` request. */
export type AcpPermissionRequest = {
  sessionId: string;
  toolCall: AcpToolCallRef;
  options: AcpPermissionOption[];
  _meta?: Record<string, unknown> | null;
};

/** Result of `session/request_permission`. */
export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

// ---------------------------------------------------------------------------
// Initialize / session / prompt types
// ---------------------------------------------------------------------------

export type AcpImplementation = {
  name: string;
  version: string;
  title?: string | null;
};

export type AcpAgentCapabilities = {
  loadSession?: boolean;
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  mcpCapabilities?: {
    http?: boolean;
    sse?: boolean;
  };
  sessionCapabilities?: Record<string, unknown>;
  auth?: Record<string, unknown>;
  [key: string]: unknown;
};

export type AcpAuthMethod = {
  id: string;
  name: string;
  description?: string;
  [key: string]: unknown;
};

export type AcpSessionConfigOption = {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: unknown;
  options?: Array<{ value?: string; name?: string }>;
};

export type AcpSessionSetup = {
  sessionId: string;
  configOptions: AcpSessionConfigOption[];
  modes: unknown;
};

export type AcpInitializeResult = {
  protocolVersion: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: AcpImplementation | null;
  authMethods?: AcpAuthMethod[];
  _meta?: Record<string, unknown> | null;
};

export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled"
  | (string & {});

export type AcpPromptResult = {
  text: string;
  stopReason: AcpStopReason;
};

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export type AcpTransport = {
  /** Write one complete JSON message. Trailing newline is not required. */
  write(line: string): void;
  /** Invoked once per incoming line/message. */
  onLine(handler: (line: string) => void): void;
  onExit(handler: (code: number | null) => void): void;
  kill(): void;
};

export type AcpClientOptions = {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  clientInfo?: AcpImplementation;
  clientCapabilities?: {
    fs?: { readTextFile?: boolean; writeTextFile?: boolean };
    terminal?: boolean;
  };
  /** Auto-answer for agent permission requests. Default: allow_once. */
  onPermissionRequest?: (
    request: AcpPermissionRequest,
  ) => Promise<AcpPermissionOutcome> | AcpPermissionOutcome;
  /** Applies to every request. Defaults: 120s prompt, 30s others. */
  requestTimeoutMs?: number;
  /** Injected in tests; when omitted a stdio subprocess transport is created. */
  transport?: AcpTransport;
  onSessionUpdate?: (update: AcpSessionUpdate) => void;
  onStderr?: (chunk: string) => void;
};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A JSON-RPC error response from the agent. */
export class AcpRequestError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpRequestError";
    this.code = code;
    this.data = data;
  }
}

/** A request that did not receive a response before its deadline. */
export class AcpTimeoutError extends Error {
  readonly method: string;
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`ACP request "${method}" timed out after ${timeoutMs}ms`);
    this.name = "AcpTimeoutError";
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

/** The agent subprocess (or injected transport) exited. */
export class AcpTransportExitError extends Error {
  readonly exitCode: number | null;
  readonly stderrTail: string;

  constructor(exitCode: number | null, stderrTail: string) {
    const tail = stderrTail.trim();
    const codePart = exitCode === null ? "without an exit code" : `with code ${exitCode}`;
    super(
      `ACP transport exited ${codePart}${tail ? `\n--- stderr (tail) ---\n${tail}` : ""}`,
    );
    this.name = "AcpTransportExitError";
    this.exitCode = exitCode;
    this.stderrTail = stderrTail;
  }
}

/** The client was closed locally while a request was in flight. */
export class AcpClientClosedError extends Error {
  constructor(message = "ACP client is closed") {
    super(message);
    this.name = "AcpClientClosedError";
  }
}

/** The peer answered with a malformed or semantically invalid payload. */
export class AcpProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AcpProtocolError";
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type PendingRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ActivePrompt = {
  sessionId: string;
  text: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Extract the text of a `{ type: "text", text }` content block, or `null` for
 * any other block shape.
 */
export function getAcpTextContent(block: unknown): string | null {
  if (!isRecord(block) || block.type !== "text") return null;
  return typeof block.text === "string" ? block.text : null;
}

function createAbortError(): Error {
  const error = new Error("ACP turn aborted");
  error.name = "AbortError";
  return error;
}

// ---------------------------------------------------------------------------
// Default stdio transport
// ---------------------------------------------------------------------------

function createStdioTransport(
  options: AcpClientOptions,
  onStderrChunk: (chunk: string) => void,
): AcpTransport {
  const launch = buildSpawnSpec([options.command, ...(options.args ?? [])]);
  const child = spawn(launch.command, launch.args, {
    stdio: ["pipe", "pipe", "pipe"],
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    windowsHide: true,
  });

  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let stdoutBuffer = "";
  let lineHandler: ((line: string) => void) | null = null;
  let exitHandler: ((code: number | null) => void) | null = null;
  let exited = false;

  const emitExit = (code: number | null): void => {
    if (exited) return;
    exited = true;
    exitHandler?.(code);
  };

  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutBuffer += typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
    let newline = stdoutBuffer.indexOf("\n");
    while (newline !== -1) {
      const line = stdoutBuffer.slice(0, newline).replace(/\r$/, "");
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line.trim().length > 0) lineHandler?.(line);
      newline = stdoutBuffer.indexOf("\n");
    }
  });

  child.stdout?.on("end", () => {
    stdoutBuffer += stdoutDecoder.end();
    const rest = stdoutBuffer.trim();
    stdoutBuffer = "";
    if (rest.length > 0) lineHandler?.(rest);
  });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
    if (text.length > 0) onStderrChunk(text);
  });

  child.on("exit", (code) => {
    emitExit(code);
  });

  child.on("error", (error) => {
    onStderrChunk(`[acp] failed to start "${options.command}": ${error.message}\n`);
    emitExit(null);
  });

  return {
    write(line: string): void {
      const stdin = child.stdin;
      if (!stdin || stdin.destroyed || stdin.writableEnded) {
        throw new Error("ACP stdin is not writable");
      }
      stdin.write(`${line}\n`);
    },
    onLine(handler: (line: string) => void): void {
      lineHandler = handler;
    },
    onExit(handler: (code: number | null) => void): void {
      exitHandler = handler;
    },
    kill(): void {
      try {
        child.stdin?.end();
      } catch {
        // stdin may already be closed
      }
      try {
        if (!exited) child.kill();
      } catch {
        // process may already be gone
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class AcpClient {
  private readonly options: AcpClientOptions;
  private readonly transport: AcpTransport;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly updates: AcpSessionUpdate[] = [];
  private nextId = 1;
  private closed = false;
  private activePrompt: ActivePrompt | null = null;
  private stderrTail = "";
  private internalSessionId: string | null = null;
  private internalProtocolVersion: number | string | null = null;
  private internalAuthMethods: AcpAuthMethod[] = [];
  private internalAgentCapabilities: AcpAgentCapabilities | null = null;
  private internalConfigOptions: AcpSessionConfigOption[] = [];
  private internalModes: unknown = null;

  constructor(options: AcpClientOptions) {
    this.options = options;
    this.transport =
      options.transport ??
      createStdioTransport(options, (chunk) => {
        this.appendStderr(chunk);
        options.onStderr?.(chunk);
      });

    this.transport.onLine((line) => {
      this.handleLine(line);
    });
    this.transport.onExit((code) => {
      this.handleExit(code);
    });
  }

  get sessionId(): string | null {
    return this.internalSessionId;
  }

  get protocolVersion(): number | string | null {
    return this.internalProtocolVersion;
  }

  /** Number of in-flight requests (test/debug helper). */
  get pendingRequestCount(): number {
    return this.pending.size;
  }

  /** Every `session/update` received so far, in arrival order. */
  get sessionUpdates(): readonly AcpSessionUpdate[] {
    return [...this.updates];
  }

  async initialize(): Promise<AcpInitializeResult> {
    const capabilities = this.options.clientCapabilities;
    const params = {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientInfo: this.options.clientInfo ?? DEFAULT_CLIENT_INFO,
      clientCapabilities: {
        fs: {
          readTextFile: capabilities?.fs?.readTextFile === true,
          writeTextFile: capabilities?.fs?.writeTextFile === true,
        },
        terminal: capabilities?.terminal === true,
      },
    };

    const raw = await this.request("initialize", params);
    const result = asRecord(raw);
    const version = result.protocolVersion;
    if (typeof version !== "number" && typeof version !== "string") {
      throw new AcpProtocolError("initialize response is missing protocolVersion");
    }

    this.internalProtocolVersion = version;
    if (version !== ACP_PROTOCOL_VERSION) {
      this.appendStderr(
        `[acp] agent negotiated protocol version ${String(version)} (client supports ${ACP_PROTOCOL_VERSION})\n`,
      );
    }

    const agentCapabilities = isRecord(result.agentCapabilities)
      ? (result.agentCapabilities as AcpAgentCapabilities)
      : undefined;
    this.internalAgentCapabilities = agentCapabilities ?? null;

    const authMethods = this.parseAuthMethods(result.authMethods);
    this.internalAuthMethods = authMethods;

    return {
      protocolVersion: typeof version === "number" ? version : ACP_PROTOCOL_VERSION,
      agentCapabilities,
      agentInfo: this.parseImplementation(result.agentInfo),
      authMethods,
    };
  }

  async authenticate(methodId?: string): Promise<void> {
    const resolvedMethodId = methodId ?? this.internalAuthMethods[0]?.id;
    if (!resolvedMethodId) {
      throw new AcpProtocolError(
        "authenticate requires a methodId; the agent advertised no authentication methods",
      );
    }
    await this.request("authenticate", { methodId: resolvedMethodId });
  }

  async newSession(params?: {
    cwd?: string;
    mcpServers?: unknown[];
  }): Promise<AcpSessionSetup> {
    const cwd = resolve(params?.cwd ?? this.options.cwd ?? process.cwd());
    const raw = await this.request("session/new", {
      cwd,
      mcpServers: params?.mcpServers ?? [],
    });
    const result = asRecord(raw);
    if (typeof result.sessionId !== "string" || result.sessionId.length === 0) {
      throw new AcpProtocolError("session/new response is missing sessionId");
    }
    this.internalSessionId = result.sessionId;
    this.internalConfigOptions = Array.isArray(result.configOptions)
      ? (result.configOptions as AcpSessionConfigOption[])
      : [];
    this.internalModes = result.modes ?? null;
    return {
      sessionId: result.sessionId,
      configOptions: this.internalConfigOptions,
      modes: this.internalModes,
    };
  }

  get configOptions(): AcpSessionConfigOption[] {
    return [...this.internalConfigOptions];
  }

  /**
   * Pick a model on the agent session. ACP v1 agents expose model choice either
   * as a `model` config option or as a dedicated `session/set_model` method, so
   * both are attempted. Returns false when the agent exposes neither.
   */
  async selectModel(modelId: string): Promise<boolean> {
    const sessionId = this.internalSessionId;
    if (!sessionId) {
      throw new AcpProtocolError("sessionId is not set; call newSession() before selectModel()");
    }

    const configOption = this.internalConfigOptions.find(
      (option) =>
        option.category === "model" ||
        option.id.toLowerCase() === "model" ||
        option.id.toLowerCase().includes("model") ||
        (option.name ?? "").toLowerCase().includes("model"),
    );

    if (configOption) {
      try {
        await this.request("session/set_config_option", {
          sessionId,
          configId: configOption.id,
          value: modelId,
        });
        return true;
      } catch {
        // Fall through to the dedicated method below.
      }
    }

    try {
      await this.request("session/set_model", { sessionId, modelId });
      return true;
    } catch {
      return false;
    }
  }

  /** Switch the agent's session mode (build/plan/etc.) when it exposes modes. */
  async setMode(modeId: string): Promise<boolean> {
    const sessionId = this.internalSessionId;
    if (!sessionId) {
      throw new AcpProtocolError("sessionId is not set; call newSession() before setMode()");
    }
    try {
      await this.request("session/set_mode", { sessionId, modeId });
      return true;
    } catch {
      return false;
    }
  }

  async prompt(prompt: AcpContentBlock[] | string): Promise<AcpPromptResult> {
    const sessionId = this.internalSessionId;
    if (!sessionId) {
      throw new AcpProtocolError("sessionId is not set; call newSession() before prompt()");
    }
    if (this.activePrompt) {
      throw new AcpProtocolError("a prompt is already in progress");
    }

    const blocks: AcpContentBlock[] =
      typeof prompt === "string" ? [{ type: "text", text: prompt }] : prompt;
    const active: ActivePrompt = { sessionId, text: "" };
    this.activePrompt = active;

    try {
      const raw = await this.request("session/prompt", {
        sessionId,
        prompt: blocks,
      });
      const result = asRecord(raw);
      const stopReason: AcpStopReason =
        typeof result.stopReason === "string" ? result.stopReason : "end_turn";
      return { text: active.text, stopReason };
    } finally {
      if (this.activePrompt === active) this.activePrompt = null;
    }
  }

  /** `session/cancel` is a notification in ACP: no id, no response. */
  async cancel(): Promise<void> {
    const sessionId = this.internalSessionId;
    if (!sessionId) return;
    this.sendMessage({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId },
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;

    const error = new AcpClientClosedError();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.activePrompt = null;

    try {
      this.transport.kill();
    } catch {
      // best-effort shutdown
    }
  }

  // -- request/response plumbing -------------------------------------------

  private request(
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new AcpClientClosedError());
    }

    const id = this.nextId++;
    const timeout =
      timeoutMs ??
      this.options.requestTimeoutMs ??
      (method === "session/prompt"
        ? DEFAULT_PROMPT_TIMEOUT_MS
        : DEFAULT_REQUEST_TIMEOUT_MS);

    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        rejectPromise(new AcpTimeoutError(method, timeout));
      }, timeout);

      this.pending.set(String(id), {
        method,
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
      });

      this.sendMessage({ jsonrpc: "2.0", id, method, params });
    });
  }

  private sendMessage(message: AcpJsonRpcMessage): void {
    if (this.closed) return;
    try {
      this.transport.write(JSON.stringify(message));
    } catch (error) {
      this.appendStderr(`[acp] failed to write message: ${errorMessage(error)}\n`);
    }
  }

  private sendResult(id: number | string, result: unknown): void {
    this.sendMessage({ jsonrpc: "2.0", id, result });
  }

  private sendError(id: number | string, code: number, message: string): void {
    this.sendMessage({ jsonrpc: "2.0", id, error: { code, message } });
  }

  // -- incoming messages ----------------------------------------------------

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const preview = trimmed.length > 120 ? `${trimmed.slice(0, 120)}...` : trimmed;
      this.appendStderr(`[acp] ignored non-JSON stdout line: ${preview}\n`);
      return;
    }

    if (!isRecord(parsed) || parsed.jsonrpc !== "2.0") {
      this.appendStderr("[acp] ignored stdout line that is not a JSON-RPC 2.0 message\n");
      return;
    }

    const message = parsed as AcpJsonRpcMessage;

    if (typeof message.method === "string") {
      if (message.id !== undefined) {
        void this.handleAgentRequest(message.id, message.method, message.params);
      } else {
        this.handleNotification(message.method, message.params);
      }
      return;
    }

    if (message.id !== undefined) {
      this.handleResponse(message);
    }
  }

  private handleResponse(message: AcpJsonRpcMessage): void {
    const key = String(message.id);
    const pending = this.pending.get(key);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pending.delete(key);

    if (message.error) {
      pending.reject(
        new AcpRequestError(
          message.error.code,
          message.error.message,
          message.error.data,
        ),
      );
      return;
    }

    pending.resolve(message.result);
  }

  private handleNotification(method: string, params: unknown): void {
    if (method === "session/update") {
      this.handleSessionUpdate(params);
    }
  }

  private handleSessionUpdate(params: unknown): void {
    const record = asRecord(params);
    const updateRecord = record.update;
    if (!isRecord(updateRecord) || typeof updateRecord.sessionUpdate !== "string") {
      this.appendStderr("[acp] ignored malformed session/update payload\n");
      return;
    }

    const update = updateRecord as AcpSessionUpdate;
    this.updates.push(update);

    const active = this.activePrompt;
    if (active) {
      const updateSessionId =
        typeof record.sessionId === "string" ? record.sessionId : null;
      if (
        (updateSessionId === null || updateSessionId === active.sessionId) &&
        update.sessionUpdate === "agent_message_chunk" &&
        "content" in update
      ) {
        const text = getAcpTextContent(update.content);
        if (text !== null) active.text += text;
      }
    }

    try {
      this.options.onSessionUpdate?.(update);
    } catch (error) {
      this.appendStderr(`[acp] onSessionUpdate threw: ${errorMessage(error)}\n`);
    }
  }

  private handleExit(code: number | null): void {
    this.closed = true;
    const error = new AcpTransportExitError(code, this.stderrTail);

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.activePrompt = null;
  }

  private async handleAgentRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      switch (method) {
        case "session/request_permission":
          await this.handlePermissionRequest(id, params);
          return;
        case "fs/read_text_file":
          await this.handleReadTextFile(id, params);
          return;
        case "fs/write_text_file":
          await this.handleWriteTextFile(id, params);
          return;
        default:
          this.sendError(id, -32601, `Method not found: ${method}`);
      }
    } catch (error) {
      this.sendError(id, -32603, `Internal error: ${errorMessage(error)}`);
    }
  }

  private async handlePermissionRequest(
    id: number | string,
    params: unknown,
  ): Promise<void> {
    const record = asRecord(params);
    const options: AcpPermissionOption[] = Array.isArray(record.options)
      ? record.options.filter(isRecord).map((option) => ({
          optionId: typeof option.optionId === "string" ? option.optionId : "",
          name: typeof option.name === "string" ? option.name : "",
          kind: typeof option.kind === "string" ? option.kind : "",
        }))
      : [];

    const toolCallRecord = asRecord(record.toolCall);
    const request: AcpPermissionRequest = {
      sessionId:
        typeof record.sessionId === "string"
          ? record.sessionId
          : this.internalSessionId ?? "",
      toolCall: {
        toolCallId:
          typeof toolCallRecord.toolCallId === "string" ? toolCallRecord.toolCallId : "",
        title:
          typeof toolCallRecord.title === "string" ? toolCallRecord.title : undefined,
        kind:
          typeof toolCallRecord.kind === "string" ? toolCallRecord.kind : undefined,
        status:
          typeof toolCallRecord.status === "string" ? toolCallRecord.status : undefined,
      },
      options,
    };

    let outcome: AcpPermissionOutcome;
    if (this.options.onPermissionRequest) {
      try {
        outcome = await this.options.onPermissionRequest(request);
      } catch (error) {
        this.appendStderr(
          `[acp] onPermissionRequest threw: ${errorMessage(error)}; cancelling\n`,
        );
        outcome = { outcome: "cancelled" };
      }
    } else {
      outcome = this.defaultPermissionOutcome(options);
    }

    this.sendResult(id, { outcome });
  }

  private defaultPermissionOutcome(
    options: AcpPermissionOption[],
  ): AcpPermissionOutcome {
    const allowOnce = options.find((option) => option.kind === "allow_once");
    const chosen = allowOnce ?? options[0];
    if (!chosen || chosen.optionId.length === 0) return { outcome: "cancelled" };
    return { outcome: "selected", optionId: chosen.optionId };
  }

  private async handleReadTextFile(
    id: number | string,
    params: unknown,
  ): Promise<void> {
    if (this.options.clientCapabilities?.fs?.readTextFile !== true) {
      this.sendError(id, -32601, "Method not found: fs/read_text_file");
      return;
    }

    const record = asRecord(params);
    const path = record.path;
    if (typeof path !== "string" || !isAbsolute(path)) {
      this.sendError(id, -32602, "fs/read_text_file requires an absolute path");
      return;
    }

    try {
      let content = await readFile(path, "utf8");
      const line = typeof record.line === "number" ? record.line : undefined;
      const limit = typeof record.limit === "number" ? record.limit : undefined;
      if (line !== undefined || limit !== undefined) {
        const lines = content.split(/\r?\n/);
        const start = Math.max(0, (line ?? 1) - 1);
        const end = limit === undefined ? undefined : start + Math.max(0, limit);
        content = lines.slice(start, end).join("\n");
      }
      this.sendResult(id, { content });
    } catch (error) {
      this.sendError(id, -32002, `Failed to read ${path}: ${errorMessage(error)}`);
    }
  }

  private async handleWriteTextFile(
    id: number | string,
    params: unknown,
  ): Promise<void> {
    if (this.options.clientCapabilities?.fs?.writeTextFile !== true) {
      this.sendError(id, -32601, "Method not found: fs/write_text_file");
      return;
    }

    const record = asRecord(params);
    const path = record.path;
    const content = record.content;
    if (typeof path !== "string" || !isAbsolute(path)) {
      this.sendError(id, -32602, "fs/write_text_file requires an absolute path");
      return;
    }
    if (typeof content !== "string") {
      this.sendError(id, -32602, "fs/write_text_file requires string content");
      return;
    }

    try {
      await writeFile(path, content, "utf8");
      this.sendResult(id, {});
    } catch (error) {
      this.sendError(id, -32002, `Failed to write ${path}: ${errorMessage(error)}`);
    }
  }

  // -- misc -----------------------------------------------------------------

  private appendStderr(chunk: string): void {
    this.stderrTail = `${this.stderrTail}${chunk}`.slice(-STDERR_TAIL_LIMIT);
  }

  private parseAuthMethods(value: unknown): AcpAuthMethod[] {
    if (!Array.isArray(value)) return [];
    const methods: AcpAuthMethod[] = [];
    for (const entry of value) {
      if (!isRecord(entry)) continue;
      if (typeof entry.id !== "string" || typeof entry.name !== "string") continue;
      methods.push({
        ...entry,
        id: entry.id,
        name: entry.name,
        description:
          typeof entry.description === "string" ? entry.description : undefined,
      });
    }
    return methods;
  }

  private parseImplementation(value: unknown): AcpImplementation | null {
    if (!isRecord(value)) return null;
    if (typeof value.name !== "string" || typeof value.version !== "string") {
      return null;
    }
    return {
      name: value.name,
      version: value.version,
      title: typeof value.title === "string" ? value.title : null,
    };
  }
}

// ---------------------------------------------------------------------------
// One-shot helper
// ---------------------------------------------------------------------------

/**
 * Spawn an ACP agent, run a single prompt turn, and always close it.
 *
 * `timeoutMs` is applied to every request of the turn (initialize, session/new
 * and session/prompt).
 */
export async function runAcpTurn(options: {
  command: string[];
  cwd: string;
  prompt: string;
  /** Model to request on the agent session, when it exposes one. */
  model?: string | null;
  onChunk?: (text: string) => void;
  /** Streams the agent's thinking (ACP agent_thought_chunk). */
  onThought?: (text: string) => void;
  onUpdate?: (update: AcpSessionUpdate) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}): Promise<{ text: string; stopReason: string; modelSelected: boolean }> {
  const [command, ...args] = options.command;
  if (!command) {
    throw new Error("runAcpTurn requires a non-empty command array");
  }
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const client = new AcpClient({
    command,
    args,
    cwd: options.cwd,
    env: options.env,
    requestTimeoutMs: options.timeoutMs,
    onSessionUpdate: (update) => {
      options.onUpdate?.(update);
      if (update.sessionUpdate === "agent_message_chunk" && "content" in update) {
        const text = getAcpTextContent(update.content);
        if (text !== null && text.length > 0) options.onChunk?.(text);
      } else if (
        update.sessionUpdate === "agent_thought_chunk" &&
        "content" in update
      ) {
        const thought = getAcpTextContent(update.content);
        if (thought !== null && thought.length > 0) options.onThought?.(thought);
      }
    },
  });

  let modelSelected = false;
  const turnPromise = (async (): Promise<AcpPromptResult> => {
    await client.initialize();
    await client.newSession({ cwd: options.cwd });
    if (options.model) {
      modelSelected = await client.selectModel(options.model).catch(() => false);
    }
    return client.prompt(options.prompt);
  })();
  // If abort wins the race, the promise below is still closed out in `finally`.
  turnPromise.catch(() => {});

  let abortListener: (() => void) | null = null;
  const aborted = new Promise<never>((_resolve, reject) => {
    const signal = options.signal;
    if (!signal) return;
    abortListener = () => {
      void client.cancel();
      reject(createAbortError());
    };
    if (signal.aborted) {
      abortListener();
      return;
    }
    signal.addEventListener("abort", abortListener, { once: true });
  });

  try {
    const result = await Promise.race([turnPromise, aborted]);
    return { text: result.text, stopReason: result.stopReason, modelSelected };
  } finally {
    if (options.signal && abortListener) {
      options.signal.removeEventListener("abort", abortListener);
    }
    client.close();
  }
}
