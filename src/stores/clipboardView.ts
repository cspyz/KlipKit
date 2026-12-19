import { proxy } from "valtio";
import type {
  ClipboardCategory,
  ClipboardDateRange,
  ClipboardItemSort,
  ClipboardRange,
} from "@/types/clipboard";

/**
 * 分组筛选栏中的「未分组」虚拟过滤标识，也用作移出分组的操作目标值。
 */
export const UNGROUPED_FILTER_ID = "__ungrouped__";

const RECENT_SEARCHES_KEY = "klipkit:recent-searches";
const MAX_RECENT_SEARCHES = 8;

const loadRecentSearches = (): string[] => {
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => {
        return typeof item === "string" && item.trim().length > 0;
      })
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
};

const persistRecentSearches = (items: string[]) => {
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota / private mode failures.
  }
};

interface ClipboardViewState {
  category: ClipboardCategory | null;
  dateRange: ClipboardDateRange | null;
  groupId: string | null;
  hasNoteOnly: boolean;
  keyword: string;
  range: ClipboardRange;
  recentSearches: string[];
  searchRegex: boolean;
  searchResetToken: number;
  sortOverride: ClipboardItemSort | null;
  sourceAppId: string | null;
  trashModalOpen: boolean;
  viewMode: "list" | "grid";
  windowPinned: boolean;
}

/**
 * 剪贴板窗口的 UI 临时状态（非持久化）。
 * 跨组件共享：Header 搜索框写入 `keyword`，Header/Group 写入来源应用/范围/分类/分组，List 监听后驱动查询。
 * **注意**：`List.tsx` 里构造后端 `ClipboardItemQuery` 时应显式挑选字段，不要直接把临时 UI 字段整包透传。
 */
export const clipboardViewState = proxy<ClipboardViewState>({
  category: null,
  dateRange: null,
  groupId: null,
  hasNoteOnly: false,
  keyword: "",
  range: "all",
  recentSearches: loadRecentSearches(),
  searchRegex: false,
  searchResetToken: 0,
  sortOverride: null,
  sourceAppId: null,
  trashModalOpen: false,
  viewMode: "list",
  windowPinned: false,
});

export const addRecentSearch = (raw: string) => {
  const trimmed = raw.trim();
  if (!trimmed) return;

  const next = [
    trimmed,
    ...clipboardViewState.recentSearches.filter((item) => {
      return item !== trimmed;
    }),
  ].slice(0, MAX_RECENT_SEARCHES);

  clipboardViewState.recentSearches = next;
  persistRecentSearches(next);
};

export const clearRecentSearches = () => {
  clipboardViewState.recentSearches = [];
  persistRecentSearches([]);
};

export const resetAllClipboardFilters = () => {
  clipboardViewState.category = null;
  clipboardViewState.dateRange = null;
  clipboardViewState.groupId = null;
  clipboardViewState.hasNoteOnly = false;
  clipboardViewState.keyword = "";
  clipboardViewState.range = "all";
  clipboardViewState.searchRegex = false;
  clipboardViewState.sortOverride = null;
  clipboardViewState.sourceAppId = null;
  clipboardViewState.searchResetToken += 1;
};
