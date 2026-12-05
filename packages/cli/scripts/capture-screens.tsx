/**
 * Capture real TUI frames for the README screenshots.
 *
 * Runs the actual React screens through OpenTUI's test renderer, then writes
 * each frame as JSON (text + colors per span) so `render_frames.py` can turn
 * them into PNGs. Nothing here ships in the CLI bundle.
 *
 * Usage (from packages/cli): bun scripts/capture-screens.tsx
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { testRender } from "@opentui/react/test-utils";
import { ThemeProvider } from "../src/providers/theme";
import { ToastProvider } from "../src/providers/toast";
import { KeyboardLayerProvider } from "../src/providers/keyboard-layer";
import { DialogProvider } from "../src/providers/dialog";
import { PromptConfigProvider } from "../src/providers/prompt-config";
import { OnboardingScreen } from "../src/screens/onboarding";
import { AgentsScreen } from "../src/screens/agents";
import { ConfigScreen } from "../src/screens/config";
import { Home } from "../src/screens/home";

const OUT_DIR = join(import.meta.dir, "../../../docs/screenshots");
const WIDTH = 118;
const HEIGHT = 33;

// Screenshots must not depend on the machine's saved theme preference.
process.env["RACORE_THEME"] = "Nightfox";

function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <ToastProvider>
        <KeyboardLayerProvider>
          <DialogProvider>
            <PromptConfigProvider>{children}</PromptConfigProvider>
          </DialogProvider>
        </KeyboardLayerProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

type Span = { text: string; fg: string; bg: string; attr: number; width: number };
type Setup = Awaited<ReturnType<typeof testRender>>;

function hexOf(color: { toInts(): [number, number, number, number] }) {
  const [r, g, b, a] = color.toInts();
  const channel = (value: number) =>
    Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0");
  const alpha = a < 255 ? Math.round((a / 255) * 100).toString(16).padStart(2, "0") : "";
  return `#${channel(r)}${channel(g)}${channel(b)}${alpha}`;
}

async function settle(setup: Setup) {
  await Bun.sleep(120);
  await setup.renderOnce();
  await Bun.sleep(60);
  await setup.renderOnce();
}

async function capture(
  name: string,
  element: ReactNode,
  options: { height?: number; prepare?: (setup: Setup) => Promise<void> } = {},
) {
  const router = createMemoryRouter([{ path: "/", element: <Providers>{element}</Providers> }], {
    initialEntries: ["/"],
  });

  const setup = await testRender(<RouterProvider router={router} />, {
    width: WIDTH,
    height: options.height ?? HEIGHT,
  });

  await settle(setup);
  await options.prepare?.(setup);
  await settle(setup);

  const frame = setup.captureSpans();
  const lines: Span[][] = frame.lines.map((line) =>
    line.spans.map((span) => ({
      text: span.text,
      fg: hexOf(span.fg),
      bg: hexOf(span.bg),
      attr: span.attributes,
      width: span.width,
    })),
  );

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    join(OUT_DIR, `${name}.json`),
    JSON.stringify({ name, cols: frame.cols, rows: frame.rows, lines }),
    "utf8",
  );
  console.log(`captured ${name}: ${frame.cols}x${frame.rows}`);
}

await capture("onboarding-theme", <OnboardingScreen />);
await capture("onboarding-agents", <OnboardingScreen />, {
  prepare: async (setup) => {
    setup.mockInput.pressArrow("right");
    await Bun.sleep(80);
    await setup.renderOnce();
  },
});
await capture("home", <Home />);
await capture("agents", <AgentsScreen />, { height: 36 });
await capture("config", <ConfigScreen />);

process.exit(0);
