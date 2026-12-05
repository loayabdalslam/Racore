import { describe, expect, it } from "bun:test";
import { backoffDelay, isRetryableProviderError, withRetries } from "./retry";

const noSleep = async () => {};

describe("retry policy", () => {
  it("classifies transient provider failures as retryable", () => {
    expect(isRetryableProviderError(Object.assign(new Error("rate limited"), { statusCode: 429 }))).toBe(true);
    expect(isRetryableProviderError(new Error("fetch failed"))).toBe(true);
    expect(isRetryableProviderError(new Error("No output generated. Check the stream for errors."))).toBe(true);
    expect(isRetryableProviderError(new Error("socket hang up"))).toBe(true);
    expect(isRetryableProviderError(new Error("invalid_prompt: bad tool schema"))).toBe(false);
    expect(isRetryableProviderError(Object.assign(new Error("bad request"), { statusCode: 400 }))).toBe(false);
    expect(isRetryableProviderError(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(false);
  });

  it("retries until the attempt succeeds", async () => {
    let calls = 0;
    const result = await withRetries(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("429 rate limit");
        return "ok";
      },
      { attempts: 3, sleep: noSleep },
    );

    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("does not retry non-retryable errors", async () => {
    let calls = 0;
    await expect(
      withRetries(
        async () => {
          calls += 1;
          throw new Error("invalid_prompt");
        },
        { attempts: 3, sleep: noSleep },
      ),
    ).rejects.toThrow("invalid_prompt");
    expect(calls).toBe(1);
  });

  it("reports retry attempts and surfaces the last error", async () => {
    const retries: number[] = [];
    await expect(
      withRetries(
        async () => {
          throw new Error("503 service unavailable");
        },
        {
          attempts: 2,
          sleep: noSleep,
          onRetry: (info) => retries.push(info.attempt),
        },
      ),
    ).rejects.toThrow("503 service unavailable");
    expect(retries).toEqual([1, 2]);
  });

  it("caps exponential backoff", () => {
    const delay = backoffDelay(10, 600, 12_000);
    expect(delay).toBeLessThanOrEqual(12_000);
    expect(delay).toBeGreaterThan(0);
  });
});
