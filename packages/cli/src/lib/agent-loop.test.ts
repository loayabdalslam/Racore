import { describe, expect, it } from "bun:test";
import {
  CONTINUATION_PROMPT,
  TRUNCATED_CONTINUATION_PROMPT,
  continueAgentLoop,
  hasPendingTasks,
  inspectTurn,
} from "./agent-loop";
import { Mode, ProviderId, type ChatMessage } from "./app-schema";

function assistant(parts: ChatMessage["parts"], id: string = crypto.randomUUID()): ChatMessage {
  return { id, role: "assistant", parts };
}

function text(value: string): ChatMessage["parts"][number] {
  return { type: "text", text: value };
}

function todoTool(statuses: string[]): ChatMessage["parts"][number] {
  return {
    type: "tool-getTodoList",
    toolCallId: crypto.randomUUID(),
    output: {
      todos: statuses.map((status, index) => ({
        id: `todo-${index}`,
        title: `Task ${index + 1}`,
        status,
      })),
    },
    state: "output-available",
  };
}

describe("agent loop", () => {
  it("continues when the latest todo output has pending work", () => {
    expect(hasPendingTasks([assistant([todoTool(["completed", "pending"])])])).toBe(true);
    expect(hasPendingTasks([assistant([todoTool(["in_progress"])])])).toBe(true);
  });

  it("stops when todo output is complete", () => {
    expect(hasPendingTasks([assistant([todoTool(["completed", "completed"])])])).toBe(false);
    expect(hasPendingTasks([assistant([todoTool([])])])).toBe(false);
  });

  it("treats Final Report text as completion even when it mentions prior progress", () => {
    const message = assistant([
      text("## Final Report\nAll tasks are completed. The previous in progress item is done."),
    ]);

    expect(hasPendingTasks([message])).toBe(false);
  });

  it("uses text continuation signals as a fallback", () => {
    const message = assistant([text("Continuing because there are more tasks pending.")]);

    expect(hasPendingTasks([message])).toBe(true);
  });

  it("submits continuation rounds until tasks are completed", async () => {
    const submittedMessages: ChatMessage[][] = [];
    const start = [assistant([todoTool(["pending"])], "start")];

    const result = await continueAgentLoop({
      messages: start,
      mode: Mode.BUILD,
      model: "test-model",
      provider: ProviderId.OPENROUTER,
      submitChat: async ({ messages, onUpdate }) => {
        submittedMessages.push(messages);
        const completed = assistant([todoTool(["completed"]), text("## Final Report\nDone.")], "final");
        onUpdate?.({ ...completed, id: "streamed-final" });
        return completed;
      },
    });

    expect(result.stopReason).toBe("completed");
    expect(result.continuationRounds).toBe(1);
    expect(submittedMessages).toHaveLength(1);
    expect(submittedMessages[0]?.at(-1)?.role).toBe("user");
    expect((submittedMessages[0]?.at(-1)?.parts[0] as { text: string }).text).toBe(CONTINUATION_PROMPT);
    expect(result.messages.at(-1)?.id).toBe("streamed-final");
  });

  it("stops at the configured max continuation rounds", async () => {
    const start = [assistant([todoTool(["pending"])], "start")];

    const result = await continueAgentLoop({
      messages: start,
      mode: Mode.BUILD,
      model: "test-model",
      provider: ProviderId.OPENROUTER,
      maxContinuationRounds: 2,
      submitChat: async () => assistant([todoTool(["pending"])]),
    });

    expect(result.stopReason).toBe("max-rounds");
    expect(result.continuationRounds).toBe(2);
  });

  it("resumes a turn that was truncated by the step budget", async () => {
    const truncated: ChatMessage = {
      ...assistant([text("I started the refactor but ran out of steps")], "truncated"),
      metadata: { truncated: true, finishReason: "tool-calls" },
    };
    const prompts: string[] = [];

    const result = await continueAgentLoop({
      messages: [truncated],
      mode: Mode.BUILD,
      model: "test-model",
      provider: ProviderId.OPENROUTER,
      submitChat: async ({ messages }) => {
        const last = messages.at(-1);
        prompts.push((last?.parts[0] as { text: string }).text);
        return assistant([text("## Final Report\\nFinished.")], "done");
      },
    });

    expect(result.stopReason).toBe("completed");
    expect(result.continuationRounds).toBe(1);
    expect(prompts).toEqual([TRUNCATED_CONTINUATION_PROMPT]);
  });

  it("continues when tools ran but the turn ended without a closing message", () => {
    const message: ChatMessage = {
      ...assistant([
        { type: "tool-readFile", toolCallId: "c1", input: {}, output: "x", state: "output-available" },
      ]),
    };

    const inspection = inspectTurn([message]);
    expect(inspection.needsWork).toBe(true);
    expect(inspection.reason).toBe("mid-work");
  });

  it("keeps the turn alive after a transient provider error", async () => {
    let attempts = 0;

    const result = await continueAgentLoop({
      messages: [assistant([todoTool(["pending"])], "start")],
      mode: Mode.BUILD,
      model: "test-model",
      provider: ProviderId.OPENROUTER,
      roundAttempts: 2,
      submitChat: async () => {
        attempts += 1;
        if (attempts === 1) {
          const error = new Error("429 rate limited") as Error & { statusCode?: number };
          error.statusCode = 429;
          throw error;
        }
        return assistant([todoTool(["completed"]), text("## Final Report\\nDone.")], "done");
      },
    });

    expect(result.stopReason).toBe("completed");
    expect(attempts).toBe(2);
  });

  it("stops as stalled instead of looping when rounds make no progress", async () => {
    const stuck = (): ChatMessage => ({
      ...assistant([text("Still working on it")]),
      metadata: { truncated: true },
    });

    const result = await continueAgentLoop({
      messages: [stuck()],
      mode: Mode.BUILD,
      model: "test-model",
      provider: ProviderId.OPENROUTER,
      maxStalledRounds: 2,
      submitChat: async () => stuck(),
    });

    expect(result.stopReason).toBe("stalled");
    expect(result.continuationRounds).toBe(2);
    expect(result.notice).toContain("No progress");
  });
});
