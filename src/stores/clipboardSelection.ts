import { proxy } from "valtio";
import type {
  ClipboardItemSelectionEntry,
  ImageCropMode,
  StitchDirection,
  TextExportFormat,
} from "@/types/clipboard";

export type ClipboardBatchAction =
  | "delete"
  | "diff"
  | "export"
  | "exportTexts"
  | "favorite"
  | "merge"
  | "move"
  | "pasteStack"
  | "stitch";

interface ClipboardSelectionState {
  active: boolean;
  anchorId: string | null;
  busyAction: ClipboardBatchAction | null;
  selectedMap: Record<string, ClipboardItemSelectionEntry>;
}

interface ClipboardSelectionActions {
  onBatchDelete: () => Promise<void>;
  onBatchDiffTexts: () => Promise<void>;
  onBatchEnqueuePasteStack: () => Promise<void>;
  onBatchExportTexts: (format: TextExportFormat) => Promise<void>;
  onBatchMergeText: (paste: boolean) => Promise<void>;
  onBatchMoveToGroup: (
    groupId: string | null,
    groupName: string,
  ) => Promise<void>;
  onBatchSaveToLocal: () => Promise<void>;
  onBatchStitchImages: (
    direction: StitchDirection,
    mode: ImageCropMode,
  ) => Promise<void>;
  onBatchToggleFavorite: (nextFavorite: boolean) => Promise<void>;
  onToggleSelectAll: () => Promise<void>;
}

/**
 * 剪贴板列表多选状态（非持久化），供 List、ClipboardCard 与 Footer 共享。
 */
export const clipboardSelectionState = proxy<ClipboardSelectionState>({
  active: false,
  anchorId: null,
  busyAction: null,
  selectedMap: {},
});

let registeredActions: ClipboardSelectionActions | null = null;

/**
 * 进入多选模式。
 */
export const enterSelectionMode = () => {
  clipboardSelectionState.active = true;
};

/**
 * 清空勾选记录与范围选择锚点。
 */
export const clearSelectedItems = () => {
  clipboardSelectionState.selectedMap = {};
  clipboardSelectionState.anchorId = null;
};

/**
 * 退出多选模式并清空所有已选项。
 */
export const exitSelectionMode = () => {
  clipboardSelectionState.active = false;
  clearSelectedItems();
};

/**
 * 切换单条记录的选中态并更新最近操作锚点。
 */
export const toggleSelectItem = (entry: ClipboardItemSelectionEntry) => {
  if (clipboardSelectionState.selectedMap[entry.id]) {
    delete clipboardSelectionState.selectedMap[entry.id];
  } else {
    clipboardSelectionState.selectedMap[entry.id] = entry;
  }

  clipboardSelectionState.anchorId = entry.id;
};

/**
 * 将一段范围条目并入当前选中集合，并记录终点为新的锚点。
 */
export const addSelectedEntries = (
  entries: ClipboardItemSelectionEntry[],
  nextAnchorId: string,
) => {
  for (const entry of entries) {
    clipboardSelectionState.selectedMap[entry.id] = entry;
  }

  clipboardSelectionState.anchorId = nextAnchorId;
};

/**
 * 整体替换已选条目集合（用于全选）。
 */
export const setSelectedEntries = (entries: ClipboardItemSelectionEntry[]) => {
  const nextMap: Record<string, ClipboardItemSelectionEntry> = {};

  for (const entry of entries) {
    nextMap[entry.id] = entry;
  }

  clipboardSelectionState.selectedMap = nextMap;
};

/**
 * 原地同步已选条目的收藏状态，便于连续切换收藏态。
 */
export const updateSelectedFavorites = (ids: string[], isFavorite: boolean) => {
  for (const id of ids) {
    const existing = clipboardSelectionState.selectedMap[id];
    if (!existing) continue;

    existing.isFavorite = isFavorite;
  }
};

/**
 * 注册列表侧的批量操作与全选回调，供 Footer 操作栏调用。
 */
export const registerClipboardSelectionActions = (
  actions: ClipboardSelectionActions,
) => {
  registeredActions = actions;

  return () => {
    if (registeredActions === actions) {
      registeredActions = null;
    }
  };
};

/**
 * 触发已注册的批量删除逻辑。
 */
export const triggerClipboardBatchDelete = async () => {
  if (!registeredActions) return;

  await registeredActions.onBatchDelete();
};

/**
 * 触发已注册的批量移动到分组逻辑。
 */
export const triggerClipboardBatchMoveToGroup = async (
  groupId: string | null,
  groupName: string,
) => {
  if (!registeredActions) return;

  await registeredActions.onBatchMoveToGroup(groupId, groupName);
};

/**
 * 触发已注册的批量保存到本地逻辑。
 */
export const triggerClipboardBatchSaveToLocal = async () => {
  if (!registeredActions) return;

  await registeredActions.onBatchSaveToLocal();
};

/**
 * 触发已注册的批量收藏 / 取消收藏逻辑。
 */
export const triggerClipboardBatchToggleFavorite = async (
  nextFavorite: boolean,
) => {
  if (!registeredActions) return;

  await registeredActions.onBatchToggleFavorite(nextFavorite);
};

/**
 * 触发已注册的全选 / 取消全选逻辑。
 */
export const triggerClipboardToggleSelectAll = async () => {
  if (!registeredActions) return;

  await registeredActions.onToggleSelectAll();
};

/**
 * 触发已注册的批量合并文本逻辑（复制或直接粘贴）。
 */
export const triggerClipboardBatchMergeText = async (paste: boolean) => {
  if (!registeredActions) return;

  await registeredActions.onBatchMergeText(paste);
};

/**
 * 触发已注册的批量加入粘贴栈逻辑。
 */
export const triggerClipboardBatchAddToPasteStack = async () => {
  if (!registeredActions) return;

  await registeredActions.onBatchEnqueuePasteStack();
};

/**
 * 触发已注册的批量文本差异对比逻辑。
 */
export const triggerClipboardBatchDiffTexts = async () => {
  if (!registeredActions) return;

  await registeredActions.onBatchDiffTexts();
};

/**
 * 触发已注册的批量导出文本文件逻辑。
 */
export const triggerClipboardBatchExportTexts = async (
  format: TextExportFormat,
) => {
  if (!registeredActions) return;

  await registeredActions.onBatchExportTexts(format);
};

/**
 * 触发已注册的批量长图拼接逻辑。
 */
export const triggerClipboardBatchStitchImages = async (
  direction: StitchDirection,
  mode: ImageCropMode,
) => {
  if (!registeredActions) return;

  await registeredActions.onBatchStitchImages(direction, mode);
};
