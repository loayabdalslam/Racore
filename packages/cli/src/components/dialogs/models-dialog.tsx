import { useCallback } from "react";
import { TextAttributes } from "@opentui/core";
import { useDialog } from "../../providers/dialog";
import { useTheme } from "../../providers/theme";
import { DialogSearchList } from "../dialog-search-list";

export type ModelOption = {
  /** Value handed back to the caller (encodes built-in vs ACP selection). */
  value: string;
  /** Human label, e.g. "OpenCode · opencode/gpt-5.1". */
  label: string;
  /** Optional section shown above the first item of the group. */
  section?: string;
};

type ModelsDialogContentProps = {
  options: ModelOption[];
  onSelectModel: (value: string) => void;
};

/**
 * Unified model picker: local provider models plus every model exposed by the
 * discovered ACP agents, so an agent model is one keystroke away in chat.
 */
export const ModelsDialogContent = ({ options, onSelectModel }: ModelsDialogContentProps) => {
  const dialog = useDialog();
  const { colors } = useTheme();

  const handleSelect = useCallback(
    (value: string) => {
      onSelectModel(value);
      dialog.close();
    },
    [dialog, onSelectModel],
  );

  return (
    <DialogSearchList
      items={options}
      onSelect={(item) => handleSelect(item.value)}
      filterFn={(item, query) => item.label.toLowerCase().includes(query.toLowerCase())}
      renderItem={(item, isSelected) => {
        const index = options.indexOf(item);
        const previous = index > 0 ? options[index - 1] : undefined;
        const showSection = Boolean(item.section) && item.section !== previous?.section;
        return (
          <box flexDirection="column" gap={0} width="100%">
            {showSection ? (
              <text
                fg={isSelected ? "black" : colors.dimSeparator}
                attributes={TextAttributes.DIM}
              >
                {item.section}
              </text>
            ) : null}
            <text selectable={false} fg={isSelected ? "black" : "white"} wrapMode="word">
              {item.label}
            </text>
          </box>
        );
      }}
      getKey={(item) => item.value}
      placeholder="Search built-in and ACP agent models"
      emptyText="No matching models"
    />
  );
};
