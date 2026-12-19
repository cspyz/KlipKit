import type { FC, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import ScrollArea from "@/components/ScrollArea";
import { getShortcutKeyDisplays, type ShortcutPattern } from "@/utils/shortcut";

interface Shortcut {
  labelKey: string;
  keys: ShortcutPattern;
}

interface ShortcutGroup {
  items: Shortcut[];
  titleKey: string;
}

const Kbd: FC<{ children: ReactNode }> = (props) => {
  const { children } = props;

  return (
    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-1 border border-ant-border-secondary bg-ant-fill-quaternary px-1 font-mono text-[11px] text-ant-secondary">
      {children}
    </span>
  );
};

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    items: [
      { keys: "Enter", labelKey: "shortcuts.pasteSelected" },
      { keys: "CmdOrCtrl+Enter", labelKey: "shortcuts.pasteSelectedPlain" },
      { keys: ["CmdOrCtrl", "1-0"], labelKey: "shortcuts.pasteNth" },
      { keys: "Space", labelKey: "shortcuts.previewSelected" },
      { keys: "CmdOrCtrl+C", labelKey: "shortcuts.copySelected" },
      { keys: "CmdOrCtrl+O", labelKey: "shortcuts.openSelected" },
      { keys: "CmdOrCtrl+M", labelKey: "shortcuts.noteSelected" },
      { keys: "CmdOrCtrl+D", labelKey: "shortcuts.favoriteSelected" },
      { keys: "CmdOrCtrl+T", labelKey: "shortcuts.pinSelected" },
      {
        keys: ["CmdOrCtrl", "Backspace"],
        labelKey: "shortcuts.deleteSelected",
      },
    ],
    titleKey: "shortcuts.groupPaste",
  },
  {
    items: [
      { keys: ["ArrowUp", "/", "ArrowDown"], labelKey: "shortcuts.navigate" },
      { keys: "CmdOrCtrl+F", labelKey: "shortcuts.focusSearch" },
      { keys: "CmdOrCtrl+Q", labelKey: "shortcuts.toggleRange" },
      {
        keys: ["ArrowLeft", "/", "ArrowRight"],
        labelKey: "shortcuts.switchCategory",
      },
      {
        keys: ["Tab", "/", "Shift", "Tab"],
        labelKey: "shortcuts.switchCustomGroup",
      },
      {
        keys: ["CmdOrCtrl", "Click"],
        labelKey: "shortcuts.multiSelectToggle",
      },
      {
        keys: ["Shift", "Click"],
        labelKey: "shortcuts.multiSelectRange",
      },
      { keys: "CmdOrCtrl+N", labelKey: "shortcuts.createGroup" },
      { keys: "CmdOrCtrl+P", labelKey: "shortcuts.pinWindow" },
      { keys: "CmdOrCtrl+,", labelKey: "shortcuts.openPreference" },
      { keys: "CmdOrCtrl+K", labelKey: "shortcuts.showShortcuts" },
      { keys: "Escape", labelKey: "shortcuts.closePreviewFilterWindow" },
    ],
    titleKey: "shortcuts.groupNav",
  },
  {
    items: [
      { keys: ["R", "/", "Shift", "R"], labelKey: "shortcuts.imageRotate" },
      { keys: ["H", "/", "V"], labelKey: "shortcuts.imageFlip" },
      { keys: ["C", "/", "M"], labelKey: "shortcuts.imageCropAnnotate" },
      { keys: "T", labelKey: "shortcuts.imagePinMode" },
    ],
    titleKey: "shortcuts.groupImage",
  },
];

/**
 * 紧凑分组双列快捷键速查面板，适配 410×600 主面板尺寸不溢出。
 */
const ShortcutList: FC = () => {
  const { t } = useTranslation("clipboard");

  return (
    <ScrollArea
      className="-mx-2 max-h-88 w-80 px-2"
      contentClassName="flex flex-col gap-3 pb-1"
    >
      {SHORTCUT_GROUPS.map((group) => {
        return (
          <div className="flex flex-col gap-1.5" key={group.titleKey}>
            <div className="px-0.5 font-semibold text-[11px] text-ant-tertiary uppercase tracking-wider">
              {t(group.titleKey)}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {group.items.map((item) => {
                return (
                  <div
                    className="flex flex-col justify-between gap-1 rounded-1.5 border border-ant-border-secondary/70 bg-ant-fill-quaternary/60 px-2 py-1.5"
                    key={item.labelKey}
                  >
                    <span className="truncate text-ant-text text-xs">
                      {t(item.labelKey)}
                    </span>
                    <div className="flex flex-wrap items-center gap-0.5">
                      {getShortcutKeyDisplays(item.keys).map((key, index) => {
                        return (
                          // biome-ignore lint/suspicious/noArrayIndexKey: 静态序列且不会重排
                          <Kbd key={index}>
                            {key === "CLICK" ? t("shortcuts.clickKey") : key}
                          </Kbd>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </ScrollArea>
  );
};

export default ShortcutList;
