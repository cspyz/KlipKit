import { Input } from "antd";
import type { ChangeEvent, FC } from "react";
import { useTranslation } from "react-i18next";
import KlipKitLogo from "@/components/KlipKitLogo";
import { cn } from "@/utils/cn";
import { isMac } from "@/utils/is";
import { preferenceTabs } from "../config/preferenceSchema";
import { APP_NAME_PLACEHOLDER, PREFERENCE_TAB_META } from "../constants";
import type { PreferenceTabId } from "../types/preferences";
import { translatePreferenceTab } from "../utils/preferenceI18n";
import type { PreferenceSearchResult } from "../utils/preferenceSearch";
import PreferenceSearchResults from "./PreferenceSearchResults";

interface PreferenceTopNavProps {
  activeTabId: PreferenceTabId;
  appName: string;
  appVersion: string;
  searchQuery: string;
  searchResults: PreferenceSearchResult[];
  shouldReduceMotion: boolean;
  onPickSearchResult: (result: PreferenceSearchResult) => void;
  onSearchChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onTabSelect: (tabId: PreferenceTabId) => void;
}

/**
 * 架构 1 顶部横向导航栏：品牌标识 + 5 个核心导航胶囊 + 全局搜索。
 */
const PreferenceTopNav: FC<PreferenceTopNavProps> = (props) => {
  const {
    activeTabId,
    appName,
    appVersion,
    searchQuery,
    searchResults,
    shouldReduceMotion,
    onPickSearchResult,
    onSearchChange,
    onTabSelect,
  } = props;
  const { t } = useTranslation(["preferences", "common"]);

  return (
    <header
      className={cn(
        "relative z-10 shrink-0 border-ant-border-secondary border-b bg-ant-container py-3 pr-5",
        isMac ? "pl-20" : "pl-5",
      )}
      data-tauri-drag-region
    >
      <div
        className="mx-auto flex max-w-250 flex-wrap items-center justify-between gap-3"
        data-tauri-drag-region
      >
        <div
          className="flex shrink-0 items-center gap-2.5"
          data-tauri-drag-region
        >
          <KlipKitLogo size={26} />
          <span className="font-semibold text-ant-text text-sm tracking-tight">
            {appName || APP_NAME_PLACEHOLDER}
          </span>
          {appVersion ? (
            <span className="rounded-full bg-ant-fill-tertiary px-2 py-0.5 font-mono text-[11px] text-ant-secondary">
              v{appVersion}
            </span>
          ) : null}
        </div>

        <nav
          aria-label={t("preferences:topNav.ariaLabel")}
          className="flex items-center gap-1 rounded-2.5 border border-ant-border-secondary/80 bg-ant-fill-quaternary p-1"
        >
          {preferenceTabs.map((tab) => {
            const active = tab.id === activeTabId;
            const meta = PREFERENCE_TAB_META[tab.id];

            return (
              <button
                aria-current={active ? "page" : void 0}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-2 border-0 px-3 font-medium text-xs transition-colors focus-visible:ring-1 focus-visible:ring-ant-primary motion-reduce:transition-none",
                  active
                    ? "bg-ant-primary text-ant-light-solid shadow-xs"
                    : "bg-transparent text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text",
                )}
                key={tab.id}
                onClick={() => {
                  onTabSelect(tab.id);
                }}
                type="button"
              >
                <i aria-hidden="true" className={cn(meta.icon, "text-sm!")} />
                <span>{translatePreferenceTab(t, tab)}</span>
              </button>
            );
          })}
        </nav>

        <div className="relative z-20 w-48 shrink-0 transition-all focus-within:w-56 motion-reduce:transition-none">
          <Input
            allowClear
            autoCapitalize="off"
            autoCorrect="off"
            className="rounded-2 border-ant-border-secondary bg-ant-fill-quaternary text-ant-text"
            onChange={onSearchChange}
            placeholder={t("preferences:search.placeholder")}
            prefix={
              <i
                aria-hidden="true"
                className="i-lucide:search text-ant-secondary text-sm!"
              />
            }
            size="small"
            spellCheck={false}
            value={searchQuery}
          />

          <PreferenceSearchResults
            onPick={onPickSearchResult}
            query={searchQuery.trim()}
            results={searchResults}
            shouldReduceMotion={shouldReduceMotion}
          />
        </div>
      </div>
    </header>
  );
};

export default PreferenceTopNav;
