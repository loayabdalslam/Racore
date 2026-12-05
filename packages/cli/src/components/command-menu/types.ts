import type { DialogContextValue } from "../../providers/dialog";
import type { ToastContextValue } from "../../providers/toast";
import type { ModeType, ProviderIdType } from "../../lib/app-schema";

export type CommandContext = {
  exit: () => void;
  toast: ToastContextValue;
  dialog: DialogContextValue;
  navigate: (path: string) => void;
  mode: ModeType;
  setMode: (mode: ModeType) => void;
  provider: ProviderIdType;
  setProvider: (provider: ProviderIdType) => void;
  setModel: (model: string) => void;
  /** Active external ACP agent ("cli:opencode"), or null for the built-in model. */
  agentTarget: string | null;
  setAgentTarget: (targetId: string | null) => void;
  setAgentModel: (model: string | null) => void;
};

export type Command = {
  name: string;
  description: string;
  value: string;
  action?: (ctx: CommandContext) => void | Promise<void>;
};
