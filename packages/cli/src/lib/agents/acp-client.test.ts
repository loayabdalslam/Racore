import { describe, expect, test } from "bun:test";

import {
  ACP_PROTOCOL_VERSION,
  AcpClient,
  AcpRequestError,
  AcpTimeoutError,
  AcpTransportExitError,
  getAcpTextContent,
} from "./acp-client";
import type {
  AcpContentBlock,
  AcpJsonRpcMessage,
  AcpPermissionOutcome,
  AcpPermissionRequest,
  AcpSessionUpdate,
  AcpTransport,
} from "./acp-client";

// ---------------------------------------------------------------------------
// Fake transport
// ---------------------------------------------------------------------------

class FakeTransport implements AcpTransport {
  readonly written: string[] = [];
  killed = false;
  private lineHandler: ((line: string) => void) | null = null;
  private readonly exitHandlers: Array<(code: number | null) => void> = [];

  write(line: string): void {
    this.written.push(line);
  }

  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }

  onExit(handler: (code: number | null) => void): void {
    this.exitHandlers.push(handler);
  }

  kill(): void {
    this.killed = true;
  }

  pushRaw(line: string): void {
    if (!this.lineHandler) throw new Error("FakeTransport has no line handler");
    this.lineHandler(line);
  }

  push(message: AcpJsonRpcMessage): void {
    this.pushRaw(JSON.stringify(message));
  }

  respond(id: number | string, result: unknown): void {
    this.push({ jsonrpc: "2.0", id, result });
  }

  fail(id: number | string, code: number, message: string, data?: unknown): void {
    this.push({ jsonrpc: "2.0", id, error: { code, message, data } });
  }

  notify(method: string, params: unknown): void {
    this.push({ jsonrpc: "2.0", method, params });
  }

  exit(code: number | null): void {
    for (const handler of this.exitHandlers) handler(code);
  }
}

function parseMessage(line: string | undefined): AcpJsonRpcMessage {
  if (line === undefined) throw new Error("expected a written message");
  return JSON.parse(line) as AcpJsonRpcMessage;
}

function messages(fake: FakeTransport): AcpJsonRpcMessage[] {
  return fake.written.map(parseMessage);
}

function findRequest(
  fake: FakeTransport,
  method: string,
): AcpJsonRpcMessage {
  const found = messages(fake)
    .filter((message) => message.method === method)
    .at(-1);
  if (!found) throw new Error(`no "${method}" request was written`);
  return found;
}

function findResponse(
  fake: FakeTransport,
  id: number | string,
): AcpJsonRpcMessage {
  const found = messages(fake).find(
    (message) => message.id === id && message.method === undefined,
  );
  if (!found) throw new Error(`no response for id ${String(id)} was written`);
  return found;
}

function idOf(message: AcpJsonRpcMessage): number | string {
  if (message.id === undefined) throw new Error("expected a message id");
  return message.id;
}

function paramsOf(message: AcpJsonRpcMessage): Record<string, unknown> {
  if (
    typeof message.params !== "object" ||
    message.params === null ||
    Array.isArray(message.params)
  ) {
    throw new Error("expected object params");
  }
  return message.params as Record<string, unknown>;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 500,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AcpClient.initialize", () => {
  test("sends initialize with protocolVersion and clientInfo, then resolves", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({
      command: "fake-agent",
      transport: fake,
      clientInfo: { name: "test-client", version: "9.9.9" },
    });

    const pending = client.initialize();
    const request = findRequest(fake, "initialize");
    const params = paramsOf(request);

    expect(params.protocolVersion).toBe(ACP_PROTOCOL_VERSION);
    expect(params.protocolVersion).toBe(1);
    expect(params.clientInfo).toEqual({ name: "test-client", version: "9.9.9" });
    expect(params.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    });
    expect(client.pendingRequestCount).toBe(1);

    fake.respond(idOf(request), {
      protocolVersion: 1,
      agentCapabilities: { loadSession: false },
      agentInfo: { name: "fake-agent", version: "1.0.0" },
      authMethods: [],
    });

    const result = await pending;
    expect(result.protocolVersion).toBe(1);
    expect(result.agentInfo?.name).toBe("fake-agent");
    expect(client.protocolVersion).toBe(1);
    expect(client.pendingRequestCount).toBe(0);
    client.close();
  });
});

describe("AcpClient sessions and prompts", () => {
  test("newSession resolves a sessionId and prompt sends blocks with that sessionId", async () => {
    const fake = new FakeTransport();
    const updates: AcpSessionUpdate[] = [];
    const client = new AcpClient({
      command: "fake-agent",
      transport: fake,
      cwd: process.cwd(),
      onSessionUpdate: (update) => updates.push(update),
    });

    const sessionPromise = client.newSession();
    const sessionRequest = findRequest(fake, "session/new");
    const sessionParams = paramsOf(sessionRequest);
    expect(sessionParams.cwd).toBe(process.cwd());
    expect(sessionParams.mcpServers).toEqual([]);

    fake.respond(idOf(sessionRequest), { sessionId: "sess_1" });
    await expect(sessionPromise).resolves.toMatchObject({ sessionId: "sess_1" });
    expect(client.sessionId).toBe("sess_1");

    const promptPromise = client.prompt("hello");
    const promptRequest = findRequest(fake, "session/prompt");
    const promptParams = paramsOf(promptRequest);
    expect(promptParams.sessionId).toBe("sess_1");
    expect(promptParams.prompt).toEqual([{ type: "text", text: "hello" }]);

    // CRLF framing must be accepted, and text chunks accumulate.
    fake.pushRaw(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess_1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Hel" },
          },
        },
      })}\r\n`,
    );
    fake.notify("session/update", {
      sessionId: "sess_1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "lo" },
      },
    });
    fake.notify("session/update", {
      sessionId: "sess_1",
      update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking..." } },
    });

    fake.respond(idOf(promptRequest), { stopReason: "end_turn" });

    const result = await promptPromise;
    expect(result).toEqual({ text: "Hello", stopReason: "end_turn" });
    expect(updates).toHaveLength(3);
    expect(updates[0]?.sessionUpdate).toBe("agent_message_chunk");
    expect(client.sessionUpdates).toHaveLength(3);
    client.close();
  });

  test("accepts explicit content blocks", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    const sessionPromise = client.newSession();
    fake.respond(idOf(findRequest(fake, "session/new")), {
      sessionId: "sess_blocks",
    });
    await sessionPromise;

    const blocks: AcpContentBlock[] = [{ type: "text", text: "explicit" }];
    const promptPromise = client.prompt(blocks);
    const request = findRequest(fake, "session/prompt");
    expect(paramsOf(request).prompt).toEqual(blocks);

    fake.respond(idOf(request), { stopReason: "end_turn" });
    await expect(promptPromise).resolves.toEqual({
      text: "",
      stopReason: "end_turn",
    });
    client.close();
  });

  test("cancel sends a session/cancel notification without an id", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    const sessionPromise = client.newSession();
    fake.respond(idOf(findRequest(fake, "session/new")), { sessionId: "sess_c" });
    await sessionPromise;

    await client.cancel();
    const cancel = findRequest(fake, "session/cancel");
    expect(cancel.id).toBeUndefined();
    expect(paramsOf(cancel)).toEqual({ sessionId: "sess_c" });
    client.close();
  });
});

describe("AcpClient permission requests", () => {
  test("auto-answers session/request_permission with allow_once and prompt still resolves", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    const sessionPromise = client.newSession();
    fake.respond(idOf(findRequest(fake, "session/new")), { sessionId: "sess_p" });
    await sessionPromise;

    const promptPromise = client.prompt("run the tool");
    const promptRequest = findRequest(fake, "session/prompt");

    fake.push({
      jsonrpc: "2.0",
      id: 500,
      method: "session/request_permission",
      params: {
        sessionId: "sess_p",
        toolCall: { toolCallId: "call_1", title: "Run", kind: "execute" },
        options: [
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        ],
      },
    });

    await waitFor(() =>
      messages(fake).some((message) => message.id === 500 && message.method === undefined),
    );
    const permissionResponse = findResponse(fake, 500);
    expect(permissionResponse.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });

    fake.respond(idOf(promptRequest), { stopReason: "end_turn" });
    await expect(promptPromise).resolves.toEqual({
      text: "",
      stopReason: "end_turn",
    });
    client.close();
  });

  test("uses a custom onPermissionRequest handler", async () => {
    const fake = new FakeTransport();
    const seen: AcpPermissionRequest[] = [];
    const client = new AcpClient({
      command: "fake-agent",
      transport: fake,
      onPermissionRequest: (request): AcpPermissionOutcome => {
        seen.push(request);
        return { outcome: "cancelled" };
      },
    });

    const sessionPromise = client.newSession();
    fake.respond(idOf(findRequest(fake, "session/new")), { sessionId: "sess_custom" });
    await sessionPromise;

    const promptPromise = client.prompt("do it");
    const promptRequest = findRequest(fake, "session/prompt");

    fake.push({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: "sess_custom",
        toolCall: { toolCallId: "call_2" },
        options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }],
      },
    });

    await waitFor(() => messages(fake).some((message) => message.id === "perm-1"));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.toolCall.toolCallId).toBe("call_2");
    expect(findResponse(fake, "perm-1").result).toEqual({
      outcome: { outcome: "cancelled" },
    });

    fake.respond(idOf(promptRequest), { stopReason: "cancelled" });
    await expect(promptPromise).resolves.toEqual({
      text: "",
      stopReason: "cancelled",
    });
    client.close();
  });
});

describe("AcpClient failures", () => {
  test("rejects with the provider message and code from an error response", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    const pending = client.initialize();
    const request = findRequest(fake, "initialize");
    fake.fail(idOf(request), -32000, "Authentication required", { method: "oauth" });

    const error = await rejectionOf(pending);
    expect(error).toBeInstanceOf(AcpRequestError);
    if (!(error instanceof AcpRequestError)) throw new Error("unreachable");
    expect(error.code).toBe(-32000);
    expect(error.message).toBe("Authentication required");
    expect(error.data).toEqual({ method: "oauth" });
    expect(client.pendingRequestCount).toBe(0);
    client.close();
  });

  test("times out with a message naming the method", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({
      command: "fake-agent",
      transport: fake,
      requestTimeoutMs: 20,
    });

    const error = await rejectionOf(client.initialize());
    expect(error).toBeInstanceOf(AcpTimeoutError);
    if (!(error instanceof AcpTimeoutError)) throw new Error("unreachable");
    expect(error.message).toContain("initialize");
    expect(error.message).toContain("20ms");
    expect(client.pendingRequestCount).toBe(0);
    client.close();
  });

  test("rejects an in-flight prompt when the transport exits", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    const sessionPromise = client.newSession();
    fake.respond(idOf(findRequest(fake, "session/new")), { sessionId: "sess_x" });
    await sessionPromise;

    const promptPromise = client.prompt("long task");
    findRequest(fake, "session/prompt");

    fake.exit(7);

    const error = await rejectionOf(promptPromise);
    expect(error).toBeInstanceOf(AcpTransportExitError);
    if (!(error instanceof AcpTransportExitError)) throw new Error("unreachable");
    expect(error.message).toMatch(/exited/i);
    expect(error.message).toContain("7");
    expect(error.exitCode).toBe(7);
    expect(client.pendingRequestCount).toBe(0);
    client.close();
  });

  test("answers unsupported incoming methods with -32601", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    fake.push({
      jsonrpc: "2.0",
      id: 41,
      method: "fs/read_text_file",
      params: { sessionId: "sess_fs", path: "/tmp/x" },
    });
    fake.push({
      jsonrpc: "2.0",
      id: 42,
      method: "terminal/create",
      params: {},
    });

    await waitFor(
      () =>
        messages(fake).some((message) => message.id === 41) &&
        messages(fake).some((message) => message.id === 42),
    );
    expect(findResponse(fake, 41).error).toEqual({
      code: -32601,
      message: "Method not found: fs/read_text_file",
    });
    expect(findResponse(fake, 42).error).toEqual({
      code: -32601,
      message: "Method not found: terminal/create",
    });
    client.close();
  });

  test("close rejects pending requests and kills the transport", async () => {
    const fake = new FakeTransport();
    const client = new AcpClient({ command: "fake-agent", transport: fake });

    const pending = client.initialize();
    findRequest(fake, "initialize");
    client.close();

    const error = await rejectionOf(pending);
    expect(error).toBeInstanceOf(Error);
    expect(fake.killed).toBe(true);
    expect(client.pendingRequestCount).toBe(0);
  });
});

describe("getAcpTextContent", () => {
  test("extracts text only from text blocks", () => {
    expect(getAcpTextContent({ type: "text", text: "hi" })).toBe("hi");
    expect(getAcpTextContent({ type: "image", data: "x", mimeType: "image/png" })).toBeNull();
    expect(getAcpTextContent(null)).toBeNull();
    expect(getAcpTextContent("nope")).toBeNull();
  });
});
