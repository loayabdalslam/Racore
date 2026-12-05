/**
 * Provider retry policy shared by the chat service and the agent loop.
 *
 * A single rate-limit or a dropped stream used to end the whole turn, which is
 * one of the main reasons a task stopped halfway. Transient failures are now
 * retried with exponential backoff and every attempt is traced.
 */

export type RetryInfo = {
  attempt: number;
  error: unknown;
  delayMs: number;
  retryable: boolean;
};

export type RetryOptions = {
  /** Total attempts including the first one. Default 3. */
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  isRetryable?: (error: unknown) => boolean;
  onRetry?: (info: RetryInfo) => void;
  sleep?: (ms: number) => Promise<void>;
};

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

const RETRYABLE_PATTERNS: RegExp[] = [
  /\b429\b/,
  /\b50[0234]\b/,
  /rate.?limit/i,
  /too many requests/i,
  /overloaded/i,
  /timeout|timed.?out/i,
  /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN/,
  /socket hang up/i,
  /fetch failed/i,
  /network error/i,
  /stream (?:error|closed|terminated)/i,
  /no output generated/i,
  /check the stream for errors/i,
  /internal server error/i,
  /service unavailable/i,
  /bad gateway/i,
  /gateway timeout/i,
];

function readStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;

  const candidate = error as { statusCode?: unknown; status?: unknown; cause?: unknown };
  if (typeof candidate.statusCode === "number") return candidate.statusCode;
  if (typeof candidate.status === "number") return candidate.status;

  const response = (error as { response?: { status?: unknown } }).response;
  if (response && typeof response.status === "number") return response.status;

  return readStatus(candidate.cause);
}

function isAbort(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

export function isRetryableProviderError(error: unknown): boolean {
  if (isAbort(error)) return false;

  const status = readStatus(error);
  if (status != null) {
    if (RETRYABLE_STATUS.has(status)) return true;
    if (status >= 500) return true;
    if (status < 500) return false;
  }

  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return RETRYABLE_PATTERNS.some((pattern) => pattern.test(message));
}

export function defaultSleep(ms: number) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exponential backoff with jitter, capped. */
export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number) {
  const exponential = baseDelayMs * 2 ** Math.max(0, attempt - 1);
  const jitter = 0.85 + Math.random() * 0.3;
  return Math.min(maxDelayMs, Math.round(exponential * jitter));
}

export async function withRetries<T>(
  run: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 600;
  const maxDelayMs = options.maxDelayMs ?? 12_000;
  const isRetryable = options.isRetryable ?? isRetryableProviderError;
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run(attempt);
    } catch (error) {
      lastError = error;
      const retryable = attempt < attempts && isRetryable(error);
      const delayMs = retryable ? backoffDelay(attempt, baseDelayMs, maxDelayMs) : 0;
      options.onRetry?.({ attempt, error, delayMs, retryable });
      if (!retryable) throw error;
      await sleep(delayMs);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
