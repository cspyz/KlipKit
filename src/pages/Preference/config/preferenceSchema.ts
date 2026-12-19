import { CAPTURE_KIND_OPTIONS } from "@/constants/captureKinds";
import { ITEM_ACTION_OPTIONS } from "@/constants/itemActions";
import { LANGUAGE_OPTIONS } from "@/constants/languages";
import {
  WINDOW_OPEN_CATEGORY_OPTIONS,
  WINDOW_OPEN_RANGE_OPTIONS,
} from "@/constants/windowOpenSelection";
import type { Settings } from "@/types/settings";
import { isMac, isWin } from "@/utils/is";
import type {
  PreferenceSection,
  PreferenceSetting,
  PreferenceTab,
  PreferenceTabId,
} from "../types/preferences";

const CLICK_ACTION_OPTIONS = [
  { value: "disabled" },
  { value: "singleClickPaste" },
  { value: "doubleClickPaste" },
  { value: "singleClickCopy" },
  { value: "doubleClickCopy" },
];
const MIDDLE_CLICK_ACTION_OPTIONS = [
  { value: "disabled" },
  { value: "singleClickPaste" },
  { value: "singleClickPastePlain" },
  { value: "singleClickCopy" },
  { value: "singleClickCopyPlain" },
];
const CLIPBOARD_SORT_OPTIONS = [
  { value: "createdAtDesc" },
  { value: "updatedAtDesc" },
  { value: "useCountDesc" },
];
const RAW_PREFERENCE_GROUPS: ReadonlyArray<{
  icon: string;
  id: string;
  sections: PreferenceSection[];
}> = [
  {
    icon: "i-lucide:clipboard-plus",
    id: "record",
    sections: [
      {
        id: "capture",
        settings: [
          {
            control: { type: "switch" },
            id: "capture.text",
            keywords: ["text", "plain", "record"],
            path: ["clipboard", "capture", "text"],
            value: (settings) => {
              return settings.clipboard.capture.text;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.html",
            keywords: ["html", "rich text", "format"],
            path: ["clipboard", "capture", "html"],
            value: (settings) => {
              return settings.clipboard.capture.html;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.rtf",
            keywords: ["rtf", "rich text", "format"],
            path: ["clipboard", "capture", "rtf"],
            value: (settings) => {
              return settings.clipboard.capture.rtf;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.image",
            keywords: ["image", "picture", "thumbnail"],
            path: ["clipboard", "capture", "image"],
            value: (settings) => {
              return settings.clipboard.capture.image;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.files",
            keywords: ["file", "folder", "path"],
            path: ["clipboard", "capture", "files"],
            value: (settings) => {
              return settings.clipboard.capture.files;
            },
          },
          {
            control: { min: 0, suffixKey: "mb", type: "number" },
            id: "capture.maxTextMb",
            keywords: ["text", "size", "limit", "mb"],
            path: ["clipboard", "capture", "maxTextMb"],
            value: (settings) => {
              return settings.clipboard.capture.maxTextMb;
            },
          },
          {
            control: { min: 0, suffixKey: "mb", type: "number" },
            id: "capture.maxImageMb",
            keywords: ["image", "picture", "size", "limit", "mb"],
            path: ["clipboard", "capture", "maxImageMb"],
            value: (settings) => {
              return settings.clipboard.capture.maxImageMb;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.ocrAutoIndex",
            keywords: ["ocr", "text", "search", "index", "image"],
            path: ["clipboard", "capture", "ocrAutoIndex"],
            value: (settings) => {
              return settings.clipboard.capture.ocrAutoIndex;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.recordInternalCopy",
            keywords: [
              "internal",
              "copy",
              "duplicate",
              "self",
              "writeback",
              "loop",
            ],
            path: ["clipboard", "capture", "recordInternalCopy"],
            value: (settings) => {
              return settings.clipboard.capture.recordInternalCopy;
            },
          },
          {
            control: { type: "switch" },
            id: "capture.compressLargeImages",
            keywords: ["compress", "image", "png", "optimize", "size"],
            path: ["clipboard", "capture", "compressLargeImages"],
            value: (settings) => {
              return settings.clipboard.capture.compressLargeImages;
            },
          },
          {
            control: { max: 50, min: 1, suffixKey: "mb", type: "number" },
            disabledWhen: (settings) => {
              return !settings.clipboard.capture.compressLargeImages;
            },
            id: "capture.compressImageThresholdMb",
            keywords: ["compress", "image", "threshold", "mb"],
            parentId: "capture.compressLargeImages",
            path: ["clipboard", "capture", "compressImageThresholdMb"],
            value: (settings) => {
              return settings.clipboard.capture.compressImageThresholdMb;
            },
          },
          {
            control: { max: 4096, min: 640, suffixKey: "px", type: "number" },
            disabledWhen: (settings) => {
              return !settings.clipboard.capture.compressLargeImages;
            },
            id: "capture.compressImageMaxDimension",
            keywords: ["compress", "image", "resolution", "max", "px"],
            parentId: "capture.compressLargeImages",
            path: ["clipboard", "capture", "compressImageMaxDimension"],
            value: (settings) => {
              return settings.clipboard.capture.compressImageMaxDimension;
            },
          },
          {
            control: {
              options: CAPTURE_KIND_OPTIONS,
              type: "sortableTree",
            },
            id: "capture.order",
            keywords: ["priority", "order", "format", "rich text"],
            path: ["clipboard", "capture", "order"],
            value: (settings) => {
              return settings.clipboard.capture.order;
            },
          },
        ],
      },
      {
        id: "source",
        settings: [
          {
            control: { type: "appExclusion" },
            id: "source.excludedApps",
            keywords: ["exclude", "ignore", "app", "source"],
            path: ["clipboard", "filters", "excludedAppIds"],
            value: (settings) => {
              return settings.clipboard.filters.excludedAppIds;
            },
          },
        ],
      },
      {
        id: "sensitive",
        settings: [
          {
            control: { type: "switch" },
            id: "sensitive.collectSecrets",
            keywords: ["token", "key", "secret", "code"],
            path: ["clipboard", "sensitive", "collectSecrets"],
            value: (settings) => {
              return settings.clipboard.sensitive.collectSecrets;
            },
          },
          {
            control: { type: "switch" },
            id: "sensitive.redactSecrets",
            keywords: ["token", "key", "secret", "redact", "mask"],
            path: ["clipboard", "sensitive", "redactSecrets"],
            value: (settings) => {
              return settings.clipboard.sensitive.redactSecrets;
            },
          },
          {
            control: { type: "textarea" },
            id: "sensitive.customPatterns",
            keywords: ["sensitive", "regex", "pattern", "custom", "redact"],
            path: ["clipboard", "sensitive", "customPatterns"],
            value: (settings) => {
              return settings.clipboard.sensitive.customPatterns;
            },
          },
        ],
      },
    ],
  },
  {
    icon: "i-lucide:history",
    id: "organize",
    sections: [
      {
        id: "history",
        settings: [
          {
            control: { type: "retention" },
            id: "history.retention",
            keywords: ["retention", "cleanup", "history"],
            path: ["clipboard", "history", "retention"],
            value: (settings) => {
              return settings.clipboard.history.retention;
            },
          },
          {
            control: { min: 0, suffixKey: "items", type: "number" },
            id: "history.maxCount",
            keywords: ["max", "count", "limit"],
            path: ["clipboard", "history", "maxCount"],
            value: (settings) => {
              return settings.clipboard.history.maxCount;
            },
          },
          {
            control: { min: 0, suffixKey: "hours", type: "number" },
            id: "history.cleanupIntervalHours",
            keywords: ["cleanup", "interval", "schedule"],
            path: ["clipboard", "history", "cleanupIntervalHours"],
            value: (settings) => {
              return settings.clipboard.history.cleanupIntervalHours;
            },
          },
        ],
      },
      {
        id: "organizing",
        settings: [
          {
            control: { type: "switch" },
            id: "organizing.autoFavorite",
            keywords: ["note", "favorite", "auto"],
            path: ["clipboard", "content", "autoFavorite"],
            value: (settings) => {
              return settings.clipboard.content.autoFavorite;
            },
          },
        ],
      },
      {
        id: "groups",
        settings: [
          {
            control: { type: "action" },
            id: "organizing.customGroups",
            keywords: ["group", "folder", "organize"],
          },
          {
            control: { type: "action" },
            id: "organizing.autoGroupRules",
            keywords: ["group", "rule", "auto", "filter", "regex"],
          },
        ],
      },
      {
        id: "search",
        settings: [
          {
            control: { type: "switch" },
            id: "search.defaultFocus",
            keywords: ["search", "focus", "open"],
            path: ["clipboard", "search", "defaultFocus"],
            value: (settings) => {
              return settings.clipboard.search.defaultFocus;
            },
          },
          {
            control: { type: "switch" },
            id: "search.clearOnHide",
            keywords: ["search", "clear", "hide"],
            path: ["clipboard", "search", "clearOnHide"],
            value: (settings) => {
              return settings.clipboard.search.clearOnHide;
            },
          },
          {
            control: { options: CLIPBOARD_SORT_OPTIONS, type: "select" },
            id: "search.sort",
            keywords: ["sort", "frequency", "usage", "created", "updated"],
            path: ["clipboard", "content", "sort"],
            value: (settings) => {
              return settings.clipboard.content.sort;
            },
          },
        ],
      },
    ],
  },
  {
    icon: "i-lucide:mouse-pointer-click",
    id: "reuse",
    sections: [
      {
        id: "paste",
        settings: [
          {
            control: {
              options: CLICK_ACTION_OPTIONS,
              type: "segmented",
            },
            id: "paste.autoPaste",
            keywords: ["paste", "click", "auto"],
            path: ["clipboard", "content", "autoPaste"],
            value: (settings) => {
              return settings.clipboard.content.autoPaste;
            },
          },
          {
            control: {
              options: MIDDLE_CLICK_ACTION_OPTIONS,
              type: "segmented",
            },
            id: "paste.middleClick",
            keywords: ["paste", "middle click", "mouse"],
            path: ["clipboard", "content", "middleClick"],
            value: (settings) => {
              return settings.clipboard.content.middleClick;
            },
          },
          {
            control: { type: "switch" },
            id: "paste.plainDefault",
            keywords: ["plain", "paste", "format"],
            path: ["clipboard", "content", "pastePlain"],
            value: (settings) => {
              return settings.clipboard.content.pastePlain;
            },
          },
          {
            control: { type: "switch" },
            id: "paste.fileMode",
            keywords: ["file", "path", "paste"],
            path: ["clipboard", "content", "pasteFilesAsPath"],
            value: (settings) => {
              return settings.clipboard.content.pasteFilesAsPath;
            },
          },
        ],
      },
      {
        id: "copy",
        settings: [
          {
            control: { type: "switch" },
            id: "copy.plainDefault",
            keywords: ["copy", "plain", "format"],
            path: ["clipboard", "content", "copyPlain"],
            value: (settings) => {
              return settings.clipboard.content.copyPlain;
            },
          },
          {
            control: { type: "switch" },
            id: "copy.hideWindow",
            keywords: ["copy", "hide", "window"],
            path: ["clipboard", "content", "copyThenHideWindow"],
            value: (settings) => {
              return settings.clipboard.content.copyThenHideWindow;
            },
          },
          {
            control: { type: "switch" },
            id: "copy.updateOnReuse",
            keywords: ["copy", "paste", "reuse", "sort", "frequency"],
            path: ["clipboard", "content", "updateOnReuse"],
            value: (settings) => {
              return settings.clipboard.content.updateOnReuse;
            },
          },
          {
            control: { type: "switch" },
            id: "copy.sound",
            keywords: ["sound", "feedback", "copy"],
            path: ["clipboard", "feedback", "copySound"],
            value: (settings) => {
              return settings.clipboard.feedback.copySound;
            },
          },
          {
            control: { type: "switch" },
            id: "copy.exportUseNoteAsFilename",
            keywords: ["export", "filename", "note", "save"],
            path: ["clipboard", "content", "exportUseNoteAsFilename"],
            value: (settings) => {
              return settings.clipboard.content.exportUseNoteAsFilename;
            },
          },
        ],
      },
      {
        id: "actions",
        settings: [
          {
            control: {
              options: ITEM_ACTION_OPTIONS,
              orderPath: ["clipboard", "content", "itemActionOrder"],
              type: "sortableCheckboxTree",
            },
            id: "actions.visible",
            keywords: ["action", "hover", "buttons"],
            path: ["clipboard", "content", "itemActions"],
            value: (settings) => {
              return {
                order: settings.clipboard.content.itemActionOrder,
                selected: settings.clipboard.content.itemActions,
              };
            },
          },
          {
            control: { type: "switch" },
            id: "actions.deleteConfirm",
            keywords: ["delete", "confirm"],
            path: ["clipboard", "content", "deleteConfirm"],
            value: (settings) => {
              return settings.clipboard.content.deleteConfirm;
            },
          },
          {
            control: { type: "switch" },
            id: "actions.deleteFavoriteConfirm",
            keywords: ["delete", "favorite", "confirm"],
            path: ["clipboard", "content", "deleteFavoriteConfirm"],
            value: (settings) => {
              return settings.clipboard.content.deleteFavoriteConfirm;
            },
          },
          {
            control: { type: "switch" },
            id: "actions.deleteFavoriteItems",
            keywords: ["delete", "favorite", "allow"],
            path: ["clipboard", "content", "deleteFavoriteItems"],
            value: (settings) => {
              return settings.clipboard.content.deleteFavoriteItems;
            },
          },
          {
            control: { type: "switch" },
            id: "actions.deletePinnedConfirm",
            keywords: ["delete", "pinned", "pin", "confirm"],
            path: ["clipboard", "content", "deletePinnedConfirm"],
            value: (settings) => {
              return settings.clipboard.content.deletePinnedConfirm;
            },
          },
          {
            control: { type: "switch" },
            id: "actions.deletePinnedItems",
            keywords: ["delete", "pinned", "pin", "allow"],
            path: ["clipboard", "content", "deletePinnedItems"],
            value: (settings) => {
              return settings.clipboard.content.deletePinnedItems;
            },
          },
          {
            control: { type: "switch" },
            id: "actions.deleteFavoriteItemsOnlyInFavoriteGroup",
            keywords: ["delete", "favorite", "group"],
            path: [
              "clipboard",
              "content",
              "deleteFavoriteItemsOnlyInFavoriteGroup",
            ],
            value: (settings) => {
              return settings.clipboard.content
                .deleteFavoriteItemsOnlyInFavoriteGroup;
            },
          },
        ],
      },
    ],
  },
  {
    icon: "i-lucide:panel-top",
    id: "workflow",
    sections: [
      {
        id: "window",
        settings: [
          {
            control: {
              options: [
                { value: "followCursor" },
                { value: "center" },
                { value: "remember" },
              ],
              type: "segmented",
            },
            id: "window.position",
            keywords: ["window", "position", "cursor"],
            path: ["clipboard", "window", "position"],
            value: (settings) => {
              return settings.clipboard.window.position;
            },
          },
          {
            control: { type: "switch" },
            id: "window.scrollToTopOnOpen",
            keywords: ["window", "scroll", "top", "open"],
            path: ["clipboard", "window", "scrollToTopOnOpen"],
            value: (settings) => {
              return settings.clipboard.window.scrollToTopOnOpen;
            },
          },
          {
            control: { options: WINDOW_OPEN_RANGE_OPTIONS, type: "select" },
            id: "window.selectRangeOnOpen",
            keywords: ["window", "range", "all", "favorite", "open"],
            path: ["clipboard", "window", "selectRangeOnOpen"],
            value: (settings) => {
              return settings.clipboard.window.selectRangeOnOpen;
            },
          },
          {
            control: { options: WINDOW_OPEN_CATEGORY_OPTIONS, type: "select" },
            id: "window.selectCategoryOnOpen",
            keywords: ["window", "category", "kind", "all", "open"],
            path: ["clipboard", "window", "selectCategoryOnOpen"],
            value: (settings) => {
              return settings.clipboard.window.selectCategoryOnOpen;
            },
          },
          {
            control: { type: "clipboardGroupSelect" },
            id: "window.selectGroupOnOpen",
            keywords: ["window", "group", "folder", "all", "open"],
            path: ["clipboard", "window", "selectGroupOnOpen"],
            value: (settings) => {
              return settings.clipboard.window.selectGroupOnOpen;
            },
          },
          ...(isWin
            ? [
                {
                  control: { type: "switch" } as const,
                  id: "window.edgeAutoHide",
                  keywords: ["edge", "dock", "autohide", "window", "pinned"],
                  path: ["clipboard", "window", "edgeAutoHide"] as const,
                  value: (settings: Settings) => {
                    return settings.clipboard.window.edgeAutoHide;
                  },
                },
              ]
            : []),
        ],
      },
      {
        id: "preview",
        settings: [
          {
            control: { type: "switch" },
            id: "preview.hover",
            keywords: ["preview", "hover"],
            path: ["clipboard", "preview", "hoverEnabled"],
            value: (settings) => {
              return settings.clipboard.preview.hoverEnabled;
            },
          },
          {
            control: {
              options: [
                { value: "ms300" },
                { value: "ms500" },
                { value: "ms1000" },
              ],
              type: "segmented",
            },
            disabledWhen: (settings) => {
              return !settings.clipboard.preview.hoverEnabled;
            },
            id: "preview.delay",
            keywords: ["preview", "delay", "hover"],
            parentId: "preview.hover",
            path: ["clipboard", "preview", "hoverDelayMs"],
            value: (settings) => {
              return settings.clipboard.preview.hoverDelayMs;
            },
          },
          {
            control: { type: "switch" },
            id: "preview.space",
            keywords: ["space", "preview", "keyboard"],
            path: ["clipboard", "preview", "spaceEnabled"],
            value: (settings) => {
              return settings.clipboard.preview.spaceEnabled;
            },
          },
        ],
      },
      {
        id: "appearance",
        settings: [
          {
            control: {
              options: [
                { value: "auto" },
                { value: "light" },
                { value: "dark" },
              ],
              type: "segmented",
            },
            id: "appearance.theme",
            keywords: ["theme", "dark", "light"],
            path: ["appearance", "theme"],
            value: (settings) => {
              return settings.appearance.theme;
            },
          },
          {
            control: {
              options: [
                { value: "indigo" },
                { value: "teal" },
                { value: "vermilion" },
                { value: "graphite" },
              ],
              type: "segmented",
            },
            id: "appearance.accentColor",
            keywords: ["accent", "color", "primary", "theme"],
            path: ["appearance", "accentColor"],
            value: (settings) => {
              return settings.appearance.accentColor ?? "indigo";
            },
          },
          {
            control: {
              options: LANGUAGE_OPTIONS,
              type: "segmented",
            },
            id: "appearance.language",
            keywords: ["language", "locale", "english"],
            path: ["appearance", "language"],
            value: (settings) => {
              return settings.appearance.language;
            },
          },
          {
            control: { max: 5, min: 1, suffixKey: "lines", type: "number" },
            id: "appearance.textMaxLines",
            keywords: ["density", "text", "line", "compact"],
            path: ["clipboard", "display", "textMaxLines"],
            value: (settings) => {
              return settings.clipboard.display.textMaxLines;
            },
          },
          {
            control: { max: 100, min: 20, suffixKey: "px", type: "number" },
            id: "appearance.imageMaxHeight",
            keywords: ["density", "image", "height", "thumbnail"],
            path: ["clipboard", "display", "imageMaxHeight"],
            value: (settings) => {
              return settings.clipboard.display.imageMaxHeight;
            },
          },
          {
            control: { max: 5, min: 1, suffixKey: "files", type: "number" },
            id: "appearance.fileMaxCount",
            keywords: ["density", "file", "count", "array"],
            path: ["clipboard", "display", "fileMaxCount"],
            value: (settings) => {
              return settings.clipboard.display.fileMaxCount;
            },
          },
          {
            control: { type: "switch" },
            id: "appearance.showOriginalPreview",
            keywords: ["note", "hover", "original", "preview"],
            path: ["clipboard", "content", "showOriginalPreview"],
            value: (settings) => {
              return settings.clipboard.content.showOriginalPreview;
            },
          },
          {
            control: { type: "switch" },
            id: "appearance.compactMode",
            keywords: ["compact", "density", "list", "card"],
            path: ["appearance", "compactMode"],
            value: (settings) => {
              return settings.appearance.compactMode;
            },
          },
          {
            control: {
              max: 100,
              min: 60,
              suffixKey: "percent",
              type: "number",
            },
            id: "appearance.windowOpacity",
            keywords: ["opacity", "transparent", "window", "alpha"],
            path: ["appearance", "windowOpacity"],
            value: (settings) => {
              return settings.appearance.windowOpacity;
            },
          },
        ],
      },
      {
        id: "control",
        settings: [
          {
            control: { type: "switch" },
            id: "control.autoStart",
            keywords: ["startup", "login", "autostart"],
            path: ["general", "autoStart"],
            value: (settings) => {
              return settings.general.autoStart;
            },
          },
          {
            control: { type: "switch" },
            id: "window.lightweightMode",
            keywords: ["system", "performance", "memory", "idle"],
            path: ["clipboard", "window", "lightweightMode"],
            value: (settings) => {
              return settings.clipboard.window.lightweightMode;
            },
          },
          {
            control: {
              max: 86400,
              min: 5,
              suffixKey: "seconds",
              type: "number",
            },
            disabledWhen: (settings) => {
              return !settings.clipboard.window.lightweightMode;
            },
            id: "window.idleDestroySeconds",
            keywords: ["system", "idle", "destroy", "seconds"],
            parentId: "window.lightweightMode",
            path: ["clipboard", "window", "idleDestroySeconds"],
            value: (settings) => {
              return settings.clipboard.window.idleDestroySeconds;
            },
          },
          {
            control: { type: "switch" },
            id: "control.trayIcon",
            keywords: ["tray", "menu bar", "system"],
            path: ["general", "trayIcon"],
            value: (settings) => {
              return settings.general.trayIcon;
            },
          },
          {
            control: { type: "switch" },
            id: "control.dockIcon",
            keywords: ["dock", "taskbar", "icon"],
            path: ["general", "dockIcon"],
            value: (settings) => {
              return settings.general.dockIcon;
            },
          },
          {
            control: { type: "action" },
            id: "control.reopenOnboarding",
            keywords: ["onboarding", "guide", "welcome", "help"],
          },
        ],
      },
      ...(isMac || isWin
        ? [
            {
              id: "permissions",
              settings: [
                ...(isMac
                  ? [
                      {
                        control: {
                          kind: "accessibility",
                          type: "permission",
                        } as const,
                        id: "permissions.accessibility",
                        keywords: [
                          "accessibility",
                          "permission",
                          "paste",
                          "macos",
                        ],
                      },
                      {
                        control: {
                          kind: "fullDiskAccess",
                          type: "permission",
                        } as const,
                        id: "permissions.fullDiskAccess",
                        keywords: [
                          "full disk",
                          "permission",
                          "privacy",
                          "macos",
                        ],
                      },
                    ]
                  : []),
                ...(isWin
                  ? [
                      {
                        control: {
                          kind: "runAsAdministrator",
                          type: "permission",
                        } as const,
                        id: "permissions.runAsAdministrator",
                        keywords: [
                          "administrator",
                          "admin",
                          "permission",
                          "windows",
                          "uac",
                        ],
                      },
                    ]
                  : []),
              ],
            },
          ]
        : []),
    ],
  },
  {
    icon: "i-lucide:keyboard",
    id: "shortcuts",
    sections: [
      {
        id: "globalShortcuts",
        settings: [
          {
            control: { type: "shortcutRecorder" },
            id: "shortcuts.openClipboard",
            keywords: ["shortcut", "hotkey", "open"],
            path: ["shortcuts", "openClipboard"],
            value: (settings) => {
              return settings.shortcuts.openClipboard;
            },
          },
          {
            control: { type: "shortcutRecorder" },
            id: "shortcuts.openPreference",
            keywords: ["shortcut", "hotkey", "preference"],
            path: ["shortcuts", "openPreference"],
            value: (settings) => {
              return settings.shortcuts.openPreference;
            },
          },
          {
            control: { type: "shortcutRecorder" },
            id: "shortcuts.pastePlainGlobal",
            keywords: ["shortcut", "hotkey", "paste", "plain"],
            path: ["shortcuts", "pastePlainGlobal"],
            value: (settings) => {
              return settings.shortcuts.pastePlainGlobal;
            },
          },
          {
            control: { type: "shortcutRecorder" },
            id: "shortcuts.toggleListen",
            keywords: ["shortcut", "hotkey", "pause", "listen"],
            path: ["shortcuts", "toggleListen"],
            value: (settings) => {
              return settings.shortcuts.toggleListen;
            },
          },
          {
            control: { type: "shortcutRecorder" },
            id: "shortcuts.pasteStackNext",
            keywords: ["shortcut", "hotkey", "paste stack", "queue"],
            path: ["shortcuts", "pasteStackNext"],
            value: (settings) => {
              return settings.shortcuts.pasteStackNext;
            },
          },
          ...(isWin
            ? [
                {
                  control: { type: "switch" } as const,
                  id: "shortcuts.winV",
                  keywords: [
                    "win",
                    "winv",
                    "windows",
                    "clipboard history",
                    "super",
                  ],
                  path: ["shortcuts", "winV"] as const,
                  value: (settings: Settings) => {
                    return settings.shortcuts.winV;
                  },
                },
              ]
            : []),
        ],
      },
    ],
  },
  {
    icon: "i-lucide:database",
    id: "data",
    sections: [
      {
        id: "localData",
        settings: [
          {
            control: { type: "action" },
            id: "localData.dataDirectory",
            keywords: ["database", "sqlite", "local", "cache", "image", "icon"],
          },
          {
            control: { type: "action" },
            id: "localData.logDirectory",
            keywords: ["log", "diagnostic"],
          },
          {
            control: { type: "action" },
            id: "localData.cleanCache",
            keywords: ["cache", "clean", "storage"],
          },
          {
            control: { type: "action" },
            id: "localData.storageMaintenance",
            keywords: [
              "storage",
              "maintenance",
              "orphan",
              "missing",
              "compress",
            ],
          },
        ],
      },
      {
        id: "backup",
        settings: [
          {
            control: { type: "action" },
            id: "backup.exportHistory",
            keywords: ["export", "backup", "history"],
          },
          {
            control: { type: "action" },
            id: "backup.importHistory",
            keywords: ["import", "backup", "history"],
          },
          {
            control: { type: "switch" },
            id: "backup.autoBackupEnabled",
            keywords: ["backup", "auto", "schedule"],
            path: ["clipboard", "autoBackup", "enabled"],
            value: (settings) => {
              return settings.clipboard.autoBackup.enabled;
            },
          },
          {
            control: { max: 90, min: 1, suffixKey: "days", type: "number" },
            disabledWhen: (settings) => {
              return !settings.clipboard.autoBackup.enabled;
            },
            id: "backup.autoBackupIntervalDays",
            keywords: ["backup", "interval", "days", "auto"],
            parentId: "backup.autoBackupEnabled",
            path: ["clipboard", "autoBackup", "intervalDays"],
            value: (settings) => {
              return settings.clipboard.autoBackup.intervalDays;
            },
          },
          {
            control: { max: 50, min: 1, suffixKey: "copies", type: "number" },
            disabledWhen: (settings) => {
              return !settings.clipboard.autoBackup.enabled;
            },
            id: "backup.autoBackupMaxKeep",
            keywords: ["backup", "keep", "retention", "auto"],
            parentId: "backup.autoBackupEnabled",
            path: ["clipboard", "autoBackup", "maxKeep"],
            value: (settings) => {
              return settings.clipboard.autoBackup.maxKeep;
            },
          },
          {
            control: { type: "action" },
            disabledWhen: (settings) => {
              return !settings.clipboard.autoBackup.enabled;
            },
            id: "backup.autoBackupDir",
            keywords: ["backup", "directory", "folder", "auto"],
            parentId: "backup.autoBackupEnabled",
          },
          {
            control: { type: "action" },
            id: "backup.runAutoBackupNow",
            keywords: ["backup", "now", "run", "auto"],
          },
        ],
      },
      {
        id: "diagnostics",
        settings: [
          {
            control: { type: "action" },
            id: "diagnostics.windowLifecycle",
            keywords: ["window", "lifecycle", "debug", "phase"],
          },
          {
            control: { danger: true, type: "action" },
            id: "diagnostics.resetPreferences",
            keywords: ["reset", "preferences"],
          },
        ],
      },
      {
        id: "updates",
        settings: [
          {
            control: { type: "switch" },
            id: "updates.autoCheck",
            keywords: ["update", "version"],
            path: ["update", "autoCheck"],
            value: (settings) => {
              return settings.update.autoCheck;
            },
          },
          {
            control: {
              options: [
                { value: "daily" },
                { value: "weekly" },
                { value: "monthly" },
              ],
              type: "segmented",
            },
            disabledWhen: (settings) => {
              return !settings.update.autoCheck;
            },
            id: "updates.frequency",
            keywords: ["update", "frequency", "schedule"],
            parentId: "updates.autoCheck",
            path: ["update", "frequency"],
            value: (settings) => {
              return settings.update.frequency;
            },
          },
          {
            control: { type: "switch" },
            id: "updates.beta",
            keywords: ["beta", "update"],
            path: ["update", "includeBeta"],
            value: (settings) => {
              return settings.update.includeBeta;
            },
          },
          {
            control: { type: "switch" },
            id: "updates.nightly",
            keywords: ["nightly", "update"],
            path: ["update", "includeNightly"],
            value: (settings) => {
              return settings.update.includeNightly;
            },
          },
        ],
      },
    ],
  },
  {
    icon: "i-lucide:info",
    id: "about",
    sections: [
      {
        id: "about",
        settings: [
          {
            control: { type: "action" },
            id: "about.checkUpdates",
            keywords: ["update", "version"],
          },
          {
            control: { type: "action" },
            id: "about.github",
            keywords: ["github", "source", "repository"],
          },
        ],
      },
    ],
  },
];

const SECTION_BY_ID = new Map<string, PreferenceSection>(
  RAW_PREFERENCE_GROUPS.flatMap((group) => {
    return group.sections.map((section) => {
      return [section.id, section] as const;
    });
  }),
);

const TAB_LAYOUT: ReadonlyArray<{
  icon: string;
  id: PreferenceTabId;
  sectionIds: readonly string[];
}> = [
  {
    icon: "i-lucide:layout-dashboard",
    id: "overview",
    sectionIds: ["control", "permissions", "paste", "copy", "actions"],
  },
  {
    icon: "i-lucide:radar",
    id: "capture",
    sectionIds: [
      "capture",
      "sensitive",
      "history",
      "organizing",
      "groups",
      "search",
      "source",
    ],
  },
  {
    icon: "i-lucide:palette",
    id: "appearance",
    sectionIds: ["appearance", "window", "preview"],
  },
  {
    icon: "i-lucide:keyboard",
    id: "shortcuts",
    sectionIds: ["globalShortcuts"],
  },
  {
    icon: "i-lucide:hard-drive",
    id: "storage",
    sectionIds: ["localData", "backup", "updates", "diagnostics"],
  },
];

export const preferenceTabs: PreferenceTab[] = TAB_LAYOUT.map((tab) => {
  const sections = tab.sectionIds
    .map((sectionId) => {
      return SECTION_BY_ID.get(sectionId);
    })
    .filter((section): section is PreferenceSection => {
      return section !== void 0;
    });

  return {
    icon: tab.icon,
    id: tab.id,
    sections,
  };
});

/**
 * 按稳定 setting id 查找偏好设置项，供其它窗口复用偏好 schema。
 */
export function findPreferenceSetting(
  settingId: string,
): PreferenceSetting | null {
  for (const tab of preferenceTabs) {
    for (const section of tab.sections) {
      const setting = section.settings.find((item) => {
        return item.id === settingId;
      });

      if (setting) return setting;
    }
  }

  return null;
}

/**
 * 按稳定 section id 取偏好设置项；平台条件已由 schema 自身处理。
 */
export function findPreferenceSectionSettings(
  sectionId: string,
): PreferenceSetting[] {
  for (const tab of preferenceTabs) {
    const section = tab.sections.find((item) => {
      return item.id === sectionId;
    });

    if (section) return section.settings;
  }

  return [];
}

/**
 * 必需设置缺失属于 schema 维护错误，调用方无需静默降级。
 */
export function requirePreferenceSetting(settingId: string): PreferenceSetting {
  const setting = findPreferenceSetting(settingId);
  if (!setting) {
    throw new Error(`Preference setting not found: ${settingId}`);
  }

  return setting;
}

export const allPreferenceSettings = preferenceTabs.flatMap((tab) => {
  return tab.sections.flatMap((section) => {
    return section.settings.map((setting) => {
      return { section, setting, tab };
    });
  });
});
