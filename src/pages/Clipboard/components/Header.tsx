import { useDebounceFn, useMount } from "ahooks";
import { Select } from "antd";
import type { ChangeEvent, FC } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import {
  cleanMissingFileItems,
  clearClipboardItems,
  listClipboardSourceApps,
  pauseClipboardListen,
  resetClipboardWindowSize,
  resumeClipboardListen,
  setPasteStackConfig,
} from "@/commands";
import AssetImage from "@/components/AssetImage";
import CustomIconButton from "@/components/CustomIconButton";
import Popover from "@/components/Popover";
import Tooltip from "@/components/Tooltip";
import { TAURI_EVENT } from "@/constants/events";
import { WINDOW_LABEL } from "@/constants/windows";
import { useTauriListen } from "@/hooks/useTauriListen";
import { clipboardViewState } from "@/stores/clipboardView";
import { settingsState } from "@/stores/settings";
import type {
  ClipboardApp,
  ClipboardDateRange,
  ClipboardItemSort,
  ListenStatusPayload,
} from "@/types/clipboard";
import { cn } from "@/utils/cn";
import { getMessageApi } from "@/utils/feedback";
import SearchInput from "./SearchInput";

interface WindowVisibilityPayload {
  label: string;
  visible: boolean;
}

interface HeaderProps {
  listenStatus: ListenStatusPayload;
  pasteStackEnabled: boolean;
}

const DATE_RANGE_OPTIONS: ReadonlyArray<{
  labelKey: string;
  value: ClipboardDateRange | null;
}> = [
  { labelKey: "header.dateRangeAll", value: null },
  { labelKey: "header.dateRangeToday", value: "today" },
  { labelKey: "header.dateRange7d", value: "last7Days" },
  { labelKey: "header.dateRange30d", value: "last30Days" },
];

const SORT_OVERRIDE_OPTIONS: ReadonlyArray<{
  labelKey: string;
  value: ClipboardItemSort | null;
}> = [
  { labelKey: "header.sortDefault", value: null },
  { labelKey: "header.sortCreated", value: "createdAtDesc" },
  { labelKey: "header.sortUpdated", value: "updatedAtDesc" },
  { labelKey: "header.sortUseCount", value: "useCountDesc" },
];

/**
 * 剪贴板窗口顶部条：搜索框、内联可展开筛选抽屉、视图切换与卡片式快捷控制中心。
 */
const Header: FC<HeaderProps> = (props) => {
  const { listenStatus, pasteStackEnabled } = props;
  const { t } = useTranslation("clipboard");
  const settings = useSnapshot(settingsState);
  const {
    dateRange,
    hasNoteOnly,
    searchResetToken,
    sortOverride,
    sourceAppId,
    viewMode,
  } = useSnapshot(clipboardViewState);
  const [filterOpen, setFilterOpen] = useState(false);
  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [sourceApps, setSourceApps] = useState<ClipboardApp[]>([]);
  const [searchBlurToken, setSearchBlurToken] = useState(0);
  const [searchClearToken, setSearchClearToken] = useState(0);
  const [searchFocusToken, setSearchFocusToken] = useState(0);

  /**
   * 从 Rust 拉取已有历史记录实际关联的来源应用列表。
   */
  const loadSourceApps = async () => {
    try {
      const apps = await listClipboardSourceApps();
      setSourceApps(apps);

      if (
        clipboardViewState.sourceAppId &&
        !apps.some((app) => {
          return app.id === clipboardViewState.sourceAppId;
        })
      ) {
        clipboardViewState.sourceAppId = null;
      }
    } catch {
      // 错误提示与日志已由 commands 层统一收口。
    }
  };

  useMount(() => {
    void loadSourceApps();
  });

  useTauriListen(TAURI_EVENT.CLIPBOARD_UPDATED, () => {
    if (clipboardViewState.sourceAppId) {
      void loadSourceApps();
    }
  });

  const handleToggleViewMode = () => {
    clipboardViewState.viewMode = viewMode === "grid" ? "list" : "grid";
  };

  const handleToggleFilterDrawer = () => {
    const next = !filterOpen;
    setFilterOpen(next);
    if (next) {
      void loadSourceApps();
    }
  };

  const handlePauseListen = async (minutes?: number) => {
    setControlCenterOpen(false);
    await pauseClipboardListen(minutes);
  };

  const handleResumeListen = async () => {
    setControlCenterOpen(false);
    await resumeClipboardListen();
  };

  const handleTogglePasteStack = async () => {
    setControlCenterOpen(false);
    await setPasteStackConfig(!pasteStackEnabled);
  };

  const handleCleanMissingFiles = async () => {
    setControlCenterOpen(false);
    const cleaned = await cleanMissingFileItems();
    if (cleaned > 0) {
      getMessageApi().success(t("header.cleanMissingDone", { count: cleaned }));
    } else {
      getMessageApi().info(t("header.cleanMissingEmpty"));
    }
  };

  const handleResetWindowSize = async () => {
    setControlCenterOpen(false);
    await resetClipboardWindowSize();
  };

  const handleClearRecords = async () => {
    setControlCenterOpen(false);
    await clearClipboardItems();
  };

  /**
   * 防抖写入共享 store：连续打字时仅保留最后一次值，下游 List 直接消费 store 触发查询。
   * 搜索框自身不受 store 控制（非受控），避免 IME composition 期回灌导致重复字符。
   */
  const { cancel: cancelKeywordChange, run: handleKeywordChange } =
    useDebounceFn(
      (event: ChangeEvent<HTMLInputElement>) => {
        clipboardViewState.keyword = event.target.value.trim();
      },
      { wait: 200 },
    );

  /**
   * 从搜索历史快速填入关键词时，跳过防抖立刻检索。
   */
  const handleSelectHistory = (keyword: string) => {
    cancelKeywordChange();
    clipboardViewState.keyword = keyword;
  };

  /**
   * 清空时间、仅含备注、来源应用与临时排序过滤。
   */
  const handleResetAdvancedFilters = () => {
    clipboardViewState.dateRange = null;
    clipboardViewState.hasNoteOnly = false;
    clipboardViewState.sortOverride = null;
    clipboardViewState.sourceAppId = null;
  };

  const clearSearch = () => {
    cancelKeywordChange();
    clipboardViewState.keyword = "";

    setSearchClearToken((current) => {
      return current + 1;
    });
  };

  const blurSearch = () => {
    setSearchBlurToken((current) => {
      return current + 1;
    });
  };

  const focusSearch = () => {
    setSearchFocusToken((current) => {
      return current + 1;
    });
  };

  const handleWindowVisibility = (event: {
    payload: WindowVisibilityPayload;
  }) => {
    const { label, visible } = event.payload;
    if (label !== WINDOW_LABEL.CLIPBOARD) return;

    if (!visible) {
      blurSearch();
      setControlCenterOpen(false);

      if (settings.clipboard.search.clearOnHide) {
        clearSearch();
      }

      return;
    }

    if (settings.clipboard.search.clearOnHide) {
      clearSearch();
    }

    if (!settings.clipboard.search.defaultFocus) {
      blurSearch();

      return;
    }

    focusSearch();
  };

  useTauriListen<WindowVisibilityPayload>(
    TAURI_EVENT.WINDOW_VISIBILITY,
    handleWindowVisibility,
  );

  const sourceAppOptions = [
    {
      label: (
        <span className="inline-flex items-center gap-1.5 text-xs">
          <i aria-hidden="true" className="i-lucide:layers text-xs!" />
          <span>{t("header.sourceAppAll")}</span>
        </span>
      ),
      value: "",
    },
    ...sourceApps.map((app) => {
      return {
        label: (
          <span className="inline-flex items-center gap-1.5 text-xs">
            {app.iconPath ? (
              <AssetImage
                alt={app.name}
                className="size-3.5"
                src={app.iconPath}
              />
            ) : (
              <i aria-hidden="true" className="i-lucide:app-window text-xs!" />
            )}
            <span className="truncate">{app.name}</span>
          </span>
        ),
        value: app.id,
      };
    }),
  ];

  const hasAdvancedFilter =
    dateRange !== null ||
    hasNoteOnly ||
    sortOverride !== null ||
    sourceAppId !== null;

  const controlCenterContent = (
    <div className="flex w-64 flex-col gap-2.5 p-0.5">
      <div className="rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                listenStatus.isPaused ? "bg-ant-warning" : "bg-ant-success",
              )}
            />
            <span className="truncate font-medium text-ant-text text-xs">
              {listenStatus.isPaused
                ? t("header.controlCenter.paused")
                : t("header.controlCenter.listening")}
            </span>
          </div>
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-0.5 font-medium text-[10px]",
              listenStatus.isPaused
                ? "bg-ant-warning-bg text-ant-warning"
                : "bg-ant-success-bg text-ant-success",
            )}
          >
            {listenStatus.isPaused
              ? t("header.controlCenter.statusPaused")
              : t("header.controlCenter.statusLive")}
          </span>
        </div>

        <div className="mt-2 flex items-center gap-1">
          {listenStatus.isPaused ? (
            <button
              className="flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-1.5 border-0 bg-ant-primary font-medium text-ant-light-solid text-xs transition-opacity hover:opacity-90"
              onClick={() => {
                void handleResumeListen();
              }}
              type="button"
            >
              <i aria-hidden="true" className="i-lucide:play text-xs!" />
              <span>{t("header.resumeListen")}</span>
            </button>
          ) : (
            <>
              <button
                className="flex h-6.5 flex-1 cursor-pointer items-center justify-center rounded-1.5 border border-ant-border-secondary bg-ant-container text-ant-secondary text-xs transition-colors hover:border-ant-primary hover:text-ant-primary"
                onClick={() => {
                  void handlePauseListen(5);
                }}
                type="button"
              >
                {t("header.controlCenter.pause5m")}
              </button>
              <button
                className="flex h-6.5 flex-1 cursor-pointer items-center justify-center rounded-1.5 border border-ant-border-secondary bg-ant-container text-ant-secondary text-xs transition-colors hover:border-ant-primary hover:text-ant-primary"
                onClick={() => {
                  void handlePauseListen(15);
                }}
                type="button"
              >
                {t("header.controlCenter.pause15m")}
              </button>
              <button
                className="flex h-6.5 flex-1 cursor-pointer items-center justify-center rounded-1.5 border border-ant-border-secondary bg-ant-container text-ant-secondary text-xs transition-colors hover:border-ant-warning hover:text-ant-warning"
                onClick={() => {
                  void handlePauseListen();
                }}
                type="button"
              >
                {t("header.controlCenter.pauseForever")}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <button
          className={cn(
            "flex cursor-pointer flex-col items-start gap-1 rounded-2 border p-2 text-left transition-colors",
            pasteStackEnabled
              ? "border-ant-primary/50 bg-ant-primary-bg text-ant-primary"
              : "border-ant-border-secondary bg-ant-fill-quaternary text-ant-text hover:border-ant-primary/40 hover:bg-ant-fill-tertiary",
          )}
          onClick={() => {
            void handleTogglePasteStack();
          }}
          type="button"
        >
          <i aria-hidden="true" className="i-lucide:layers text-sm!" />
          <span className="font-medium text-xs leading-tight">
            {pasteStackEnabled
              ? t("header.controlCenter.pasteStackActive")
              : t("header.controlCenter.pasteStackTile")}
          </span>
        </button>

        <button
          className="flex cursor-pointer flex-col items-start gap-1 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-2 text-left text-ant-text transition-colors hover:border-ant-primary/40 hover:bg-ant-fill-tertiary"
          onClick={() => {
            void handleCleanMissingFiles();
          }}
          type="button"
        >
          <i
            aria-hidden="true"
            className="i-lucide:file-x-2 text-ant-secondary text-sm!"
          />
          <span className="font-medium text-xs leading-tight">
            {t("header.controlCenter.cleanMissingTile")}
          </span>
        </button>

        <button
          className="flex cursor-pointer flex-col items-start gap-1 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-2 text-left text-ant-text transition-colors hover:border-ant-primary/40 hover:bg-ant-fill-tertiary"
          onClick={() => {
            void handleResetWindowSize();
          }}
          type="button"
        >
          <i
            aria-hidden="true"
            className="i-lucide:scaling text-ant-secondary text-sm!"
          />
          <span className="font-medium text-xs leading-tight">
            {t("header.resetWindowSize")}
          </span>
        </button>

        <button
          className="flex cursor-pointer flex-col items-start gap-1 rounded-2 border border-ant-error-border/60 bg-ant-error-bg/50 p-2 text-left text-ant-error transition-colors hover:bg-ant-error-bg"
          onClick={() => {
            void handleClearRecords();
          }}
          type="button"
        >
          <i aria-hidden="true" className="i-lucide:trash-2 text-sm!" />
          <span className="font-medium text-xs leading-tight">
            {t("header.clearRecords")}
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="flex flex-col border-ant-border-secondary/60 border-b bg-ant-container/60"
      data-tauri-drag-region
    >
      <div
        className="flex items-center gap-1.5 px-2.5 pt-2.5 pb-2"
        data-tauri-drag-region
      >
        <div className="min-w-0 flex-1">
          <SearchInput
            allowClear
            blurToken={searchBlurToken}
            className="w-full"
            clearToken={searchClearToken + searchResetToken}
            focusToken={searchFocusToken}
            onChange={handleKeywordChange}
            onSelectHistory={handleSelectHistory}
            placeholder={t("header.searchPlaceholder")}
            size="small"
          />
        </div>

        <Tooltip title={t("header.advancedFilter")}>
          <div className="relative">
            <CustomIconButton
              aria-label={t("header.advancedFilter")}
              icon={
                <i
                  aria-hidden="true"
                  className="i-lucide:list-filter text-sm!"
                />
              }
              onClick={handleToggleFilterDrawer}
              size="small"
              type={filterOpen || hasAdvancedFilter ? "primary" : "text"}
            />
            {hasAdvancedFilter && !filterOpen ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full bg-ant-light-solid"
              />
            ) : null}
          </div>
        </Tooltip>

        <Tooltip
          title={t(
            viewMode === "grid"
              ? "groups.switchToListView"
              : "groups.switchToGridView",
          )}
        >
          <CustomIconButton
            aria-label={t(
              viewMode === "grid"
                ? "groups.switchToListView"
                : "groups.switchToGridView",
            )}
            icon={
              <i
                aria-hidden="true"
                className={cn("text-sm!", {
                  "i-lucide:layout-grid": viewMode !== "grid",
                  "i-lucide:rows-3": viewMode === "grid",
                })}
              />
            }
            onClick={handleToggleViewMode}
            size="small"
            type={viewMode === "grid" ? "primary" : "text"}
          />
        </Tooltip>

        <Popover
          content={controlCenterContent}
          onOpenChange={setControlCenterOpen}
          open={controlCenterOpen}
          placement="bottomRight"
          tooltip={t("header.moreActions")}
          trigger="click"
        >
          <div className="relative">
            <CustomIconButton
              aria-label={t("header.moreActions")}
              icon={
                <i aria-hidden="true" className="i-lucide:ellipsis text-sm!" />
              }
              size="small"
              type={controlCenterOpen ? "primary" : "text"}
            />
            {listenStatus.isPaused || pasteStackEnabled ? (
              <span
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full",
                  listenStatus.isPaused ? "bg-ant-warning" : "bg-ant-primary",
                )}
              />
            ) : null}
          </div>
        </Popover>
      </div>

      {filterOpen ? (
        <div className="mx-2.5 mb-2 flex flex-col gap-2 rounded-2.5 border border-ant-border-secondary bg-ant-container p-2.5 shadow-xs">
          <div className="flex items-center gap-1.5">
            <Select
              className="min-w-0 flex-1"
              onChange={(val) => {
                clipboardViewState.sourceAppId = val ? val : null;
              }}
              options={sourceAppOptions}
              size="small"
              value={sourceAppId ?? ""}
            />

            <button
              aria-pressed={hasNoteOnly}
              className={cn(
                "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-1.5 border px-2 text-xs transition-colors",
                hasNoteOnly
                  ? "border-ant-primary bg-ant-primary-bg text-ant-primary"
                  : "border-ant-border-secondary bg-ant-fill-quaternary text-ant-secondary hover:text-ant-text",
              )}
              onClick={() => {
                clipboardViewState.hasNoteOnly = !hasNoteOnly;
              }}
              type="button"
            >
              <i aria-hidden="true" className="i-lucide:sticky-note text-xs!" />
              <span>{t("header.hasNoteShort")}</span>
            </button>

            {hasAdvancedFilter ? (
              <Tooltip title={t("header.resetFilters")}>
                <CustomIconButton
                  aria-label={t("header.resetFilters")}
                  icon={
                    <i
                      aria-hidden="true"
                      className="i-lucide:rotate-ccw text-xs!"
                    />
                  }
                  onClick={handleResetAdvancedFilters}
                  size="small"
                  type="text"
                />
              </Tooltip>
            ) : null}
          </div>

          <div className="flex items-center gap-1 rounded-1.5 bg-ant-fill-quaternary p-0.5">
            {DATE_RANGE_OPTIONS.map((option) => {
              const active = dateRange === option.value;
              return (
                <button
                  className={cn(
                    "h-5.5 flex-1 cursor-pointer truncate rounded-1 border-0 px-1.5 text-[11px] transition-colors",
                    active
                      ? "bg-ant-primary font-medium text-ant-light-solid shadow-2xs"
                      : "bg-transparent text-ant-secondary hover:text-ant-text",
                  )}
                  key={option.value ?? "all"}
                  onClick={() => {
                    clipboardViewState.dateRange = option.value;
                  }}
                  type="button"
                >
                  {t(option.labelKey)}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 rounded-1.5 bg-ant-fill-quaternary p-0.5">
            {SORT_OVERRIDE_OPTIONS.map((option) => {
              const active = sortOverride === option.value;
              return (
                <button
                  className={cn(
                    "h-5.5 flex-1 cursor-pointer truncate rounded-1 border-0 px-1.5 text-[11px] transition-colors",
                    active
                      ? "bg-ant-primary font-medium text-ant-light-solid shadow-2xs"
                      : "bg-transparent text-ant-secondary hover:text-ant-text",
                  )}
                  key={option.value ?? "default"}
                  onClick={() => {
                    clipboardViewState.sortOverride = option.value;
                  }}
                  type="button"
                >
                  {t(option.labelKey)}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default Header;
