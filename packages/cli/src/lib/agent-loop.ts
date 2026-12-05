import {
  type ChatMessage,
  type ModeType,
  type ProviderIdType,
  type ToolMessagePart,
} from "./app-schema";
import { getTodos } from "./todo-store";
import { isRetryableProviderError, defaultSleep, backoffDelay } from "./retry";
import type { TraceHandle } from "./trace";

/**
 * Auto-continue engine.
 *
 * The agent must never stop halfway through a task. The previous implementation
 * only looked at todo tool output inside the last assistant message, so a turn
 * that hit its step budget - or simply ended without a tool result - was treated
 * as finished. This version inspects the whole turn:
 *
 *  - unfinished todos (from the live store AND the last todo tool output),
 *  - a truncated turn (the model ran out of steps or hit the output limit),
 *  - a turn that ended mid-work with tool calls but no closing text,
 *  - explicit continuation signals in the text.
 *
 * It also detects stalls: repeated continuation rounds that change nothing stop
 * with a clear `stalled` reason instead of burning the round budget silently.
 */

export const DEFAULT_MAX_AUTO_CONTINUE_ROUNDS = 24;
export const DEFAULT_MAX_STALLED_ROUNDS = 3;

export const CONTINUATION_PROMPT =
  "Continue. Check getTodoList and work through any remaining pending or in_progress tasks. Do not ask for permission - keep going until all tasks are completed, then write the Final Report.";

export const TRUNCATED_CONTINUATION_PROMPT =
  "You were cut off before finishing (step or output limit). Resume exactly where you stopped: no recap, no repetition. Finish the remaining work, verify it, and end with the Final Report.";

export const STALLED_CONTINUATION_PROMPT =
  "Your previous rounds made no progress. Change approach: inspect the actual failure with a tool, fix the smallest missing piece, then continue. Do not restate the plan.";

export type AgentLoopSubmit = (params: {
  messages: ChatMessage[];
  mode: ModeType;
  model: string;
  provider: ProviderIdType;
  onUpdate?: (message: ChatMessage) => void;
}) => Promise<ChatMessage>;

export type AgentLoopStopReason = "completed" | "max-rounds" | "stalled" | "aborted" | "error";

export type AgentLoopResult = {
  messages: ChatMessage[];
  continuationRounds: number;
  stopReason: AgentLoopStopReason;
  error?: unknown;
  /** Human-readable explanation when the loop ends without completion. */
  notice?: string;
  stalledRounds?: number;
  tracePath?: string | null;
};

export type UnfinishedTodo = { id?: string; title?: string; status?: string };

export type NeedWorkReason =
  | "pending-todos"
  | "truncated"
  | "mid-work"
  | "continuation-signal"
  | "final-report"
  | "clean";

export type TurnInspection = {
  needsWork: boolean;
  reason: NeedWorkReason;
  unfinishedTodos: number;
  toolCalls: number;
  hasText: boolean;
  truncated: boolean;
  hasFinalReport: boolean;
};

function readTodos(output: unknown): Array<{ status?: string }> | null {
  if (!output || typeof output !== "object") return null;

  const maybeTodos = "todos" in output ? output.todos : null;
  if (Array.isArray(maybeTodos)) {
    return maybeTodos as Array<{ status?: string }>;
  }

  return null;
}

/** Tool message parts carry an `output`; narrow before reading it. */
function readTodosFromPart(part: ChatMessage["parts"][number]) {
  if (!part.type.startsWith("tool-")) return null;
  return readTodos((part as ToolMessagePart).output);
}

function countPending(todos: Array<{ status?: string }>) {
  return todos.filter((todo) => todo.status === "pending" || todo.status === "in_progress").length;
}

function getLastAssistant(messages: ChatMessage[]) {
  return [...messages].reverse().find((message) => message.role === "assistant") ?? null;
}

/**
 * Detect whether the latest assistant message says the agent still has work.
 * Tool output is authoritative; text markers are only a fallback for partial
 * responses where the model has not fetched the todo list yet.
 */
export function hasPendingTasks(messages: ChatMessage[]): boolean {
  const last = getLastAssistant(messages);
  if (!last) return false;

  const todoParts = last.parts.filter(
    (part) => part.type === "tool-getTodoList" || part.type === "tool-updateTodoList",
  );

  for (const part of [...todoParts].reverse()) {
    const todos = readTodosFromPart(part);
    if (!todos) continue;

    return countPending(todos) > 0;
  }

  const textParts = last.parts.filter((part) => part.type === "text");
  const fullText = textParts.map((part) => part.text).join("\n").toLowerCase();

  const hasFinalReport = /^#{1,6}\s*(final report|summary|completed|done)/m.test(fullText);
  const allTasksExplicitlyDone = /\ball tasks (are|have been) (completed|done|finished)\b/.test(fullText);

  if (hasFinalReport || allTasksExplicitlyDone) {
    return false;
  }

  const lastTextPart = textParts[textParts.length - 1];
  const lastText = lastTextPart ? lastTextPart.text.toLowerCase() : "";

  return (
    /\b(continuing|continue)\b/i.test(lastText) &&
    /\b(pending|in_progress|more tasks?)\b/i.test(lastText)
  );
}

function detectFinalReport(text: string) {
  const lower = text.toLowerCase();
  return (
    /^#{1,6}\s*(final report|summary|completed|done)/m.test(lower) ||
    /\ball tasks (are|have been) (completed|done|finished)\b/.test(lower)
  );
}

/**
 * Full-turn inspection used by the continuation loop. Accepts the live todo
 * store so tasks the user can see in the panel also keep the loop going.
 */
export function inspectTurn(
  messages: ChatMessage[],
  options: { getUnfinishedTodos?: () => UnfinishedTodo[] } = {},
): TurnInspection {
  const last = getLastAssistant(messages);
  if (!last) {
    return {
      needsWork: false,
      reason: "clean",
      unfinishedTodos: 0,
      toolCalls: 0,
      hasText: false,
      truncated: false,
      hasFinalReport: false,
    };
  }

  const toolParts = last.parts.filter((part) => part.type.startsWith("tool-"));
  const textParts = last.parts.filter((part) => part.type === "text");
  const text = textParts.map((part) => part.text).join("\n").trim();
  const todoParts = last.parts.filter(
    (part) => part.type === "tool-getTodoList" || part.type === "tool-updateTodoList",
  );

  let pendingFromTools = 0;
  for (const part of [...todoParts].reverse()) {
    const todos = readTodosFromPart(part);
    if (todos) {
      pendingFromTools = countPending(todos);
      break;
    }
  }

  const storeTodos = options.getUnfinishedTodos
    ? options.getUnfinishedTodos()
    : getTodos().filter((todo) => todo.status === "pending" || todo.status === "in_progress");
  const unfinishedTodos = Math.max(pendingFromTools, storeTodos.length);

  const metadata = last.metadata ?? {};
  const finishReason = typeof metadata.finishReason === "string" ? metadata.finishReason : "";
  const truncated = metadata.truncated === true || finishReason === "length";
  const hasFinalReport = detectFinalReport(text);
  const hasText = text.length > 0;

  const base = {
    unfinishedTodos,
    toolCalls: toolParts.length,
    hasText,
    truncated,
    hasFinalReport,
  };

  if (hasFinalReport) {
    return { ...base, needsWork: false, reason: "final-report" };
  }

  if (truncated) {
    return { ...base, needsWork: true, reason: "truncated" };
  }

  if (unfinishedTodos > 0) {
    return { ...base, needsWork: true, reason: "pending-todos" };
  }

  // Tool work happened but the model produced no closing text: it stopped
  // mid-turn (stream cut, provider error swallowed, or step budget exhausted).
  if (toolParts.length > 0 && !hasText) {
    return { ...base, needsWork: true, reason: "mid-work" };
  }

  if (hasPendingTasks(messages)) {
    return { ...base, needsWork: true, reason: "continuation-signal" };
  }

  return { ...base, needsWork: false, reason: "clean" };
}

export function createContinuationMessage(params: {
  mode: ModeType;
  model: string;
  provider: ProviderIdType;
  prompt?: string;
}): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text: params.prompt ?? CONTINUATION_PROMPT }],
    metadata: {
      mode: params.mode,
      provider: params.provider,
      model: params.model,
    },
  };
}

function delay(ms: number) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countToolCalls(messages: ChatMessage[]) {
  return messages
    .filter((message) => message.role === "assistant")
    .reduce((sum, message) => sum + message.parts.filter((part) => part.type.startsWith("tool-")).length, 0);
}

function progressSignature(messages: ChatMessage[], getUnfinishedTodos?: () => UnfinishedTodo[]) {
  const todos = getUnfinishedTodos
    ? getUnfinishedTodos()
    : getTodos().filter((todo) => todo.status !== "cancelled");
  const todoState = todos.map((todo) => `${todo.id ?? todo.title}:${todo.status}`).join(",");
  return `${countToolCalls(messages)}|${todoState}`;
}

function promptFor(reason: NeedWorkReason) {
  if (reason === "truncated") return TRUNCATED_CONTINUATION_PROMPT;
  return CONTINUATION_PROMPT;
}

export async function continueAgentLoop(params: {
  messages: ChatMessage[];
  mode: ModeType;
  model: string;
  provider: ProviderIdType;
  submitChat: AgentLoopSubmit;
  maxContinuationRounds?: number;
  /** Consecutive rounds with no new tool calls or todo changes before giving up. */
  maxStalledRounds?: number;
  /** Attempts per round for transient provider failures. */
  roundAttempts?: number;
  delayMs?: number;
  shouldAbort?: () => boolean;
  getUnfinishedTodos?: () => UnfinishedTodo[];
  trace?: TraceHandle | null;
  onContinuationStart?: (context: {
    round: number;
    messages: ChatMessage[];
    reason: NeedWorkReason;
  }) => void;
  onRoundComplete?: (context: {
    round: number;
    messages: ChatMessage[];
    inspection: TurnInspection;
  }) => void;
  onRoundError?: (context: { round: number; messages: ChatMessage[]; error: unknown }) => void;
  onNotice?: (notice: { message: string; reason: AgentLoopStopReason }) => void;
  onUpdate?: (message: ChatMessage, context: { round: number; messages: ChatMessage[] }) => void;
}): Promise<AgentLoopResult> {
  let currentMessages = params.messages;
  let continuationRounds = 0;
  let stalledRounds = 0;
  const maxContinuationRounds = params.maxContinuationRounds ?? DEFAULT_MAX_AUTO_CONTINUE_ROUNDS;
  const maxStalledRounds = Math.max(1, params.maxStalledRounds ?? DEFAULT_MAX_STALLED_ROUNDS);
  const roundAttempts = Math.max(1, params.roundAttempts ?? 2);
  const trace = params.trace ?? null;

  let inspection = inspectTurn(currentMessages, { getUnfinishedTodos: params.getUnfinishedTodos });
  let signature = progressSignature(currentMessages, params.getUnfinishedTodos);

  const finish = (stopReason: AgentLoopStopReason, extra: Partial<AgentLoopResult> = {}): AgentLoopResult => {
    const result: AgentLoopResult = {
      messages: currentMessages,
      continuationRounds,
      stopReason,
      stalledRounds,
      tracePath: trace?.path ?? null,
      ...extra,
    };
    trace?.end({
      stopReason,
      continuationRounds,
      stalledRounds,
      unfinishedTodos: inspection.unfinishedTodos,
      lastReason: inspection.reason,
      notice: result.notice,
    });
    if (result.notice) params.onNotice?.({ message: result.notice, reason: stopReason });
    return result;
  };

  while (inspection.needsWork) {
    if (params.shouldAbort?.()) {
      return finish("aborted", { notice: "Stopped by user." });
    }

    if (continuationRounds >= maxContinuationRounds) {
      return finish("max-rounds", {
        notice: `Stopped after ${continuationRounds} continuation rounds with unfinished work (last signal: ${inspection.reason}). Raise the round budget or split the task.`,
      });
    }

    if (stalledRounds >= maxStalledRounds) {
      return finish("stalled", {
        notice: `No progress for ${stalledRounds} consecutive rounds; stopped instead of looping. Last signal: ${inspection.reason}. Check the trace for the failing step.`,
      });
    }

    await delay(params.delayMs ?? 0);

    if (params.shouldAbort?.()) {
      return finish("aborted", { notice: "Stopped by user." });
    }

    continuationRounds += 1;
    const prompt = stalledRounds > 0 ? STALLED_CONTINUATION_PROMPT : promptFor(inspection.reason);
    const continuation = createContinuationMessage({
      mode: params.mode,
      model: params.model,
      provider: params.provider,
      prompt,
    });
    const withContinuation = [...currentMessages, continuation];
    params.onContinuationStart?.({ round: continuationRounds, messages: withContinuation, reason: inspection.reason });
    trace?.event("round.start", {
      round: continuationRounds,
      reason: inspection.reason,
      stalledRounds,
    });

    let streamingAssistantId: string | null = null;
    let lastError: unknown = null;
    let completed = false;

    for (let attempt = 1; attempt <= roundAttempts; attempt += 1) {
      try {
        const assistantMessage = await params.submitChat({
          messages: withContinuation,
          mode: params.mode,
          model: params.model,
          provider: params.provider,
          onUpdate: (partialMessage) => {
            streamingAssistantId = partialMessage.id;
            params.onUpdate?.(partialMessage, {
              round: continuationRounds,
              messages: withContinuation,
            });
          },
        });

        currentMessages = streamingAssistantId
          ? [...withContinuation, { ...assistantMessage, id: streamingAssistantId }]
          : [...withContinuation, assistantMessage];
        completed = true;
        break;
      } catch (error) {
        lastError = error;
        const retryable = attempt < roundAttempts && isRetryableProviderError(error);
        trace?.event("model.retry", {
          round: continuationRounds,
          attempt,
          retryable,
          error: error instanceof Error ? error.message : String(error),
        });
        if (!retryable) break;
        await defaultSleep(backoffDelay(attempt, 800, 8_000));
      }
    }

    if (!completed) {
      params.onRoundError?.({ round: continuationRounds, messages: withContinuation, error: lastError });
      trace?.event("error", {
        round: continuationRounds,
        error: lastError instanceof Error ? lastError.message : String(lastError),
      });
      return finish("error", {
        error: lastError,
        notice: `Round ${continuationRounds} failed: ${
          lastError instanceof Error ? lastError.message : String(lastError)
        }`,
      });
    }

    inspection = inspectTurn(currentMessages, { getUnfinishedTodos: params.getUnfinishedTodos });
    params.onRoundComplete?.({ round: continuationRounds, messages: currentMessages, inspection });

    const nextSignature = progressSignature(currentMessages, params.getUnfinishedTodos);
    if (nextSignature === signature) {
      stalledRounds += 1;
      trace?.event("stall", { round: continuationRounds, stalledRounds, signature: nextSignature });
    } else {
      stalledRounds = 0;
      signature = nextSignature;
    }

    trace?.event("round.end", {
      round: continuationRounds,
      needWork: inspection.needsWork,
      reason: inspection.reason,
      toolCalls: inspection.toolCalls,
      stalledRounds,
    });
  }

  return finish("completed");
}
