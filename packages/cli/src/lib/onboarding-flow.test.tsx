import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryRouter, RouterProvider } from "react-router";
import { testRender } from "@opentui/react/test-utils";
import { ThemeProvider } from "../providers/theme";
import { ToastProvider } from "../providers/toast";
import { KeyboardLayerProvider } from "../providers/keyboard-layer";
import { DialogProvider } from "../providers/dialog";
import { PromptConfigProvider } from "../providers/prompt-config";
import {
  ONBOARDING_STEPS,
  onboardingAction,
  onboardingRowCount,
  OnboardingScreen,
} from "../screens/onboarding";
import { getGlobalPaths } from "./app-paths";

const tempDirs: string[] = [];
const originalHome = process.env["RACORE_HOME"];
const originalRoot = process.env["RACORE_PROJECT_ROOT"];

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function Providers({ children }: { children: React.ReactNode }) {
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

beforeAll(() => {
  process.env["RACORE_HOME"] = tempDir("racore-onboarding-home-");
  process.env["RACORE_PROJECT_ROOT"] = tempDir("racore-onboarding-project-");
  // Skip the machine scan inside the onboarding effect.
  const agentsFile = getGlobalPaths().agents;
  writeFileSync(
    agentsFile,
    JSON.stringify({
      version: 1,
      lastScanAt: new Date().toISOString(),
      targets: {},
      catalog: {
        generatedAt: new Date().toISOString(),
        platform: process.platform,
        clis: [],
        ides: [],
        warnings: [],
      },
    }),
    "utf8",
  );
});

afterAll(() => {
  if (originalHome === undefined) delete process.env["RACORE_HOME"];
  else process.env["RACORE_HOME"] = originalHome;
  if (originalRoot === undefined) delete process.env["RACORE_PROJECT_ROOT"];
  else process.env["RACORE_PROJECT_ROOT"] = originalRoot;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("onboarding flow", () => {
  it("has four steps", () => {
    expect(ONBOARDING_STEPS.map((step) => step.id)).toEqual([
      "theme",
      "agents",
      "login",
      "finish",
    ]);
  });

  it("finishes after four Enter presses with default choices", () => {
    let stepIndex = 0;
    const actions: string[] = [];

    for (let press = 0; press < 4; press += 1) {
      const step = ONBOARDING_STEPS[stepIndex]!;
      const action = onboardingAction(step.id, 0);
      actions.push(action);
      if (action === "finish") break;
      stepIndex = Math.min(ONBOARDING_STEPS.length - 1, stepIndex + 1);
    }

    expect(actions).toEqual([
      "apply-theme-and-continue",
      "continue",
      "continue",
      "finish",
    ]);
    expect(ONBOARDING_STEPS[stepIndex]?.id).toBe("finish");
  });

  it("selects a default row on every step", () => {
    for (const step of ONBOARDING_STEPS) {
      expect(onboardingRowCount(step.id)).toBeGreaterThan(0);
    }
  });

  it("opens the agents browser and login only from the secondary row", () => {
    expect(onboardingAction("agents", 0)).toBe("continue");
    expect(onboardingAction("agents", 1)).toBe("browse-agents");
    expect(onboardingAction("login", 0)).toBe("continue");
    expect(onboardingAction("login", 1)).toBe("login");
  });

  it("finishes in the real UI after four Enter presses", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/onboarding",
          element: (
            <Providers>
              <OnboardingScreen />
            </Providers>
          ),
        },
        {
          path: "/",
          element: (
            <Providers>
              <text>HOME_SCREEN</text>
            </Providers>
          ),
        },
      ],
      { initialEntries: ["/onboarding"] },
    );

    const setup = await testRender(<RouterProvider router={router} />, {
      width: 110,
      height: 40,
    });

    const settle = async () => {
      await Bun.sleep(60);
      await setup.renderOnce();
    };

    await settle();
    expect(setup.captureCharFrame()).toContain("WELCOME TO R'A CORE");

    for (let press = 0; press < 4; press += 1) {
      setup.mockInput.pressEnter();
      await settle();
    }

    const frame = setup.captureCharFrame();
    expect(frame).toContain("HOME_SCREEN");
    expect(router.state.location.pathname).toBe("/");
    expect(existsSync(getGlobalPaths().config)).toBe(true);
  }, 30_000);
});
