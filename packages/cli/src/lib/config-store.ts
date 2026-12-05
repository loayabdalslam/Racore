import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ensureGlobalDirectories, getGlobalPaths } from "./app-paths";
import { Mode, ProviderId, type AppConfig } from "./app-schema";
import { getDefaultModel, getProviderModels } from "./models";

export function hasSavedConfig() {
  return existsSync(getGlobalPaths().config);
}

export function getDefaultConfig(): AppConfig {
  const modelByProvider = {} as AppConfig["modelByProvider"];
  for (const provider of Object.values(ProviderId)) {
    modelByProvider[provider] = getDefaultModel(provider).id;
  }

  return {
    activeProvider: ProviderId.OPENROUTER,
    modelByProvider,
    mode: Mode.BUILD,
    agentTarget: null,
    agentModel: null,
  };
}

export function loadConfig(): AppConfig {
  try {
    if (!existsSync(getGlobalPaths().config)) {
      const defaults = getDefaultConfig();
      saveConfig(defaults);
      return defaults;
    }

    const parsed = JSON.parse(readFileSync(getGlobalPaths().config, "utf8")) as Partial<AppConfig>;
    const defaults = getDefaultConfig();

    const modelByProvider = {} as AppConfig["modelByProvider"];
    for (const provider of Object.values(ProviderId)) {
      modelByProvider[provider] =
        parsed.modelByProvider?.[provider] ?? defaults.modelByProvider[provider];
    }

    for (const provider of Object.values(ProviderId)) {
      const availableModels = getProviderModels(provider);
      if (!availableModels.some((model) => model.id === modelByProvider[provider])) {
        modelByProvider[provider] = getDefaultModel(provider).id;
      }
    }

    const isValidProvider =
      parsed.activeProvider != null
      && Object.values(ProviderId).includes(parsed.activeProvider);

    const config = {
      activeProvider: isValidProvider ? parsed.activeProvider! : defaults.activeProvider,
      modelByProvider,
      mode: parsed.mode ?? defaults.mode,
      agentTarget: typeof parsed.agentTarget === "string" ? parsed.agentTarget : null,
      agentModel: typeof parsed.agentModel === "string" ? parsed.agentModel : null,
      tuning: parsed.tuning && typeof parsed.tuning === "object" ? parsed.tuning : undefined,
    };

    saveConfig(config);
    return config;
  } catch {
    const defaults = getDefaultConfig();
    saveConfig(defaults);
    return defaults;
  }
}

export function saveConfig(config: AppConfig) {
  ensureGlobalDirectories();
  writeFileSync(getGlobalPaths().config, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
}
