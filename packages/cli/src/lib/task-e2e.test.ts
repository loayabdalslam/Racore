import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * End-to-end task test: a real bug in a real (temporary) project is fixed by
 * the real headless agent loop, against a local OpenAI-compatible mock model.
 * It exercises tool execution, the completion loop, project-scoped storage and
 * traces end to end.
 */

const HEADLESS = fileURLToPath(new URL("../headless.ts", import.meta.url));
const dirs: string[] = [];

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

type MockServer = { url: string; requests: number; stop: () => void };

function startMockModel(): MockServer {
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (!request.url.endsWith("/chat/completions")) {
        return new Response("not found", { status: 404 });
      }
      const body = (await request.json()) as { messages?: Array<{ role: string }> };
      requests += 1;
      const hasToolResult = (body.messages ?? []).some((message) => message.role === "tool");
      const base = {
        id: `chatcmpl-${requests}`,
        object: "chat.completion.chunk",
        created: 1,
        model: "mock",
      };
      const chunks: string[] = [];
      const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

      if (!hasToolResult) {
        chunks.push(
          sse({
            ...base,
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-fix",
                      type: "function",
                      function: {
                        name: "editFile",
                        arguments: JSON.stringify({
                          path: "src/bug.js",
                          oldString: "return a - b;",
                          newString: "return a + b;",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          }),
        );
        chunks.push(
          sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
        );
      } else {
        chunks.push(
          sse({
            ...base,
            choices: [
              { index: 0, delta: { role: "assistant", content: "Fixed add(). " }, finish_reason: null },
            ],
          }),
        );
        chunks.push(
          sse({
            ...base,
            choices: [
              {
                index: 0,
                delta: { content: "## Final Report\nChanged src/bug.js to return a + b." },
                finish_reason: null,
              },
            ],
          }),
        );
        chunks.push(
          sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        );
        chunks.push(
          sse({
            ...base,
            choices: [],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          }),
        );
      }

      chunks.push("data: [DONE]\n\n");
      return new Response(chunks.join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    get requests() {
      return requests;
    },
    stop: () => server.stop(true),
  };
}

afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("real task end-to-end", () => {
  it(
    "fixes a bug in a project with the real headless agent and records project state",
    async () => {
      const project = tempDir("racore-e2e-project-");
      const home = tempDir("racore-e2e-home-");
      mkdirSync(join(project, "src"), { recursive: true });
      const bugFile = join(project, "src", "bug.js");
      writeFileSync(bugFile, "export function add(a, b) {\n  return a - b;\n}\n", "utf8");

      const outputFile = join(project, "result.json");
      const mock = startMockModel();

      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (typeof value !== "string") continue;
        if (key.startsWith("RACORE_")) continue;
        env[key] = value;
      }
      Object.assign(env, {
        RACORE_HOME: home,
        RACORE_PROVIDER: "ollama",
        RACORE_MODEL: "qwen2.5-coder:7b",
        RACORE_MODE: "build",
        RACORE_PROMPT:
          "Fix the bug in src/bug.js so add returns the sum of a and b, then verify it",
        RACORE_JSON: "1",
        RACORE_QUIET: "1",
        RACORE_OUTPUT: outputFile,
        OLLAMA_HOST: mock.url,
      });

      const child = Bun.spawn([process.execPath, HEADLESS], {
        cwd: project,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });

      const exitCode = await child.exited;
      const stderr = await new Response(child.stderr).text();
      mock.stop();

      expect(stderr).not.toContain("SyntaxError");
      expect(existsSync(outputFile)).toBe(true);

      const result = JSON.parse(readFileSync(outputFile, "utf8")) as {
        ok: boolean;
        stopReason: string;
        toolCalls: number;
        tracePath: string | null;
        text: string;
      };

      // The agent actually edited the file.
      const fixed = readFileSync(bugFile, "utf8");
      expect(fixed).toContain("return a + b;");
      expect(fixed).not.toContain("return a - b;");

      expect(mock.requests).toBeGreaterThanOrEqual(2);
      expect(exitCode).toBe(0);
      expect(result.ok).toBe(true);
      expect(result.toolCalls).toBeGreaterThanOrEqual(1);
      expect(result.text).toContain("Final Report");

      // Everything is stored inside the project, and traces are readable.
      expect(existsSync(join(project, ".racore", ".gitignore"))).toBe(true);
      expect(readdirSync(join(project, ".racore", "sessions")).length).toBeGreaterThan(0);
      expect(readdirSync(join(project, ".racore", "traces")).length).toBeGreaterThan(0);
      expect(result.tracePath?.startsWith(join(project, ".racore", "traces"))).toBe(true);
      expect(existsSync(join(project, ".racore", "checkpoints"))).toBe(true);
    },
    120_000,
  );
});
