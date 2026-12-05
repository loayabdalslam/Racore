import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { AppShell } from "../components/app-shell";
import { loadConfig, saveConfig } from "../lib/config-store";
import { getAgentCatalog, scanAgentCatalog } from "../lib/agents/registry";
import { DEFAULT_OPENROUTER_MODEL_ID } from "../lib/models";
import { connectProvider, isProviderConnected } from "../lib/provider-auth";
import { getProviderDefinition } from "../lib/providers";
import { useKeyboardLayer } from "../providers/keyboard-layer";
import { usePromptConfig } from "../providers/prompt-config";
import { useTheme } from "../providers/theme";
import { useToast } from "../providers/toast";
import { THEMES, type Theme } from "../theme";

export type OnboardingStep = "theme" | "agents" | "login" | "finish";

export const ONBOARDING_STEPS: Array<{ id: OnboardingStep; label: string }> = [
  { id: "theme", label: "Theme" },
  { id: "agents", label: "Agents" },
  { id: "login", label: "Login" },
  { id: "finish", label: "Finish" },
];

/** Number of selectable rows per step (drives keyboard bounds and scrolling). */
export function onboardingRowCount(step: OnboardingStep, themeCount = THEMES.length) {
  if (step === "theme") return themeCount;
  if (step === "agents" || step === "login") return 2;
  return 1;
}

/**
 * What Enter does on a step. Themes apply and advance, so pressing Enter four
 * times finishes onboarding with sensible defaults.
 */
export type OnboardingAction =
  | "apply-theme-and-continue"
  | "continue"
  | "browse-agents"
  | "login"
  | "finish";

export function onboardingAction(step: OnboardingStep, index: number): OnboardingAction {
  if (step === "theme") return "apply-theme-and-continue";
  if (step === "agents") return index === 1 ? "browse-agents" : "continue";
  if (step === "login") return index === 1 ? "login" : "continue";
  return "finish";
}

function OptionRow({
  title,
  description,
  selected,
  active,
  onSelect,
  id,
}: {
  title: string;
  description: string;
  selected: boolean;
  active: boolean;
  onSelect: () => void;
  id: string;
}) {
  const { colors } = useTheme();

  return (
    <box
      id={id}
      width="100%"
      flexDirection="column"
      backgroundColor={
        selected
          ? colors.selection
          : active
            ? colors.dialogSurface
            : colors.background
      }
      paddingX={2}
      paddingY={1}
      gap={1}
      onMouseDown={onSelect}
    >
      <text
        fg={selected ? "black" : active ? colors.primary : "white"}
        attributes={selected || active ? TextAttributes.BOLD : undefined}
        wrapMode="word"
      >
        {active ? "[x] " : "[ ] "}
        {title}
      </text>
      <text fg={selected ? "black" : colors.dimSeparator} wrapMode="word">
        {description}
      </text>
    </box>
  );
}

const idMap: Record<number, string> = {
  0: "theme-row",
  1: "agents-row",
  2: "login-row",
  3: "finish-row",
};

export function OnboardingScreen() {
  const navigate = useNavigate();
  const toast = useToast();
  const dimensions = useTerminalDimensions();
  const { isTopLayer } = useKeyboardLayer();
  const { colors, currentTheme, setTheme, fontSize } = useTheme();
  const { provider, setProvider, mode, model } = usePromptConfig();
  const [loginConnected, setLoginConnected] = useState(() =>
    isProviderConnected(provider),
  );
  const [stepIndex, setStepIndex] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [, setScanVersion] = useState(0);

  // First run: discover local agents in the background so the step is useful
  // without making the user open the browser first.
  useEffect(() => {
    if (getAgentCatalog()) return;
    const timer = setTimeout(() => {
      scanAgentCatalog();
      setScanVersion((version) => version + 1);
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  const step = ONBOARDING_STEPS[stepIndex]!;
  const contentHeight = Math.max(12, Math.min(20, dimensions.height - 13));
  const itemsLength = onboardingRowCount(step.id);
  const agentCatalog = getAgentCatalog();
  const detectedCliCount = agentCatalog?.clis.filter((cli) => cli.status === "available").length ?? 0;
  const detectedAcpCount =
    agentCatalog?.clis.filter(
      (cli) => cli.status === "available" && cli.acp.supported && cli.acp.command,
    ).length ?? 0;
  const detectedIdeCount = agentCatalog?.ides.filter((ide) => ide.installed).length ?? 0;

  const goNext = () => {
    setStepIndex((current) => Math.min(ONBOARDING_STEPS.length - 1, current + 1));
    setSelectedIndex(0);
  };

  const finishOnboarding = () => {
    const current = loadConfig();
    saveConfig({
      activeProvider: provider,
      mode,
      modelByProvider: {
        ...current.modelByProvider,
        [provider]: model || DEFAULT_OPENROUTER_MODEL_ID,
      },
      agentTarget: current.agentTarget ?? null,
      agentModel: current.agentModel ?? null,
    });
    toast.show({ variant: "success", message: "Onboarding complete." });
    navigate("/");
  };

  const login = async () => {
    const definition = getProviderDefinition(provider);
    try {
      await connectProvider(provider);
      setProvider(provider);
      setLoginConnected(true);
      toast.show({
        variant: "success",
        message: `${definition.label} connected.`,
      });
      goNext();
    } catch (error) {
      toast.show({
        variant: "error",
        message:
          error instanceof Error
            ? error.message
            : `${definition.label} login failed.`,
      });
    }
  };

  const chooseCurrent = async () => {
    const action = onboardingAction(step.id, selectedIndex);

    if (action === "finish") {
      finishOnboarding();
      return;
    }

    if (action === "apply-theme-and-continue") {
      const theme = THEMES[selectedIndex];
      if (theme) setTheme(theme as Theme);
      goNext();
      return;
    }

    if (action === "browse-agents") {
      navigate("/agents");
      return;
    }

    if (action === "login") {
      await login();
      return;
    }

    goNext();
  };

  useKeyboard((key) => {
    if (!isTopLayer("base")) return;

    if (key.name === "up") {
      key.preventDefault();
      setSelectedIndex((current) => Math.max(0, current - 1));
      return;
    }

    if (key.name === "down") {
      key.preventDefault();
      setSelectedIndex((current) => Math.min(itemsLength - 1, current + 1));
      return;
    }

    if (key.name === "left" && stepIndex > 0) {
      key.preventDefault();
      setStepIndex((current) => current - 1);
      setSelectedIndex(0);
      return;
    }

    if (key.name === "right" && stepIndex < ONBOARDING_STEPS.length - 1) {
      key.preventDefault();
      setStepIndex((current) => current + 1);
      setSelectedIndex(0);
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      void chooseCurrent();
      return;
    }

    if (key.name === "escape") {
      key.preventDefault();
      navigate("/config");
    }
  });

  const scrollToElementId = `${idMap[stepIndex]}-${Math.min(
    selectedIndex,
    Math.max(0, itemsLength - 1),
  )}`;

  return (
    <AppShell
      maxWidth={fontSize === "Small" ? 86 : fontSize === "Large" ? 70 : 78}
      contentHeight={contentHeight}
      scrollToElementId={scrollToElementId}
      footer={
        <box flexDirection="row" gap={2}>
          <text fg={colors.info} onMouseDown={() => navigate("/config")}>
            [Config]
          </text>
          <text fg={colors.info} onMouseDown={() => navigate("/")}>
            [Skip]
          </text>
        </box>
      }
    >
      <box width="100%" justifyContent="center" id="onboarding-row-top">
        <text attributes={TextAttributes.BOLD}>WELCOME TO R'A CORE</text>
      </box>
      <box width="100%" justifyContent="center">
        <text fg={colors.dimSeparator} wrapMode="word" textAlign="center">
          Press Enter to move forward — four Enters finish setup. Pick a theme,
          review detected agents, connect OpenRouter if you want. Default model:{" "}
          {DEFAULT_OPENROUTER_MODEL_ID}.
        </text>
      </box>
      <box width="100%" flexDirection="row" justifyContent="center" gap={2}>
        {ONBOARDING_STEPS.map((item, index) => (
          <text
            key={item.id}
            fg={index === stepIndex ? "black" : colors.info}
            bg={index === stepIndex ? colors.selection : undefined}
            attributes={index === stepIndex ? TextAttributes.BOLD : undefined}
          >
            [{index + 1}. {item.label}]
          </text>
        ))}
      </box>
      <box width="100%" justifyContent="center">
        <text fg={colors.primary} attributes={TextAttributes.BOLD}>
          {step.label} · Enter to {step.id === "finish" ? "finish" : "continue"}
        </text>
      </box>

      {step.id === "theme" &&
        THEMES.map((theme, index) => (
          <OptionRow
            id={`${idMap[stepIndex]}-${index}`}
            key={theme.name}
            title={theme.name}
            description="Applies instantly and moves to the next step."
            selected={selectedIndex === index}
            active={theme.name === currentTheme.name}
            onSelect={() => {
              setSelectedIndex(index);
              setTheme(theme as Theme);
              goNext();
            }}
          />
        ))}

      {step.id === "agents" && (
        <>
          <OptionRow
            id={`${idMap[stepIndex]}-0`}
            title="Continue with the built-in model"
            description={
              agentCatalog
                ? `${detectedCliCount} CLIs detected · ${detectedAcpCount} ACP-ready · ${detectedIdeCount} IDEs. You can switch to an agent later in /agents.`
                : "Scanning this machine for agent CLIs and AI IDEs..."
            }
            selected={selectedIndex === 0}
            active={true}
            onSelect={() => {
              setSelectedIndex(0);
              goNext();
            }}
          />
          <OptionRow
            id={`${idMap[stepIndex]}-1`}
            title="Browse detected agents (ACP)"
            description="Pick a local agent CLI to run chat turns through it, including its models and thinking."
            selected={selectedIndex === 1}
            active={false}
            onSelect={() => {
              setSelectedIndex(1);
              navigate("/agents");
            }}
          />
        </>
      )}

      {step.id === "login" && (
        <>
          <OptionRow
            id={`${idMap[stepIndex]}-0`}
            title={loginConnected ? "Connected — continue" : "Skip login for now"}
            description={
              loginConnected
                ? "OpenRouter is connected. Enter continues to the last step."
                : "You can connect OpenRouter anytime from /config. Enter continues."
            }
            selected={selectedIndex === 0}
            active={loginConnected}
            onSelect={() => {
              setSelectedIndex(0);
              goNext();
            }}
          />
          <OptionRow
            id={`${idMap[stepIndex]}-1`}
            title={`Login with ${getProviderDefinition(provider).shortLabel}`}
            description="Opens the browser, exchanges the key, then continues automatically."
            selected={selectedIndex === 1}
            active={false}
            onSelect={() => {
              setSelectedIndex(1);
              void login();
            }}
          />
        </>
      )}

      {step.id === "finish" && (
        <OptionRow
          id={`${idMap[stepIndex]}-0`}
          title="Finish onboarding"
          description={`Saves your setup and opens the chat with ${DEFAULT_OPENROUTER_MODEL_ID}.`}
          selected={true}
          active={true}
          onSelect={finishOnboarding}
        />
      )}

      <box width="100%" justifyContent="center" id="onboarding-row-bottom">
        <text attributes={TextAttributes.DIM} wrapMode="word" textAlign="center">
          Enter continues · ↑/↓ choose · ←/→ change step · four Enters finish
        </text>
      </box>
    </AppShell>
  );
}
