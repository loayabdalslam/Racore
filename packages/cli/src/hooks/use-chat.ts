import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_MAX_AUTO_CONTINUE_ROUNDS, DEFAULT_MAX_STALLED_ROUNDS, continueAgentLoop } from "../lib/agent-loop";
import { submitChat } from "../lib/chat-service";
import { compactMessages, estimateMessageTokens } from "../lib/context-compactor";
import { reportContextUsage } from "../lib/context-usage-store";
import { onSessionAction } from "../lib/session-actions";
import {
  type ChatMessage as Message,
  type ModeType,
  type ProviderIdType,
} from "../lib/app-schema";
import { appendMessages } from "../lib/session-store";
import { loadConfig } from "../lib/config-store";
import { startTrace, type TraceHandle } from "../lib/trace";

export type { Message };

export function useChat(sessionId: string, initialMessages: Message[]) {
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [error, setError] = useState<Error | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stopReason, setStopReason] = useState<string | null>(null);
  const [tracePath, setTracePath] = useState<string | null>(null);
  const autoContinueRoundRef = useRef(0);
  const abortRef = useRef(false);
  const traceRef = useRef<TraceHandle | null>(null);

  const submit = useCallback(
    async (params: {
      userText: string;
      mode: ModeType;
      model: string;
      provider: ProviderIdType;
      agentTarget?: string | null;
      agentModel?: string | null;
    }) => {
      abortRef.current = false;
      autoContinueRoundRef.current = 0;
      setError(null);
      setNotice(null);
      setStopReason(null);
      setTracePath(null);

      const tuning = loadConfig().tuning ?? {};
      const trace = startTrace({
        kind: "turn",
        label: params.userText.slice(0, 120),
        sessionId,
        meta: {
          mode: params.mode,
          provider: params.provider,
          model: params.model,
          agentTarget: params.agentTarget ?? null,
        },
      });
      traceRef.current = trace;

      const userMessage: Message = {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: params.userText }],
        metadata: {
          mode: params.mode,
          provider: params.provider,
          model: params.model,
        },
      };

      const pendingMessages = [...messages, userMessage];
      setMessages(pendingMessages);
      setStatus("streaming");

      let streamingAssistantId: string | null = null;

      const runTurn = async (turnMessages: Message[]) => {
        const assistantMessage = await submitChat({
          messages: turnMessages,
          mode: params.mode,
          model: params.model,
          provider: params.provider,
          agentTarget: params.agentTarget ?? null,
          agentModel: params.agentModel ?? null,
          maxSteps: tuning.maxSteps,
          trace,
          onUpdate: (partialMessage) => {
            streamingAssistantId = partialMessage.id;
            setMessages((currentMessages) => {
              const existingIndex = currentMessages.findIndex((message) => message.id === partialMessage.id);
              if (existingIndex === -1) {
                return [...turnMessages, partialMessage];
              }
              const nextMessages = [...currentMessages];
              nextMessages[existingIndex] = partialMessage;
              return nextMessages;
            });
          },
        });

        return streamingAssistantId
          ? [...turnMessages, { ...assistantMessage, id: streamingAssistantId }]
          : [...turnMessages, assistantMessage];
      };

      try {
        let currentMessages = await runTurn(pendingMessages);
        setMessages(currentMessages);
        appendMessages(sessionId, currentMessages);

        const loopResult = await continueAgentLoop({
          messages: currentMessages,
          mode: params.mode,
          model: params.model,
          provider: params.provider,
          maxContinuationRounds: tuning.maxContinuationRounds ?? DEFAULT_MAX_AUTO_CONTINUE_ROUNDS,
          maxStalledRounds: tuning.maxStalledRounds ?? DEFAULT_MAX_STALLED_ROUNDS,
          shouldAbort: () => abortRef.current,
          trace,
          // An external ACP agent tracks its own plan; the local todo store is
          // not a reliable completion signal for it.
          getUnfinishedTodos: params.agentTarget ? () => [] : undefined,
          submitChat: async ({ messages: turnMessages, onUpdate }) =>
            submitChat({
              messages: turnMessages,
              mode: params.mode,
              model: params.model,
              provider: params.provider,
              agentTarget: params.agentTarget ?? null,
              agentModel: params.agentModel ?? null,
              maxSteps: tuning.maxSteps,
              trace,
              onUpdate,
            }),
          onContinuationStart: ({ round }) => {
            autoContinueRoundRef.current = round;
          },
          onUpdate: (partialMessage, { messages: turnMessages }) => {
            setMessages((currentMessages) => {
              const index = currentMessages.findIndex((message) => message.id === partialMessage.id);
              if (index === -1) return [...turnMessages, partialMessage];
              const next = [...currentMessages];
              next[index] = partialMessage;
              return next;
            });
          },
          onRoundComplete: ({ messages: nextMessages }) => {
            currentMessages = nextMessages;
            setMessages(nextMessages);
            appendMessages(sessionId, nextMessages);
          },
          onNotice: ({ message }) => setNotice(message),
        });

        currentMessages = loopResult.messages;
        setMessages(currentMessages);
        appendMessages(sessionId, currentMessages);
        setStopReason(loopResult.stopReason);
        setTracePath(loopResult.tracePath ?? trace.path);

        if (loopResult.stopReason === "error") {
          setError(
            loopResult.error instanceof Error
              ? loopResult.error
              : new Error(String(loopResult.error)),
          );
          setStatus("error");
          return;
        }

        setStatus("ready");
      } catch (submitError) {
        const resolved = submitError instanceof Error ? submitError : new Error(String(submitError));
        trace.event("error", { error: resolved.message });
        trace.end({ stopReason: "error", error: resolved.message });
        setError(resolved);
        setStatus("error");
      }
    },
    [messages, sessionId],
  );

  const abort = useCallback(async () => {
    abortRef.current = true;
    traceRef.current?.event("abort", {});
    setStatus("ready");
  }, []);

  // Respond to the global /compact command for the active session.
  useEffect(
    () =>
      onSessionAction((action) => {
        if (action !== "compact") return;

        setMessages((currentMessages) => {
          const result = compactMessages(currentMessages, { maxTokens: 1, keepRecent: 6 });
          reportContextUsage({
            estimatedTokens: estimateMessageTokens(result.messages),
            compacted: true,
          });
          try {
            appendMessages(sessionId, result.messages);
          } catch {
            // Session may not be persisted yet; in-memory compaction still applies.
          }
          return result.messages;
        });
      }),
    [sessionId],
  );

  return useMemo(
    () => ({
      messages,
      status,
      error,
      notice,
      stopReason,
      tracePath,
      submit,
      abort,
      interrupt: abort,
    }),
    [abort, error, messages, notice, status, stopReason, submit, tracePath],
  );
}
