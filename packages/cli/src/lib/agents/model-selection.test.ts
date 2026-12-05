import { describe, expect, it } from "bun:test";
import {
  AcpClient,
  getAcpTextContent,
  type AcpJsonRpcMessage,
  type AcpSessionUpdate,
  type AcpTransport,
} from "./acp-client";

class FakeTransport implements AcpTransport {
  readonly written: string[] = [];
  private lineHandler: ((line: string) => void) | null = null;

  write(line: string): void {
    this.written.push(line);
  }

  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }

  onExit(): void {}

  kill(): void {}

  push(message: AcpJsonRpcMessage): void {
    this.lineHandler?.(JSON.stringify(message));
  }

  respond(id: number | string, result: unknown): void {
    this.push({ jsonrpc: "2.0", id, result });
  }

  fail(id: number | string, code: number, message: string): void {
    this.push({ jsonrpc: "2.0", id, error: { code, message } });
  }

  notify(method: string, params: unknown): void {
    this.push({ jsonrpc: "2.0", method, params });
  }

  requests(method: string): AcpJsonRpcMessage[] {
    return this.written
      .map((line) => JSON.parse(line) as AcpJsonRpcMessage)
      .filter((message) => message.method === method);
  }

  lastRequest(method: string): AcpJsonRpcMessage | undefined {
    return this.requests(method).at(-1);
  }
}

async function beginSession(configOptions: unknown[] = []) {
  const transport = new FakeTransport();
  const updates: AcpSessionUpdate[] = [];
  const client = new AcpClient({
    command: "fake",
    transport,
    onSessionUpdate: (update) => updates.push(update),
  });

  const sessionPromise = client.newSession({ cwd: process.cwd() });
  const request = transport.lastRequest("session/new")!;
  transport.respond(request.id!, { sessionId: "sess_model", configOptions, modes: null });
  const session = await sessionPromise;

  return { transport, client, session, updates };
}

describe("ACP model selection", () => {
  it("exposes the session config options", async () => {
    const { session } = await beginSession([
      { id: "model", name: "Model", category: "model", currentValue: "a" },
    ]);
    expect(session.configOptions).toHaveLength(1);
    expect(session.configOptions[0]?.id).toBe("model");
  });

  it("selects a model through session/set_config_option", async () => {
    const { transport, client } = await beginSession([
      { id: "model", name: "Model", category: "model", currentValue: "a" },
    ]);

    const selectPromise = client.selectModel("opencode/gpt-5.1");
    const request = transport.lastRequest("session/set_config_option")!;
    expect((request.params as { configId: string }).configId).toBe("model");
    expect((request.params as { value: string }).value).toBe("opencode/gpt-5.1");
    transport.respond(request.id!, {});
    await expect(selectPromise).resolves.toBe(true);
  });

  it("falls back to session/set_model when no model config option exists", async () => {
    const { transport, client } = await beginSession([]);

    const selectPromise = client.selectModel("sonnet");
    const request = transport.lastRequest("session/set_model")!;
    expect((request.params as { modelId: string }).modelId).toBe("sonnet");
    transport.respond(request.id!, {});
    await expect(selectPromise).resolves.toBe(true);
  });

  it("returns false when the agent supports neither mechanism", async () => {
    const { transport, client } = await beginSession([]);

    const selectPromise = client.selectModel("unknown");
    const request = transport.lastRequest("session/set_model")!;
    transport.fail(request.id!, -32601, "method not found");
    await expect(selectPromise).resolves.toBe(false);
  });
});

describe("ACP thinking stream", () => {
  it("delivers agent_thought_chunk updates with their text", async () => {
    const { transport, client, updates } = await beginSession();
    const promptPromise = client.prompt("do it");
    const promptRequest = transport.lastRequest("session/prompt")!;

    transport.notify("session/update", {
      sessionId: "sess_model",
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Checking the repo..." },
      },
    });

    const thought = updates.find(
      (update) => update.sessionUpdate === "agent_thought_chunk",
    );
    expect(thought).toBeDefined();
    if (thought && "content" in thought) {
      expect(getAcpTextContent(thought.content)).toBe("Checking the repo...");
    }

    transport.respond(promptRequest.id!, { stopReason: "end_turn" });
    await promptPromise;
  });
});
