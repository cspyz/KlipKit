import { useMount, useUnmount } from "ahooks";
import { Button, Spin } from "antd";
import type { TFunction } from "i18next";
import type {
  FC,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type TopItemListProps,
  Virtuoso,
  type VirtuosoHandle,
} from "react-virtuoso";
import { useSnapshot } from "valtio";
import {
  deleteClipboardItem,
  deleteClipboardItems,
  enqueuePasteStackItems,
  exportClipboardItemsTextsToFile,
  getClipboardItem,
  getClipboardPreviewPayload,
  hideWindow,
  listClipboardGroups,
  listClipboardItemSelectionEntries,
  mergeClipboardItemsText,
  openClipboardItemLink,
  openImageViewer,
  pasteClipboardItem,
  recognizeClipboardImageText,
  revealClipboardItem,
  saveClipboardImageToFile,
  saveClipboardItemsToLocal,
  setClipboardItemsFavorite,
  startDragClipboardItem,
  startDragClipboardItems,
  stitchClipboardImages,
  toggleClipboardItemFavorite,
  toggleClipboardItemPinned,
  transformClipboardItemText,
  updateClipboardItemGroup,
  updateClipboardItemsGroup,
  writeToClipboard,
} from "@/commands";
import VirtuosoScroller, {
  type VirtuosoScrollerChildrenProps,
} from "@/components/VirtuosoScroller";
import { TAURI_EVENT } from "@/constants/events";
import { buildItemActionLabels } from "@/constants/itemActions";
import {
  parseWindowOpenGroupId,
  WINDOW_OPEN_SELECTION_ALL,
  WINDOW_OPEN_SELECTION_PRESERVE,
} from "@/constants/windowOpenSelection";
import { WINDOW_LABEL } from "@/constants/windows";
import { useClipboardItems } from "@/hooks/useClipboardItems";
import { useKeyboardEvent } from "@/hooks/useKeyboardEvent";
import { useTauriListen } from "@/hooks/useTauriListen";
import {
  clipboardDragState,
  endClipboardInternalDrag,
  startClipboardInternalDrag,
  updateClipboardInternalDrag,
} from "@/stores/clipboardDrag";
import {
  addSelectedEntries,
  clearSelectedItems,
  clipboardSelectionState,
  enterSelectionMode,
  exitSelectionMode,
  registerClipboardSelectionActions,
  setSelectedEntries,
  toggleSelectItem,
  updateSelectedFavorites,
} from "@/stores/clipboardSelection";
import { clipboardStatsState } from "@/stores/clipboardStats";
import {
  clipboardViewState,
  resetAllClipboardFilters,
  UNGROUPED_FILTER_ID,
} from "@/stores/clipboardView";
import { settingsState } from "@/stores/settings";
import type {
  ClipboardAction,
  ClipboardDateRange,
  ClipboardGroupRecord,
  ClipboardItem,
  ClipboardItemQuery,
  ClipboardItemSelectionEntry,
  ClipboardItemSort,
  ClipboardKind,
  ClipboardRange,
  ImageCropMode,
  StitchDirection,
  TextExportFormat,
  TextTransformKind,
} from "@/types/clipboard";
import type { ItemAction } from "@/types/settings";
import { cn } from "@/utils/cn";
import { getMessageApi } from "@/utils/feedback";
import { isMac } from "@/utils/is";
import type { WindowVisibilityPayload } from "../hooks/previewController";
import {
  isSpaceKey,
  useClipboardPreviewController,
} from "../hooks/useClipboardPreviewController";
import ClipboardCard from "./cards/ClipboardCard";
import EditTextModal from "./EditTextModal";
import NoteModal from "./NoteModal";
import QrCodeModal, { type QrModalMode } from "./QrCodeModal";
import TextDiffModal, { type DiffTargetText } from "./TextDiffModal";
import TrashModal from "./TrashModal";

/** 前 10 项的快捷键：index 0-8 对应 1-9，index 9 对应 0 */
const KEY_HINTS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];

interface ClipboardUpdatedPayload {
  autoGrouped?: number;
  cleanup?: number;
  deduplicated?: boolean;
  id?: string;
  imported?: boolean;
  kind?: ClipboardKind;
  restored?: number;
  updated?: boolean;
}

interface ClipboardMenuActionPayload {
  action: ClipboardAction;
  groupId?: string;
  itemId: string;
}

interface ClipboardItemMutatedPayload {
  id: string;
  isFavorite?: boolean;
  isPinned?: boolean;
  type: "delete" | "patch";
}

interface PointerDragGesture {
  active: boolean;
  canDragOut: boolean;
  itemIds: string[];
  label: string;
  pointerId: number;
  primaryItemId: string;
  startX: number;
  startY: number;
  toggleOnClickEntry: ClipboardItemSelectionEntry | null;
}

const INTERNAL_DRAG_THRESHOLD_PX = 6;
const WINDOW_EDGE_THRESHOLD_PX = 2;
const VIRTUOSO_INCREASE_VIEWPORT = { bottom: 600, top: 600 };

/**
 * 剪贴板历史列表：虚拟滚动 + 分类型卡片 + 可视范围分页加载，
 * 跟随关键词（Header 已防抖）检索。
 */
const List: FC = () => {
  const { t } = useTranslation(["clipboard", "commands"]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [firstVisibleIndex, setFirstVisibleIndex] = useState(0);
  const [isModifierPressed, setIsModifierPressed] = useState(false);
  const [customGroups, setCustomGroups] = useState<ClipboardGroupRecord[]>([]);
  const [noteTarget, setNoteTarget] = useState<ClipboardItem | null>(null);
  const [editTextTarget, setEditTextTarget] = useState<ClipboardItem | null>(
    null,
  );
  const [qrModalState, setQrModalState] = useState<{
    item: ClipboardItem | null;
    mode: QrModalMode | null;
  }>({ item: null, mode: null });
  const [diffModalState, setDiffModalState] = useState<{
    left: DiffTargetText | null;
    right: DiffTargetText | null;
  }>({ left: null, right: null });
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const isAtTopRef = useRef(true);
  const isScrollingRef = useRef(false);
  const itemElementMapRef = useRef(new Map<string, HTMLDivElement>());
  const closePreviewRef = useRef<(reason: string) => void>(() => {});
  const displaySettingsMountedRef = useRef(false);
  const keywordRef = useRef("");
  const reloadCurrentRangeRef = useRef<() => void>(() => {});
  const deferredReloadRef = useRef(false);
  // 剪贴板窗口启动即隐藏，初值取 false；首个 `window://visibility` show 事件会翻正。
  // dormant（隐藏）期间到达的剪贴板更新一律延后，不 reload 隐藏窗口。
  const clipboardWindowVisibleRef = useRef(false);
  const dragGestureRef = useRef<PointerDragGesture | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);

  const snapshot = useSnapshot(clipboardViewState);
  const selection = useSnapshot(clipboardSelectionState);
  const drag = useSnapshot(clipboardDragState);
  const settings = useSnapshot(settingsState);
  const {
    category,
    dateRange,
    groupId,
    hasNoteOnly,
    keyword,
    range,
    searchRegex,
    sortOverride,
    sourceAppId,
    trashModalOpen,
    viewMode,
  } = snapshot;
  const isInvalidRegex = useMemo(() => {
    if (!searchRegex) return false;
    const trimmed = keyword.trim();
    if (!trimmed) return false;
    try {
      new RegExp(trimmed);
      return false;
    } catch {
      return true;
    }
  }, [keyword, searchRegex]);
  const effectiveKeyword = isInvalidRegex ? "" : keyword;
  const effectiveSearchRegex = searchRegex && Boolean(effectiveKeyword.trim());
  const autoPaste = settings.clipboard.content.autoPaste;
  const middleClick = settings.clipboard.content.middleClick;
  const display = settings.clipboard.display;
  const sort = sortOverride ?? settings.clipboard.content.sort;
  const compactMode = settings.appearance.compactMode;
  const redactSecrets = settings.clipboard.sensitive.redactSecrets;
  const quickActions = settings.clipboard.content.itemActions;
  const deleteFavoriteItems = settings.clipboard.content.deleteFavoriteItems;
  const deletePinnedItems = settings.clipboard.content.deletePinnedItems;
  const deleteFavoriteItemsOnlyInFavoriteGroup =
    settings.clipboard.content.deleteFavoriteItemsOnlyInFavoriteGroup;
  const { fileMaxCount } = display;
  const showOriginalPreview = settings.clipboard.content.showOriginalPreview;
  const quickActionLabels = buildItemActionLabels(t);
  const isUngroupedView = groupId === UNGROUPED_FILTER_ID;
  const filterGroupId = groupId && !isUngroupedView ? groupId : void 0;
  const currentGroupName = getCurrentGroupName(customGroups, groupId, t);
  const customGroupMap = useMemo(() => {
    const map = new Map<string, ClipboardGroupRecord>();
    for (const record of customGroups) {
      map.set(record.id, record);
    }
    return map;
  }, [customGroups]);
  const hasVisibleCustomGroupsRef = useRef(false);
  hasVisibleCustomGroupsRef.current = customGroups.some((record) => {
    return !record.isHidden;
  });

  const {
    findItemById,
    getItem,
    getItemIndexById,
    loadRange,
    loadedInitial,
    loading,
    patchItemById,
    reload,
    reloadCurrentRange,
    removeItemById,
    total,
  } = useClipboardItems({
    dateRange: dateRange ?? void 0,
    favorite: range === "favorite" ? true : void 0,
    groupId: filterGroupId,
    hasNote: hasNoteOnly ? true : void 0,
    keyword: effectiveKeyword,
    kind: category ?? void 0,
    regex: effectiveSearchRegex ? true : void 0,
    sort,
    sourceAppId: sourceAppId ?? void 0,
    ungroupedOnly: isUngroupedView ? true : void 0,
  });
  const currentQuery: ClipboardItemQuery = {
    dateRange: dateRange ?? void 0,
    favorite: range === "favorite" ? true : void 0,
    groupId: filterGroupId,
    hasNote: hasNoteOnly ? true : void 0,
    keyword: effectiveKeyword,
    kind: category ?? void 0,
    regex: effectiveSearchRegex ? true : void 0,
    sort,
    sourceAppId: sourceAppId ?? void 0,
    ungroupedOnly: isUngroupedView ? true : void 0,
  };
  const topItemCount = countLeadingPinnedItems(getItem);
  const handleHoverSelect = (id: string) => {
    if (isScrollingRef.current) return;
    setSelectedId(id);
  };
  const {
    closeHoverPreviewForScroll,
    closePreview,
    handleItemPointerEnter,
    handleItemPointerLeave,
    handleItemPointerMove,
    handleKeyboardPreviewMove,
    handlePreviewAreaPointerLeave,
    handlePreviewSpaceDown,
    previewSession,
  } = useClipboardPreviewController({
    getActiveItem,
    itemElementMapRef,
    onHoverSelect: handleHoverSelect,
  });
  closePreviewRef.current = closePreview;
  reloadCurrentRangeRef.current = reloadCurrentRange;

  // 把 Rust 返回的同过滤下总数同步给 Footer（共享 store），避免 Footer 单独 IPC 计数。
  useEffect(() => {
    if (loadedInitial) clipboardStatsState.total = total;
  }, [loadedInitial, total]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: snapshot 作触发器，不需在回调内读取
  useEffect(() => {
    setSelectedId(null);
    exitSelectionMode();
    if (keywordRef.current !== keyword) keywordRef.current = keyword;
    deferredReloadRef.current = false;
    closePreview("filterChange");
  }, [snapshot]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅按影响列表 payload 的展示设置触发重拉，函数引用用 ref 读取最新值
  useEffect(() => {
    if (!displaySettingsMountedRef.current) {
      displaySettingsMountedRef.current = true;
      return;
    }

    closePreviewRef.current("displaySettingChange");
    reloadCurrentRangeRef.current();
  }, [fileMaxCount, redactSecrets]);

  /**
   * 从 Rust 拉取自定义分组，用于空状态展示当前分组名称。
   */
  const loadGroups = async () => {
    const groups = await listClipboardGroups();

    setCustomGroups(groups);
  };

  /**
   * 首次挂载时拉取分组名称。
   */
  useMount(() => {
    void loadGroups();
  });

  /**
   * 自定义分组变化后同步刷新空状态文案可用的分组名。
   */
  const handleGroupsUpdated = () => {
    void loadGroups();
  };

  useTauriListen(TAURI_EVENT.CLIPBOARD_GROUPS_UPDATED, handleGroupsUpdated);

  /**
   * 收到剪贴板更新：仅在列表位于顶部时刷新；否则延后到用户回到顶部后再刷新，
   * 避免打断当前浏览位置。
   * 用 ref 读取最新滚动位置，规避闭包陷旧值（事件订阅只挂载一次）。
   */
  const handleClipboardUpdated = (payload: ClipboardUpdatedPayload) => {
    // 剪贴板窗口隐藏（冻结态）期间不立即 reload：只记 pending，避免隐藏期间频繁复制触发反复 IPC + 重渲染。
    if (!clipboardWindowVisibleRef.current) {
      deferredReloadRef.current = true;
      return;
    }

    if (payload.cleanup !== void 0) {
      closePreview("cleanup");
      exitSelectionMode();
      setSelectedId(null);
      deferredReloadRef.current = false;
      if (clipboardStatsState.total !== null) {
        clipboardStatsState.total = Math.max(
          clipboardStatsState.total - payload.cleanup,
          0,
        );
      }
      requestReloadAtTop();
      return;
    }

    if (payload.imported || payload.restored || payload.autoGrouped) {
      closePreview("backupImport");
      exitSelectionMode();
      setSelectedId(null);
      requestReloadAtTop();
      return;
    }

    if (payload.updated) {
      closePreview("itemUpdated");
      reload();
      return;
    }

    if (payload.deduplicated) {
      if (
        !shouldRefreshCurrentGroup(
          clipboardViewState.range,
          clipboardViewState.category,
          clipboardViewState.groupId,
          payload.kind,
        )
      ) {
        return;
      }

      requestReloadAtTop();
      return;
    }

    if (
      !shouldRefreshCurrentGroup(
        clipboardViewState.range,
        clipboardViewState.category,
        clipboardViewState.groupId,
        payload.kind,
      )
    ) {
      return;
    }

    requestReloadAtTop();
  };

  useTauriListen<ClipboardUpdatedPayload>(
    TAURI_EVENT.CLIPBOARD_UPDATED,
    (event) => {
      handleClipboardUpdated(event.payload);
    },
  );

  /**
   * 剪贴板窗口显隐变化：更新可见性镜像；显示时按偏好重置分组与滚动位置。
   * 可见性 ref 供 `handleClipboardUpdated` 判断是否处于冻结态——隐藏期间只记 pending，不立即 reload。
   */
  const handleWindowVisibility = (event: {
    payload: WindowVisibilityPayload;
  }) => {
    const { label, visible } = event.payload;
    if (label !== WINDOW_LABEL.CLIPBOARD) return;

    clipboardWindowVisibleRef.current = visible;
    if (!visible) return;

    const {
      scrollToTopOnOpen,
      selectCategoryOnOpen,
      selectGroupOnOpen,
      selectRangeOnOpen,
    } = settings.clipboard.window;
    const shouldResetSelection =
      selectRangeOnOpen !== WINDOW_OPEN_SELECTION_PRESERVE ||
      selectCategoryOnOpen !== WINDOW_OPEN_SELECTION_PRESERVE ||
      selectGroupOnOpen !== WINDOW_OPEN_SELECTION_PRESERVE;
    if (!scrollToTopOnOpen && !shouldResetSelection) return;

    closePreview("windowOpenReset");
    if (shouldResetSelection) {
      exitSelectionMode();
    }

    if (selectRangeOnOpen !== WINDOW_OPEN_SELECTION_PRESERVE) {
      clipboardViewState.range = selectRangeOnOpen;
    }

    if (selectCategoryOnOpen === WINDOW_OPEN_SELECTION_ALL) {
      clipboardViewState.category = null;
    } else if (selectCategoryOnOpen !== WINDOW_OPEN_SELECTION_PRESERVE) {
      clipboardViewState.category = selectCategoryOnOpen;
    }

    const openGroupId = parseWindowOpenGroupId(selectGroupOnOpen);
    if (selectGroupOnOpen === WINDOW_OPEN_SELECTION_ALL) {
      clipboardViewState.groupId = null;
    } else if (openGroupId) {
      clipboardViewState.groupId = openGroupId;
    }

    if (!scrollToTopOnOpen) return;

    setSelectedId(null);
    virtuosoRef.current?.scrollToIndex({ behavior: "auto", index: 0 });
    consumeDeferredReloadAtTop();
  };

  useTauriListen<WindowVisibilityPayload>(
    TAURI_EVENT.WINDOW_VISIBILITY,
    handleWindowVisibility,
  );

  /**
   * 删除 / 收藏 / 备注命令均不广播 clipboard://updated，故就地改本地镜像，
   * 避免整页 reload 打断滚动与选中态。
   */
  const removeItem = (id: string) => {
    removeItemById(id);
  };

  const patchItem = (id: string, patch: Partial<ClipboardItem>) => {
    patchItemById(id, patch);
  };

  /**
   * 收藏切换后：favorite 分组下取消收藏的条目应即时移出列表，其余分组仅更新标记。
   */
  const handleFavoriteToggled = (id: string, isFavorite: boolean) => {
    if (range === "favorite" && !isFavorite) {
      removeItem(id);
      return;
    }

    patchItem(id, { isFavorite });
  };

  /**
   * 备注保存后同步本地镜像；后端可能因 autoFavorite 设置联动收藏，故一并回填。
   */
  const handleNoteSaved = (
    id: string,
    note: string | null,
    autoFavorited: boolean,
  ) => {
    patchItem(id, autoFavorited ? { isFavorite: true, note } : { note });
  };

  const handleCloseNote = () => {
    setNoteTarget(null);
  };

  /**
   * 打开条目备注编辑框；若该条正在预览，先关闭预览避免窗口层级互相遮挡。
   */
  const handleOpenNote = (item: ClipboardItem, reason: string) => {
    if (previewSession?.itemId === item.id) closePreview(reason);

    setNoteTarget(item);
  };

  /**
   * 右键菜单移动分组后同步本地镜像；当前分组视图下移出其它分组时直接移除。
   */
  const handleMoveToGroup = async (
    item: ClipboardItem,
    nextGroupId: string | null,
  ) => {
    if (previewSession?.itemId === item.id) closePreview("moveToGroup");

    await updateClipboardItemGroup(item.id, nextGroupId);

    if (leavesCurrentGroupView(groupId, nextGroupId)) {
      removeItem(item.id);
      return;
    }

    patchItem(item.id, { groupId: nextGroupId });
  };

  /**
   * 触发图片文字识别；非空结果已由后端自动复制，这里补充结果 toast。
   */
  const handleRecognizeImageText = async (id: string) => {
    const recognized = await recognizeClipboardImageText(id, true);
    if (!recognized.trim()) {
      getMessageApi().info(t("commands:messages.ocrNoTextFound"));
      return;
    }

    getMessageApi().success(t("commands:messages.ocrCopied"));
  };

  /**
   * 读取当前选中项。无显式选中时，优先取当前可视范围第一项。
   */
  function getActiveItem() {
    if (total === 0) return null;

    if (selectedId === null) {
      return getItem(firstVisibleIndex) ?? getItem(0);
    }

    return findItemById(selectedId);
  }

  /**
   * 注册虚拟列表项对应的 DOM 节点，预览打开时用它采集 anchor rect。
   */
  const registerItemElement = (id: string) => {
    return (node: HTMLDivElement | null) => {
      if (node) {
        itemElementMapRef.current.set(id, node);
        return;
      }

      itemElementMapRef.current.delete(id);
    };
  };

  /**
   * 快捷键触发的删除：复用 `deleteClipboardItem` 内置的二次确认弹窗，
   * 仅当用户确认且 Rust 删除成功时才同步本地镜像。
   */
  const handleShortcutDelete = async (id: string) => {
    const target = findItemById(id);

    if (!target || !canDeleteItem(target)) return;

    if (previewSession?.itemId === id) closePreview("delete");

    const deleted = await deleteClipboardItem(
      id,
      target.isFavorite,
      target.isPinned,
    );

    if (!deleted) return;

    setSelectedId(
      getSelectedIdAfterDelete(
        getItem,
        getItemIndexById,
        firstVisibleIndex,
        selectedId,
        id,
      ),
    );
    removeItem(id);
  };

  /**
   * 范围多选（Shift+Click）：优先从已加载缓存提取，缺失或锚点已被淘汰时向 Rust 拉取轻量索引区间。
   */
  const selectRangeToItem = async (
    item: ClipboardItem,
    targetIndex: number,
  ) => {
    const anchorId = clipboardSelectionState.anchorId;
    if (!anchorId) {
      toggleSelectItem(toSelectionEntry(item));
      return;
    }

    const anchorIndex = getItemIndexById(anchorId);
    let entries: ClipboardItemSelectionEntry[] = [];

    if (anchorIndex !== null) {
      const start = Math.min(anchorIndex, targetIndex);
      const end = Math.max(anchorIndex, targetIndex);
      const cached: ClipboardItemSelectionEntry[] = [];
      let allCached = true;

      for (let i = start; i <= end; i += 1) {
        const cachedItem = getItem(i);
        if (!cachedItem) {
          allCached = false;
          break;
        }
        cached.push(toSelectionEntry(cachedItem));
      }

      if (allCached) {
        entries = cached;
      } else {
        entries = await listClipboardItemSelectionEntries({
          ...buildSelectionQuery(
            range,
            groupId,
            effectiveKeyword,
            category,
            sort,
            sourceAppId,
            dateRange,
            hasNoteOnly,
            effectiveSearchRegex,
          ),
          limit: end - start + 1,
          offset: start,
        });
      }
    } else {
      const allEntries = await listClipboardItemSelectionEntries({
        ...buildSelectionQuery(
          range,
          groupId,
          effectiveKeyword,
          category,
          sort,
          sourceAppId,
          dateRange,
          hasNoteOnly,
          effectiveSearchRegex,
        ),
        limit: 0,
        offset: 0,
      });
      const fetchedAnchorIndex = allEntries.findIndex((entry) => {
        return entry.id === anchorId;
      });
      const fetchedTargetIndex = allEntries.findIndex((entry) => {
        return entry.id === item.id;
      });

      if (fetchedAnchorIndex !== -1 && fetchedTargetIndex !== -1) {
        const start = Math.min(fetchedAnchorIndex, fetchedTargetIndex);
        const end = Math.max(fetchedAnchorIndex, fetchedTargetIndex);
        entries = allEntries.slice(start, end + 1);
      } else {
        entries = [toSelectionEntry(item)];
      }
    }

    addSelectedEntries(entries, item.id);
  };

  /**
   * 全选或清空当前过滤下的全部记录。
   */
  const handleToggleSelectAll = async () => {
    const selectedCount = Object.keys(
      clipboardSelectionState.selectedMap,
    ).length;
    if (total > 0 && selectedCount >= total) {
      clearSelectedItems();
      return;
    }

    let entries: ClipboardItemSelectionEntry[] = [];
    let allCached = total > 0;

    if (allCached) {
      for (let i = 0; i < total; i += 1) {
        const cachedItem = getItem(i);
        if (!cachedItem) {
          allCached = false;
          break;
        }
        entries.push(toSelectionEntry(cachedItem));
      }
    }

    if (!allCached) {
      entries = await listClipboardItemSelectionEntries({
        ...buildSelectionQuery(
          range,
          groupId,
          effectiveKeyword,
          category,
          sort,
          sourceAppId,
          dateRange,
          hasNoteOnly,
          effectiveSearchRegex,
        ),
        limit: 0,
        offset: 0,
      });
    }

    setSelectedEntries(entries);
  };

  /**
   * 批量删除当前多选勾选的记录，并同步刷新列表视口。
   */
  const handleBatchDelete = async () => {
    if (clipboardSelectionState.busyAction !== null) return;

    const entries = Object.values(clipboardSelectionState.selectedMap);
    if (entries.length === 0) return;

    clipboardSelectionState.busyAction = "delete";

    try {
      const deletedIds = await deleteClipboardItems(entries, range);
      if (deletedIds.length === 0) return;

      closePreview("batchDelete");
      exitSelectionMode();

      if (selectedId && deletedIds.includes(selectedId)) {
        setSelectedId(null);
      }

      reloadCurrentRange();
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 将指定条目列表（批量动作或内部拖拽）移动到目标自定义分组，并按当前分组视图同步本地状态。
   */
  const applyMoveItemsToGroup = async (
    ids: string[],
    targetGroupId: string | null,
    targetGroupName?: string,
  ) => {
    if (ids.length === 0) return;

    await updateClipboardItemsGroup(ids, targetGroupId, targetGroupName);

    closePreview("batchMoveToGroup");
    if (clipboardSelectionState.active) {
      exitSelectionMode();
    }

    if (leavesCurrentGroupView(groupId, targetGroupId)) {
      if (selectedId && ids.includes(selectedId)) {
        setSelectedId(null);
      }
      reloadCurrentRange();
      return;
    }

    for (const id of ids) {
      patchItem(id, { groupId: targetGroupId });
    }
  };

  /**
   * 批量移动多选勾选记录到指定自定义分组，或传入 `null` 移出分组。
   */
  const handleBatchMoveToGroup = async (
    targetGroupId: string | null,
    targetGroupName: string,
  ) => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.keys(clipboardSelectionState.selectedMap);
    if (ids.length === 0) return;

    clipboardSelectionState.busyAction = "move";

    try {
      await applyMoveItemsToGroup(ids, targetGroupId, targetGroupName);
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 批量将多选勾选记录中的图片与文件保存到本地文件夹（导出后保留多选态，便于继续整理）。
   */
  const handleBatchSaveToLocal = async () => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.keys(clipboardSelectionState.selectedMap);
    if (ids.length === 0) return;

    clipboardSelectionState.busyAction = "export";

    try {
      await saveClipboardItemsToLocal(ids, sort);
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 批量设置多选勾选记录的收藏状态。
   */
  const handleBatchToggleFavorite = async (nextFavorite: boolean) => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.keys(clipboardSelectionState.selectedMap);
    if (ids.length === 0) return;

    clipboardSelectionState.busyAction = "favorite";

    try {
      await setClipboardItemsFavorite(ids, nextFavorite);

      if (range === "favorite" && !nextFavorite) {
        closePreview("batchUnfavorite");
        exitSelectionMode();
        if (selectedId && ids.includes(selectedId)) {
          setSelectedId(null);
        }
        reloadCurrentRange();
        return;
      }

      updateSelectedFavorites(ids, nextFavorite);
      for (const id of ids) {
        patchItem(id, { isFavorite: nextFavorite });
      }
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 批量合并所选纯文本条目并复制或直接粘贴到目标窗口。
   */
  const handleBatchMergeText = async (paste: boolean) => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.keys(clipboardSelectionState.selectedMap);
    if (ids.length === 0) return;

    clipboardSelectionState.busyAction = "merge";
    try {
      const mergedCount = await mergeClipboardItemsText(ids, "\n", paste);
      if (mergedCount === 0) {
        getMessageApi().warning(t("clipboard:selection.noTextSelected"));
        return;
      }

      closePreview(paste ? "batchMergePaste" : "batchMergeCopy");
      exitSelectionMode();
      if (paste) {
        void hideWindow(WINDOW_LABEL.CLIPBOARD);
      } else {
        getMessageApi().success(t("clipboard:quickActions.copySuccess"));
      }
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 批量将勾选条目加入顺序粘贴队列（Paste Stack）。
   */
  const handleBatchEnqueuePasteStack = async () => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.keys(clipboardSelectionState.selectedMap);
    if (ids.length === 0) return;

    clipboardSelectionState.busyAction = "pasteStack";
    try {
      await enqueuePasteStackItems(ids);
      exitSelectionMode();
      getMessageApi().success(
        t("clipboard:pasteStack.addedCount", { count: ids.length }),
      );
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 对比多选的两条非敏感文本差异。
   */
  const handleBatchDiffTexts = async () => {
    if (clipboardSelectionState.busyAction !== null) return;

    const textEntries = Object.values(
      clipboardSelectionState.selectedMap,
    ).filter((entry) => {
      return entry.kind === "text" && !entry.isSensitive;
    });
    if (textEntries.length !== 2) return;

    clipboardSelectionState.busyAction = "diff";
    try {
      const [firstEntry, secondEntry] = textEntries;
      const [firstPayload, secondPayload, firstMeta, secondMeta] =
        await Promise.all([
          getClipboardPreviewPayload(firstEntry.id),
          getClipboardPreviewPayload(secondEntry.id),
          findItemById(firstEntry.id) ?? getClipboardItem(firstEntry.id),
          findItemById(secondEntry.id) ?? getClipboardItem(secondEntry.id),
        ]);
      setDiffModalState({
        left: {
          text: firstPayload?.text ?? firstMeta?.summary ?? "",
          title:
            firstMeta?.note ??
            firstMeta?.displayCreatedAt ??
            firstEntry.id.slice(0, 8),
        },
        right: {
          text: secondPayload?.text ?? secondMeta?.summary ?? "",
          title:
            secondMeta?.note ??
            secondMeta?.displayCreatedAt ??
            secondEntry.id.slice(0, 8),
        },
      });
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 批量将勾选的非敏感纯文本导出为单个 Markdown 或 TXT 文件。
   */
  const handleBatchExportTexts = async (format: TextExportFormat) => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.values(clipboardSelectionState.selectedMap)
      .filter((entry) => {
        return entry.kind === "text" && !entry.isSensitive;
      })
      .map((entry) => entry.id);
    if (ids.length === 0) return;

    clipboardSelectionState.busyAction = "exportTexts";
    try {
      const summary = await exportClipboardItemsTextsToFile(ids, format);
      if (summary) {
        getMessageApi().success(
          t("clipboard:groups.exportTextsSuccess", {
            count: summary.exportedCount,
          }),
        );
      }
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  /**
   * 批量将多选的图片条目垂直或水平拼接为长图。
   */
  const handleBatchStitchImages = async (
    direction: StitchDirection,
    mode: ImageCropMode,
  ) => {
    if (clipboardSelectionState.busyAction !== null) return;

    const ids = Object.values(clipboardSelectionState.selectedMap)
      .filter((entry) => entry.isImage)
      .map((entry) => entry.id);
    if (ids.length < 2) return;

    clipboardSelectionState.busyAction = "stitch";
    try {
      const result = await stitchClipboardImages(ids, direction, mode);
      if (mode === "copy") {
        getMessageApi().success(t("commands:messages.stitchCopied"));
      } else if (mode === "saveAsNew") {
        getMessageApi().success(t("commands:messages.stitchSavedNew"));
      } else if (result.path) {
        getMessageApi().success(t("commands:messages.stitchExported"));
      }
    } finally {
      clipboardSelectionState.busyAction = null;
    }
  };

  const batchDeleteActionRef = useRef<() => Promise<void>>(async () => {});
  const batchDiffTextsActionRef = useRef<() => Promise<void>>(async () => {});
  const batchEnqueuePasteStackActionRef = useRef<() => Promise<void>>(
    async () => {},
  );
  const batchExportTextsActionRef = useRef<
    (format: TextExportFormat) => Promise<void>
  >(async () => {});
  const batchMergeTextActionRef = useRef<(paste: boolean) => Promise<void>>(
    async () => {},
  );
  const batchMoveToGroupActionRef = useRef<
    (groupId: string | null, groupName: string) => Promise<void>
  >(async () => {});
  const batchSaveToLocalActionRef = useRef<() => Promise<void>>(async () => {});
  const batchStitchImagesActionRef = useRef<
    (direction: StitchDirection, mode: ImageCropMode) => Promise<void>
  >(async () => {});
  const batchToggleFavoriteActionRef = useRef<
    (nextFavorite: boolean) => Promise<void>
  >(async () => {});
  const dropItemsToGroupRef = useRef<
    (ids: string[], groupId: string | null, groupName: string) => Promise<void>
  >(async () => {});
  const toggleSelectAllActionRef = useRef<() => Promise<void>>(async () => {});
  batchDeleteActionRef.current = handleBatchDelete;
  batchDiffTextsActionRef.current = handleBatchDiffTexts;
  batchEnqueuePasteStackActionRef.current = handleBatchEnqueuePasteStack;
  batchExportTextsActionRef.current = handleBatchExportTexts;
  batchMergeTextActionRef.current = handleBatchMergeText;
  batchMoveToGroupActionRef.current = handleBatchMoveToGroup;
  batchSaveToLocalActionRef.current = handleBatchSaveToLocal;
  batchStitchImagesActionRef.current = handleBatchStitchImages;
  batchToggleFavoriteActionRef.current = handleBatchToggleFavorite;
  dropItemsToGroupRef.current = applyMoveItemsToGroup;
  toggleSelectAllActionRef.current = handleToggleSelectAll;

  useEffect(() => {
    return registerClipboardSelectionActions({
      onBatchDelete: () => {
        return batchDeleteActionRef.current();
      },
      onBatchDiffTexts: () => {
        return batchDiffTextsActionRef.current();
      },
      onBatchEnqueuePasteStack: () => {
        return batchEnqueuePasteStackActionRef.current();
      },
      onBatchExportTexts: (format) => {
        return batchExportTextsActionRef.current(format);
      },
      onBatchMergeText: (paste) => {
        return batchMergeTextActionRef.current(paste);
      },
      onBatchMoveToGroup: (targetGroupId, targetGroupName) => {
        return batchMoveToGroupActionRef.current(
          targetGroupId,
          targetGroupName,
        );
      },
      onBatchSaveToLocal: () => {
        return batchSaveToLocalActionRef.current();
      },
      onBatchStitchImages: (direction, mode) => {
        return batchStitchImagesActionRef.current(direction, mode);
      },
      onBatchToggleFavorite: (nextFavorite) => {
        return batchToggleFavoriteActionRef.current(nextFavorite);
      },
      onToggleSelectAll: () => {
        return toggleSelectAllActionRef.current();
      },
    });
  }, []);

  const releaseDragPointerCapture = (pointerId: number) => {
    try {
      if (document.documentElement.hasPointerCapture(pointerId)) {
        document.documentElement.releasePointerCapture(pointerId);
      }
    } catch {
      // 忽略元素尚未或已失去 pointer capture 的边界情况。
    }
  };

  const cancelDragGesture = () => {
    const gesture = dragGestureRef.current;
    if (gesture) {
      releaseDragPointerCapture(gesture.pointerId);
      dragGestureRef.current = null;
    }

    cleanupDragListenersRef.current?.();
    cleanupDragListenersRef.current = null;
    endClipboardInternalDrag();
  };

  useUnmount(() => {
    cancelDragGesture();
  });

  /**
   * 快捷键触发的收藏切换：读当前项的 isFavorite 计算下一态，
   * Rust 返回真实状态后走统一的 `handleFavoriteToggled`（favorite 分组内取消会移除）。
   */
  const handleShortcutToggleFavorite = async (id: string) => {
    const current = findItemById(id);

    if (!current) return;

    const next = await toggleClipboardItemFavorite(id, !current.isFavorite);

    handleFavoriteToggled(id, next);
  };

  /**
   * 切换条目置顶态；置顶影响排序，成功后刷新当前范围以继续信任后端顺序。
   */
  const handleTogglePinned = async (id: string) => {
    const current = findItemById(id);

    if (!current) return;

    const next = await toggleClipboardItemPinned(id, !current.isPinned);

    patchItem(id, { isPinned: next });
    reloadCurrentRange();
  };

  /**
   * 按当前条目后端声明的可用动作执行“打开”：链接 / 邮箱 / 定位文件共用 Cmd/Ctrl+O。
   */
  const handleShortcutOpen = async (
    item: ClipboardItem,
    action: ClipboardAction,
  ) => {
    if (previewSession?.itemId === item.id) closePreview("shortcutOpen");

    switch (action) {
      case "openLink":
        await openClipboardItemLink(item.id, false);
        return;
      case "sendEmail":
        await openClipboardItemLink(item.id, true);
        return;
      case "revealInFinder":
      case "revealInExplorer":
        await revealClipboardItem(item.id);
        return;
      default:
        return;
    }
  };

  /**
   * Rust 右键菜单点击事件：携带 `{action, itemId}`。
   * 用 ref 持续指向「当前 render 的派发函数」，规避 `useTauriListen` 只在挂载时
   * 抓一次闭包导致的状态过期（同款做法见 `handleClipboardUpdated`）。
   */
  const handleMenuActionRef = useRef<
    (payload: ClipboardMenuActionPayload) => void
  >(() => {});
  handleMenuActionRef.current = (payload) => {
    const { action, groupId: targetGroupId, itemId } = payload;
    const target = findItemById(itemId);

    if (!target) return;

    switch (action) {
      case "paste":
        closePreview("paste");
        pasteClipboardItem(target.id, false);
        return;
      case "pasteAsPlainText":
      case "pasteAsPath":
        closePreview("pastePlain");
        pasteClipboardItem(target.id, true);
        return;
      case "copy":
        if (previewSession?.itemId === target.id) closePreview("copy");
        writeToClipboard(target.id, false);
        return;
      case "viewImage":
        closePreview("viewImage");
        void openImageViewer(target.id, currentQuery);
        return;
      case "ocrImage":
        if (previewSession?.itemId === target.id) closePreview("ocrImage");
        void handleRecognizeImageText(target.id);
        return;
      case "saveImage":
        if (previewSession?.itemId === target.id) closePreview("saveImage");
        saveClipboardImageToFile(target.id);
        return;
      case "openLink":
        if (previewSession?.itemId === target.id) closePreview("openLink");
        openClipboardItemLink(target.id, false);
        return;
      case "sendEmail":
        if (previewSession?.itemId === target.id) closePreview("sendEmail");
        openClipboardItemLink(target.id, true);
        return;
      case "revealInFinder":
      case "revealInExplorer":
        if (previewSession?.itemId === target.id) closePreview("reveal");
        revealClipboardItem(target.id);
        return;
      case "toggleFavorite":
        handleShortcutToggleFavorite(target.id);
        return;
      case "togglePinned":
        handleTogglePinned(target.id);
        return;
      case "moveToGroup": {
        if (!targetGroupId) return;

        const nextGroupId =
          targetGroupId === UNGROUPED_FILTER_ID ? null : targetGroupId;
        void handleMoveToGroup(target, nextGroupId);
        return;
      }
      case "editNote":
        handleOpenNote(target, "editNote");
        return;
      case "editText":
        closePreview("editText");
        setEditTextTarget(target);
        return;
      case "transformText":
        closePreview("transformText");
        if (!targetGroupId) {
          setEditTextTarget(target);
          return;
        }
        void (async () => {
          const updated = await transformClipboardItemText(
            target.id,
            targetGroupId as TextTransformKind,
          );
          patchItem(updated.id, updated);
          getMessageApi().success(t("clipboard:editText.transformed"));
        })();
        return;
      case "showQrCode":
        closePreview("qrCode");
        setQrModalState({ item: target, mode: "generate" });
        return;
      case "decodeQr":
        closePreview("qrDecode");
        setQrModalState({ item: target, mode: "decode" });
        return;
      case "delete":
        if (!canDeleteItem(target)) return;

        handleShortcutDelete(target.id);
        return;
    }
  };

  const handleMenuActionEvent = (event: { payload: unknown }) => {
    handleMenuActionRef.current(event.payload as ClipboardMenuActionPayload);
  };

  useTauriListen(TAURI_EVENT.CLIPBOARD_MENU_ACTION, handleMenuActionEvent);

  const handleItemMutatedRef = useRef<
    (payload: ClipboardItemMutatedPayload) => void
  >(() => {});
  handleItemMutatedRef.current = (payload) => {
    if (payload.type === "delete") {
      if (previewSession?.itemId === payload.id) closePreview("delete");

      setSelectedId(
        getSelectedIdAfterDelete(
          getItem,
          getItemIndexById,
          firstVisibleIndex,
          selectedId,
          payload.id,
        ),
      );
      removeItem(payload.id);
      return;
    }

    if (payload.isFavorite !== void 0) {
      handleFavoriteToggled(payload.id, payload.isFavorite);
    }

    if (payload.isPinned !== void 0) {
      patchItem(payload.id, { isPinned: payload.isPinned });
      reloadCurrentRange();
    }
  };

  useTauriListen<ClipboardItemMutatedPayload>(
    TAURI_EVENT.CLIPBOARD_ITEM_MUTATED,
    (event) => {
      handleItemMutatedRef.current(event.payload);
    },
  );

  const handleKeyDown = (event: KeyboardEvent) => {
    const eventModifierPressed = isMac ? event.metaKey : event.ctrlKey;

    setIsModifierPressed(eventModifierPressed);

    if (event.key === "Escape") {
      event.preventDefault();
      closeTopEscapeLayer();

      return;
    }

    if (total === 0) return;

    if (event.key === "Enter") {
      if (clipboardViewState.windowPinned) return;

      event.preventDefault();
      if (clipboardSelectionState.active) return;

      const activeItem = getActiveItem();

      if (!activeItem) return;

      closePreview("enterPaste");
      pasteClipboardItem(activeItem.id, eventModifierPressed);

      return;
    }

    if (isSpaceKey(event)) {
      handlePreviewSpaceDown(event);
      return;
    }

    if (
      eventModifierPressed &&
      (event.key === "Backspace" || event.key === "Delete")
    ) {
      event.preventDefault();

      if (clipboardSelectionState.active) {
        void handleBatchDelete();
        return;
      }

      const activeItem = getActiveItem();

      if (!activeItem) return;

      handleShortcutDelete(activeItem.id);

      return;
    }

    if (
      eventModifierPressed &&
      event.key.toLowerCase() === "c" &&
      !shouldUseNativeCopy(event)
    ) {
      event.preventDefault();

      const activeItem = getActiveItem();

      if (!activeItem) return;

      if (previewSession?.itemId === activeItem.id)
        closePreview("shortcutCopy");

      writeToClipboard(activeItem.id, false);

      return;
    }

    if (eventModifierPressed && event.key.toLowerCase() === "o") {
      const activeItem = getActiveItem();

      if (!activeItem) return;

      const openAction = getOpenClipboardAction(activeItem.availableActions);

      if (!openAction) return;

      event.preventDefault();
      void handleShortcutOpen(activeItem, openAction);

      return;
    }

    if (eventModifierPressed && event.key.toLowerCase() === "d") {
      event.preventDefault();

      const activeItem = getActiveItem();

      if (!activeItem) return;

      handleShortcutToggleFavorite(activeItem.id);

      return;
    }

    if (eventModifierPressed && event.key.toLowerCase() === "t") {
      event.preventDefault();

      const activeItem = getActiveItem();

      if (!activeItem) return;

      handleTogglePinned(activeItem.id);

      return;
    }

    if (eventModifierPressed && event.key.toLowerCase() === "m") {
      event.preventDefault();

      const activeItem = getActiveItem();

      if (!activeItem) return;

      handleOpenNote(activeItem, "shortcutNote");

      return;
    }

    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;

    event.preventDefault();

    const next = getNextKeyboardTarget(event);

    if (!next) return;

    setSelectedId(next.item.id);
    virtuosoRef.current?.scrollIntoView({
      behavior: "smooth",
      index: viewMode === "grid" ? Math.floor(next.index / 2) : next.index,
    });

    handleKeyboardPreviewMove(next.item);
  };

  useKeyboardEvent("keydown", handleKeyDown);

  const handleKeyUp = (event: KeyboardEvent) => {
    const eventModifierPressed = isMac ? event.metaKey : event.ctrlKey;

    setIsModifierPressed(eventModifierPressed);
  };

  useKeyboardEvent("keyup", handleKeyUp);

  const handleScrollingChange = (scrolling: boolean) => {
    isScrollingRef.current = scrolling;
    if (scrolling) {
      closeHoverPreviewForScroll();
    }
  };

  const handleRangeChanged = ({
    endIndex,
    startIndex,
  }: {
    startIndex: number;
    endIndex: number;
  }) => {
    if (viewMode === "grid") {
      const itemStart = startIndex * 2;
      const itemEnd = Math.min(total - 1, endIndex * 2 + 1);
      setFirstVisibleIndex(itemStart);
      closeHoverPreviewForScroll();
      if (itemStart <= itemEnd) {
        loadRange(itemStart, itemEnd);
      }
      return;
    }

    setFirstVisibleIndex(startIndex);

    closeHoverPreviewForScroll();
    loadRange(startIndex, endIndex);
  };

  const handleAtTopStateChange = (atTop: boolean) => {
    isAtTopRef.current = atTop;

    if (!atTop) return;

    consumeDeferredReloadAtTop();
  };

  /**
   * 自动刷新请求只在顶部执行；离开顶部时保留 pending，等待回顶后消费。
   */
  function requestReloadAtTop() {
    if (!isAtTopRef.current) {
      deferredReloadRef.current = true;
      return;
    }

    deferredReloadRef.current = false;
    reload();
  }

  /**
   * 消费已有 pending；用于窗口回顶偏好或用户手动回到顶部后的补刷。
   */
  function consumeDeferredReloadAtTop() {
    if (!deferredReloadRef.current) return;

    requestReloadAtTop();
  }

  const modals = (
    <>
      <NoteModal
        item={noteTarget}
        onClose={handleCloseNote}
        onSaved={handleNoteSaved}
      />

      <EditTextModal
        item={editTextTarget}
        onClose={() => {
          setEditTextTarget(null);
        }}
        onSaved={(updated) => {
          patchItem(updated.id, updated);
        }}
      />

      <QrCodeModal
        item={qrModalState.item}
        mode={qrModalState.mode}
        onClose={() => {
          setQrModalState({ item: null, mode: null });
        }}
      />

      <TrashModal
        onCancel={() => {
          clipboardViewState.trashModalOpen = false;
        }}
        open={trashModalOpen}
      />

      <TextDiffModal
        left={diffModalState.left}
        onClose={() => {
          setDiffModalState({ left: null, right: null });
        }}
        right={diffModalState.right}
      />
    </>
  );

  const hasAnyActiveFilter =
    Boolean(keyword.trim()) ||
    category !== null ||
    groupId !== null ||
    sourceAppId !== null ||
    dateRange !== null ||
    hasNoteOnly ||
    sortOverride !== null ||
    searchRegex ||
    range === "favorite";

  if (isInvalidRegex) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 bg-ant-layout px-6 text-center"
        data-tauri-drag-region
      >
        <div className="flex size-12 items-center justify-center rounded-3 border border-ant-warning-border bg-ant-warning-bg text-ant-warning">
          <i aria-hidden="true" className="i-lucide:regex text-xl!" />
        </div>
        <p className="m-0 max-w-60 text-ant-secondary text-xs leading-relaxed">
          {t("empty.invalidRegex")}
        </p>
        <Button
          className="rounded-full px-3.5"
          onClick={resetAllClipboardFilters}
          size="small"
          type="default"
        >
          {t("empty.resetFilters")}
        </Button>
        {modals}
      </div>
    );
  }

  if (loading && !loadedInitial) {
    return (
      <div className="flex flex-1 items-center justify-center bg-ant-layout">
        <Spin />
        {modals}
      </div>
    );
  }

  if (loadedInitial && total === 0) {
    const description = getEmptyDescription(
      t,
      effectiveKeyword,
      range,
      category,
      groupId,
      currentGroupName,
      sourceAppId,
    );

    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 bg-ant-layout px-6 text-center"
        data-tauri-drag-region
      >
        <div className="flex size-12 items-center justify-center rounded-3 border border-ant-border-secondary bg-ant-container text-ant-tertiary shadow-2xs">
          <i
            aria-hidden="true"
            className={cn(
              "text-xl!",
              hasAnyActiveFilter
                ? "i-lucide:search-x"
                : "i-lucide:clipboard-list",
            )}
          />
        </div>
        <p className="m-0 max-w-60 text-ant-secondary text-xs leading-relaxed">
          {description}
        </p>
        {hasAnyActiveFilter ? (
          <Button
            className="rounded-full px-3.5"
            onClick={resetAllClipboardFilters}
            size="small"
            type="default"
          >
            {t("empty.resetFilters")}
          </Button>
        ) : null}
        {modals}
      </div>
    );
  }

  return (
    <div
      className="relative flex-1 overflow-hidden bg-ant-layout"
      onPointerLeave={handlePreviewAreaPointerLeave}
      role="listbox"
    >
      <VirtuosoScroller>{renderVirtuoso}</VirtuosoScroller>

      {modals}

      {drag.active ? (
        <div
          className="pointer-events-none fixed z-50 flex max-w-60 items-center gap-1.5 rounded-2 border border-ant-primary bg-ant-elevated px-2.5 py-1.5 text-ant-text text-xs shadow-lg"
          style={resolveDragBadgeStyle(drag.x, drag.y)}
        >
          <i
            aria-hidden="true"
            className="i-lucide:folder-input shrink-0 text-ant-primary text-sm"
          />
          <span className="truncate">
            {drag.hoveredGroupName
              ? t("drag.dropToGroup", {
                  count: drag.count,
                  group: drag.hoveredGroupName,
                })
              : t("drag.moveHint", { count: drag.count })}
          </span>
        </div>
      ) : null}
    </div>
  );

  function renderVirtuoso(props: VirtuosoScrollerChildrenProps) {
    const { scrollerRef } = props;
    const isGrid = viewMode === "grid";
    const rowCount = isGrid ? Math.ceil(total / 2) : total;
    const stickyRows = isGrid ? Math.floor(topItemCount / 2) : topItemCount;

    return (
      <Virtuoso
        atTopStateChange={handleAtTopStateChange}
        components={VIRTUOSO_COMPONENTS}
        computeItemKey={isGrid ? computeGridRowKey : computeItemKey}
        defaultItemHeight={
          isGrid ? (compactMode ? 104 : 132) : compactMode ? 76 : 112
        }
        increaseViewportBy={VIRTUOSO_INCREASE_VIEWPORT}
        isScrolling={handleScrollingChange}
        itemContent={isGrid ? renderGridRowContent : renderItemContent}
        rangeChanged={handleRangeChanged}
        ref={virtuosoRef}
        scrollerRef={scrollerRef}
        topItemCount={stickyRows}
        totalCount={rowCount}
      />
    );
  }

  function renderGridRowContent(rowIndex: number) {
    const leftIndex = rowIndex * 2;
    const rightIndex = leftIndex + 1;

    return (
      <div
        className={cn("grid grid-cols-2 gap-2 px-2.5 pb-2", {
          "pt-1.5": rowIndex === 0,
        })}
      >
        {renderItemContent(leftIndex)}
        {rightIndex < total ? renderItemContent(rightIndex) : null}
      </div>
    );
  }

  function renderItemContent(index: number) {
    const item = getItem(index);
    if (!item) return renderPlaceholderItem(index);

    const handlePointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
      if (clipboardSelectionState.active || isScrollingRef.current) return;

      handleItemPointerEnter(item, event);
    };

    const handlePointerLeave = () => {
      handleItemPointerLeave();
    };

    const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
      if (clipboardSelectionState.active || isScrollingRef.current) return;

      handleItemPointerMove(item, event);
    };

    const relativeIndex = index - firstVisibleIndex;
    const hintKey =
      relativeIndex >= 0 && relativeIndex < 10
        ? KEY_HINTS[relativeIndex]
        : void 0;

    const handleQuickPaste = () => {
      closePreview("quickPaste");
      pasteClipboardItem(item.id, false);
    };

    const handleOpenLink = () => {
      closePreview("openLink");
      openClipboardItemLink(item.id, item.subKind === "email");
    };

    const handleEditNote = () => {
      handleOpenNote(item, "editNote");
    };

    const handleQuickAction = async (action: ItemAction) => {
      if (action === "delete" && !canDeleteItem(item)) return;

      switch (action) {
        case "paste":
          closePreview("quickPaste");
          await pasteClipboardItem(item.id, false);
          return;
        case "pastePlain":
          closePreview("quickPastePlain");
          await pasteClipboardItem(item.id, true);
          return;
        case "pastePath":
          closePreview("quickPastePath");
          await pasteClipboardItem(item.id, true);
          return;
        case "copy":
          if (previewSession?.itemId === item.id) closePreview("quickCopy");
          await writeToClipboard(item.id, false);
          return;
        case "copyPlain":
          if (previewSession?.itemId === item.id) {
            closePreview("quickCopyPlain");
          }
          await writeToClipboard(item.id, true);
          return;
        case "openLink":
          if (previewSession?.itemId === item.id) {
            closePreview("quickOpenLink");
          }
          await openClipboardItemLink(item.id, false);
          return;
        case "sendEmail":
          if (previewSession?.itemId === item.id) {
            closePreview("quickSendEmail");
          }
          await openClipboardItemLink(item.id, true);
          return;
        case "reveal":
          if (previewSession?.itemId === item.id) closePreview("quickReveal");
          await revealClipboardItem(item.id);
          return;
        case "note":
          handleEditNote();
          return;
        case "pinItem":
          await handleTogglePinned(item.id);
          return;
        case "star":
          await handleShortcutToggleFavorite(item.id);
          return;
        case "delete":
          await handleShortcutDelete(item.id);
          return;
        case "viewImage":
          closePreview("viewImage");
          await openImageViewer(item.id, currentQuery);
          return;
        case "ocrImage":
          await handleRecognizeImageText(item.id);
          return;
      }
    };

    const handleToggleCheck = (event: ReactMouseEvent<HTMLElement>) => {
      closePreview("multiSelect");
      setSelectedId(item.id);

      if (!clipboardSelectionState.active) {
        enterSelectionMode();
        toggleSelectItem(toSelectionEntry(item));
        return;
      }

      if (event.shiftKey) {
        void selectRangeToItem(item, index);
        return;
      }

      toggleSelectItem(toSelectionEntry(item));
    };

    const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        if (event.button !== 1 || clipboardSelectionState.active) return;

        event.preventDefault();

        if (middleClick === "singleClickPaste") {
          setSelectedId(item.id);
          closePreview("middleClickPaste");
          pasteClipboardItem(item.id, false);
          return;
        }

        if (middleClick === "singleClickPastePlain") {
          setSelectedId(item.id);
          closePreview("middleClickPastePlain");
          pasteClipboardItem(item.id, true);
          return;
        }

        if (middleClick === "singleClickCopy") {
          setSelectedId(item.id);
          closePreview("middleClickCopy");
          writeToClipboard(item.id, false);
          return;
        }

        if (middleClick === "singleClickCopyPlain") {
          setSelectedId(item.id);
          closePreview("middleClickCopyPlain");
          writeToClipboard(item.id, true);
        }

        return;
      }

      const eventModifierPressed = isMac ? event.metaKey : event.ctrlKey;
      if (eventModifierPressed) {
        event.preventDefault();
        closePreview("ctrlSelect");
        if (!clipboardSelectionState.active) {
          enterSelectionMode();
        }
        toggleSelectItem(toSelectionEntry(item));
        setSelectedId(item.id);
        return;
      }

      if (clipboardSelectionState.active) {
        event.preventDefault();
        setSelectedId(item.id);

        if (event.shiftKey) {
          void selectRangeToItem(item, index);
        }
        return;
      }

      setSelectedId(item.id);

      if (autoPaste === "singleClickPaste") {
        closePreview("singleClickPaste");
        pasteClipboardItem(item.id, false);
        return;
      }

      if (autoPaste === "singleClickCopy") {
        closePreview("singleClickCopy");
        writeToClipboard(item.id, false);
      }
    };

    const handleAuxClick = (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 1) return;

      event.preventDefault();
    };

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }

      if (shouldIgnoreDragTarget(event.target)) return;

      const inSelectionMode = clipboardSelectionState.active;
      if (
        !inSelectionMode &&
        (autoPaste === "singleClickPaste" || autoPaste === "singleClickCopy")
      ) {
        return;
      }

      cancelDragGesture();

      const itemIds =
        inSelectionMode && clipboardSelectionState.selectedMap[item.id]
          ? Object.keys(clipboardSelectionState.selectedMap)
          : [item.id];
      const gesture: PointerDragGesture = {
        active: false,
        canDragOut: true,
        itemIds,
        label: item.summary ?? typeFallbackLabel(t, item),
        pointerId: event.pointerId,
        primaryItemId: item.id,
        startX: event.clientX,
        startY: event.clientY,
        toggleOnClickEntry: inSelectionMode ? toSelectionEntry(item) : null,
      };
      dragGestureRef.current = gesture;

      const launchOsDragOut = (current: PointerDragGesture) => {
        if (current.itemIds.length > 1) {
          void startDragClipboardItems(current.itemIds);
          return;
        }

        void startDragClipboardItem(current.primaryItemId);
      };

      const handleWindowPointerMove = (moveEvent: PointerEvent) => {
        const current = dragGestureRef.current;
        if (!current || moveEvent.pointerId !== current.pointerId) return;

        if ((moveEvent.buttons & 1) === 0) {
          cancelDragGesture();
          return;
        }

        if (!current.active) {
          const distance = Math.hypot(
            moveEvent.clientX - current.startX,
            moveEvent.clientY - current.startY,
          );
          if (distance < INTERNAL_DRAG_THRESHOLD_PX) return;

          closePreview("drag");
          window.getSelection()?.removeAllRanges();

          if (current.canDragOut && !hasVisibleCustomGroupsRef.current) {
            cancelDragGesture();
            launchOsDragOut(current);
            return;
          }

          current.active = true;
          try {
            document.documentElement.setPointerCapture(current.pointerId);
          } catch {
            // 忽略不支持隐式 pointer capture 的情况，window 监听仍可继续工作。
          }
          startClipboardInternalDrag({
            itemIds: current.itemIds,
            label: current.label,
            x: moveEvent.clientX,
            y: moveEvent.clientY,
          });
        }

        if (
          current.canDragOut &&
          isNearWindowEdge(moveEvent.clientX, moveEvent.clientY)
        ) {
          cancelDragGesture();
          launchOsDragOut(current);
          return;
        }

        const hit = findDropTargetAtPoint(moveEvent.clientX, moveEvent.clientY);
        updateClipboardInternalDrag(
          moveEvent.clientX,
          moveEvent.clientY,
          hit.groupId,
          hit.groupName,
          hit.moreTrigger,
        );
      };

      const handleWindowPointerUp = (upEvent: PointerEvent) => {
        const current = dragGestureRef.current;
        if (!current || upEvent.pointerId !== current.pointerId) return;

        if (!current.active) {
          const entryToToggle = current.toggleOnClickEntry;
          cancelDragGesture();
          if (entryToToggle) {
            toggleSelectItem(entryToToggle);
          }
          return;
        }

        const hit = findDropTargetAtPoint(upEvent.clientX, upEvent.clientY);
        const targetGroupId = hit.groupId ?? clipboardDragState.hoveredGroupId;
        const targetGroupName =
          hit.groupName ?? clipboardDragState.hoveredGroupName ?? "";
        const idsToMove = [...current.itemIds];

        cancelDragGesture();

        if (targetGroupId) {
          const nextGroupId =
            targetGroupId === UNGROUPED_FILTER_ID ? null : targetGroupId;
          void dropItemsToGroupRef.current(
            idsToMove,
            nextGroupId,
            targetGroupName,
          );
        }
      };

      const handleWindowPointerCancel = () => {
        cancelDragGesture();
      };

      window.addEventListener("pointermove", handleWindowPointerMove);
      window.addEventListener("pointerup", handleWindowPointerUp);
      window.addEventListener("pointercancel", handleWindowPointerCancel);
      window.addEventListener("blur", handleWindowPointerCancel);

      cleanupDragListenersRef.current = () => {
        window.removeEventListener("pointermove", handleWindowPointerMove);
        window.removeEventListener("pointerup", handleWindowPointerUp);
        window.removeEventListener("pointercancel", handleWindowPointerCancel);
        window.removeEventListener("blur", handleWindowPointerCancel);
      };
    };

    const handleDoubleClick = () => {
      if (clipboardSelectionState.active) return;

      if (autoPaste === "doubleClickPaste") {
        closePreview("doubleClickPaste");
        pasteClipboardItem(item.id, false);
        return;
      }

      if (autoPaste === "doubleClickCopy") {
        closePreview("doubleClickCopy");
        writeToClipboard(item.id, false);
      }
    };

    const availableActions = getAllowedClipboardActions(
      item.availableActions,
      item,
      canDeleteItem,
    );
    const visibleQuickActions = getAllowedItemActions(
      quickActions,
      item,
      canDeleteItem,
    );
    const groupRecord =
      groupId === null && item.groupId
        ? customGroupMap.get(item.groupId)
        : void 0;
    const handleViewImage = isViewableImageItem(item)
      ? () => {
          closePreview("viewImage");
          void openImageViewer(item.id, currentQuery);
        }
      : void 0;

    return (
      <div
        className={
          viewMode === "grid"
            ? "min-w-0"
            : cn("px-2.5", index === 0 ? "pt-1.5" : "pt-2")
        }
      >
        <ClipboardCard
          availableActions={availableActions}
          compact={compactMode}
          gridMode={viewMode === "grid"}
          groupRecord={groupRecord}
          hintKey={selection.active ? void 0 : hintKey}
          isChecked={Boolean(selection.selectedMap[item.id])}
          isLinkActive={isModifierPressed}
          isSelected={
            selectedId === null
              ? index === firstVisibleIndex
              : item.id === selectedId
          }
          item={item}
          onAuxClick={handleAuxClick}
          onDoubleClick={handleDoubleClick}
          onMouseDown={handleMouseDown}
          onOpenLink={handleOpenLink}
          onPointerDown={handlePointerDown}
          onPointerEnter={handlePointerEnter}
          onPointerLeave={handlePointerLeave}
          onPointerMove={handlePointerMove}
          onQuickAction={handleQuickAction}
          onQuickPaste={hintKey ? handleQuickPaste : void 0}
          onToggleCheck={handleToggleCheck}
          onViewImage={handleViewImage}
          quickActionLabels={quickActionLabels}
          quickActions={visibleQuickActions}
          rootRef={registerItemElement(item.id)}
          selectionMode={selection.active}
          showOriginalOnHover={showOriginalPreview}
        />
      </div>
    );
  }

  function renderPlaceholderItem(index: number) {
    return (
      <div
        aria-hidden="true"
        className={
          viewMode === "grid"
            ? "min-w-0"
            : cn("px-2.5", index === 0 ? "pt-1.5" : "pt-2")
        }
      >
        <div className="min-h-24 rounded-2.5 border border-ant-border-secondary bg-ant-container p-2.5 shadow-xs">
          <div className="flex items-center gap-1 text-ant-secondary text-xs">
            <span className="size-4 rounded-1 bg-ant-fill-secondary" />
            <span className="h-3 w-16 rounded-1 bg-ant-fill-secondary" />
          </div>
          <div className="mt-3 flex flex-col gap-2">
            <span className="h-3 w-9/12 rounded-1 bg-ant-fill-secondary" />
            <span className="h-3 w-6/12 rounded-1 bg-ant-fill-secondary" />
          </div>
        </div>
      </div>
    );
  }

  /**
   * 根据方向键计算下一项。
   */
  function getNextKeyboardTarget(event: KeyboardEvent) {
    const nextIndex = getNextKeyboardIndex(
      getItemIndexById,
      firstVisibleIndex,
      selectedId,
      total,
      event.key,
    );
    const item = getItem(nextIndex);
    if (!item) {
      loadRange(nextIndex, nextIndex);
      return null;
    }

    return { index: nextIndex, item };
  }

  /**
   * 判断当前条目是否允许删除：收藏 / 置顶条目分别受各自保护开关约束。
   */
  function canDeleteItem(item: ClipboardItem) {
    if (item.isPinned && !deletePinnedItems) return false;

    if (!item.isFavorite) return true;

    if (!deleteFavoriteItems) return false;

    if (!deleteFavoriteItemsOnlyInFavoriteGroup) return true;

    return range === "favorite";
  }

  /**
   * ESC 按拖拽、预览、多选、来源应用、分组、分类、窗口的顺序逐层退出。
   */
  function closeTopEscapeLayer() {
    if (dragGestureRef.current || clipboardDragState.active) {
      cancelDragGesture();
      return;
    }

    if (previewSession !== null) {
      closePreview("escape");
      return;
    }

    if (clipboardSelectionState.active) {
      exitSelectionMode();
      return;
    }

    if (clipboardViewState.sourceAppId !== null) {
      clipboardViewState.sourceAppId = null;
      return;
    }

    if (clipboardViewState.groupId !== null) {
      clipboardViewState.groupId = null;
      return;
    }

    if (clipboardViewState.category !== null) {
      clipboardViewState.category = null;
      return;
    }

    if (
      clipboardViewState.dateRange !== null ||
      clipboardViewState.hasNoteOnly ||
      clipboardViewState.sortOverride !== null ||
      clipboardViewState.searchRegex
    ) {
      clipboardViewState.dateRange = null;
      clipboardViewState.hasNoteOnly = false;
      clipboardViewState.sortOverride = null;
      clipboardViewState.searchRegex = false;
      return;
    }

    void hideWindow(WINDOW_LABEL.CLIPBOARD);
  }
};

/**
 * 生成空列表文案，按搜索词、来源应用、范围、分类和自定义分组组合出具体提示。
 */
function getEmptyDescription(
  t: TFunction<["clipboard", "commands"]>,
  keyword: string,
  range: ClipboardRange,
  category: ClipboardKind | null,
  groupId: string | null,
  groupName: string | null,
  sourceAppId: string | null,
) {
  const isSearching = keyword.length > 0;
  const isFavorite = range === "favorite";
  const hasGroup = groupId !== null;
  const categoryLabel = category ? t(`empty.categories.${category}`) : "";
  const groupLabel = groupName ?? t("empty.groupFallback");

  if (isSearching) {
    return getSearchingEmptyDescription(
      t,
      keyword,
      isFavorite,
      hasGroup,
      groupLabel,
      categoryLabel,
    );
  }

  if (sourceAppId && !hasGroup && !isFavorite && !category) {
    return t("empty.sourceApp");
  }

  if (hasGroup) {
    if (isFavorite && category) {
      return t("empty.groupFavoriteCategory", {
        category: categoryLabel,
        group: groupLabel,
      });
    }

    if (isFavorite) {
      return t("empty.groupFavorites", { group: groupLabel });
    }

    if (category) {
      return t("empty.groupCategory", {
        category: categoryLabel,
        group: groupLabel,
      });
    }

    return t("empty.group", { group: groupLabel });
  }

  if (isFavorite && category) {
    return t("empty.favoriteCategory", { category: categoryLabel });
  }

  if (category) {
    return t("empty.category", { category: categoryLabel });
  }

  return t(isFavorite ? "empty.favorites" : "empty.history");
}

/**
 * 生成搜索空状态文案，覆盖范围 / 分类 / 分组三种过滤维度。
 */
function getSearchingEmptyDescription(
  t: TFunction<["clipboard", "commands"]>,
  keyword: string,
  isFavorite: boolean,
  hasGroup: boolean,
  groupLabel: string,
  categoryLabel: string,
) {
  const hasCategory = categoryLabel.length > 0;

  if (hasGroup) {
    if (isFavorite && hasCategory) {
      return t("empty.searchGroupFavoriteCategory", {
        category: categoryLabel,
        group: groupLabel,
        keyword,
      });
    }

    if (isFavorite) {
      return t("empty.searchGroupFavorites", {
        group: groupLabel,
        keyword,
      });
    }

    if (hasCategory) {
      return t("empty.searchGroupCategory", {
        category: categoryLabel,
        group: groupLabel,
        keyword,
      });
    }

    return t("empty.searchGroup", { group: groupLabel, keyword });
  }

  if (isFavorite && hasCategory) {
    return t("empty.searchFavoriteCategory", {
      category: categoryLabel,
      keyword,
    });
  }

  if (isFavorite) {
    return t("empty.searchFavorites", { keyword });
  }

  if (hasCategory) {
    return t("empty.searchCategory", { category: categoryLabel, keyword });
  }

  return t("empty.searchHistory", { keyword });
}

/**
 * 从当前已加载分组列表中取出选中分组名称；找不到时交给文案层兜底。
 */
function getCurrentGroupName(
  groups: ClipboardGroupRecord[],
  groupId: string | null,
  t: TFunction<["clipboard", "commands"]>,
) {
  if (!groupId) return null;
  if (groupId === UNGROUPED_FILTER_ID) return t("groups.ungrouped");

  const current = groups.find((record) => {
    return record.id === groupId;
  });

  return current?.name ?? null;
}

/**
 * 判断条目的新分组归属是否会导致它离开当前激活的分组视图。
 */
function leavesCurrentGroupView(
  currentViewGroupId: string | null,
  nextItemGroupId: string | null,
) {
  if (currentViewGroupId === null) return false;
  if (currentViewGroupId === UNGROUPED_FILTER_ID) {
    return nextItemGroupId !== null;
  }

  return currentViewGroupId !== nextItemGroupId;
}

/**
 * 判断条目是否支持在独立图片查看器中打开大图预览。
 */
function isViewableImageItem(item: ClipboardItem) {
  return item.kind === "image" || item.filesPreviewKind === "imagePreview";
}

/**
 * 根据方向键和当前选中 id 计算下一项索引。
 */
function getNextKeyboardIndex(
  getItemIndexById: (id: string) => number | null,
  firstVisibleIndex: number,
  selectedId: string | null,
  total: number,
  key: string,
) {
  const selectedIndex =
    selectedId === null ? null : getItemIndexById(selectedId);
  const currentIndex = selectedIndex ?? firstVisibleIndex;

  if (key === "ArrowUp") {
    return Math.max(0, currentIndex - 1);
  }

  return Math.min(total - 1, currentIndex + 1);
}

/**
 * 按条目保护规则过滤右键菜单动作，避免受保护项出现删除入口。
 */
function getAllowedClipboardActions(
  actions: ClipboardAction[] | undefined,
  item: ClipboardItem,
  canDeleteItem: (item: ClipboardItem) => boolean,
) {
  if (canDeleteItem(item)) return actions;

  return actions?.filter((action) => {
    return action !== "delete";
  });
}

/**
 * 从后端声明的右键动作中取出可由 Cmd/Ctrl+O 触发的“打开”动作。
 */
function getOpenClipboardAction(actions: ClipboardAction[] | undefined) {
  const openActions: ClipboardAction[] = [
    "openLink",
    "sendEmail",
    "revealInFinder",
    "revealInExplorer",
  ];

  return actions?.find((action) => {
    return openActions.includes(action);
  });
}

/**
 * 按条目保护规则过滤悬停快捷动作，避免受保护项出现删除按钮。
 */
function getAllowedItemActions(
  actions: readonly ItemAction[],
  item: ClipboardItem,
  canDeleteItem: (item: ClipboardItem) => boolean,
) {
  if (canDeleteItem(item)) return [...actions];

  return actions.filter((action) => {
    return action !== "delete";
  });
}

/**
 * 删除当前 active 项后优先选后一项；删除末尾时回退到前一项。
 * 右键删除非 active 项时保留当前显式选中，避免意外跳选。
 */
function getSelectedIdAfterDelete(
  getItem: (index: number) => ClipboardItem | null,
  getItemIndexById: (id: string) => number | null,
  activeFallbackIndex: number,
  selectedId: string | null,
  deletedId: string,
) {
  const deletedIndex = getItemIndexById(deletedId);
  if (deletedIndex === null) return selectedId;

  const activeId =
    selectedId ?? getItem(activeFallbackIndex)?.id ?? getItem(0)?.id ?? null;

  if (activeId !== deletedId) return selectedId;

  const nextItem = getItem(deletedIndex + 1) ?? getItem(deletedIndex - 1);

  return nextItem?.id ?? null;
}

/**
 * 判断 Cmd/Ctrl+C 是否应交给浏览器原生复制，避免覆盖输入框或文本选区复制。
 */
function shouldUseNativeCopy(event: KeyboardEvent) {
  const target = event.target;
  if (target instanceof HTMLElement) {
    const tagName = target.tagName.toLowerCase();
    if (target.isContentEditable) return true;
    if (tagName === "input" || tagName === "textarea") return true;
  }

  const selection = window.getSelection();

  return Boolean(selection && !selection.isCollapsed);
}

const computeItemKey = (index: number, item?: ClipboardItem) => {
  return item?.id ?? `placeholder-${index}`;
};

const computeGridRowKey = (rowIndex: number) => {
  return `grid-row-${rowIndex}`;
};

/**
 * Virtuoso 的置顶项会 sticky 覆盖滚动内容；这里补实底色避免下方条目透出。
 */
const TopItemList: FC<TopItemListProps> = (props) => {
  const { children, style } = props;

  return (
    <div className="relative z-10 bg-ant-layout" style={style}>
      {children}
    </div>
  );
};

const VIRTUOSO_COMPONENTS = { TopItemList };

/**
 * 统计当前已加载页开头连续置顶条目数，供 Virtuoso sticky top items 使用。
 */
function countLeadingPinnedItems(
  getItem: (index: number) => ClipboardItem | null,
) {
  let count = 0;

  while (true) {
    const item = getItem(count);
    if (!item?.isPinned) break;

    count += 1;
  }

  return count;
}

/**
 * 判断普通剪贴板更新是否会出现在当前分组列表中。
 */
function shouldRefreshCurrentGroup(
  range: ClipboardRange,
  category: ClipboardKind | null,
  groupId: string | null,
  kind?: ClipboardKind,
) {
  if (groupId && groupId !== UNGROUPED_FILTER_ID) return false;
  if (range === "favorite") return false;
  if (!category) return true;
  if (kind === void 0) return false;

  return category === kind;
}

/**
 * 判断按下点是否位于交互子控件内，避免点击复选框或快捷按钮时误启动卡片拖拽。
 */
function shouldIgnoreDragTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;

  return Boolean(target.closest("button, a, input, textarea"));
}

/**
 * 判断指针是否接近窗口边缘，用于从内部拖拽自然交接给 OS 级 drag-out。
 */
function isNearWindowEdge(x: number, y: number) {
  return (
    x <= WINDOW_EDGE_THRESHOLD_PX ||
    x >= window.innerWidth - WINDOW_EDGE_THRESHOLD_PX ||
    y <= WINDOW_EDGE_THRESHOLD_PX ||
    y >= window.innerHeight - WINDOW_EDGE_THRESHOLD_PX
  );
}

/**
 * 在指针坐标处检索可投放的自定义分组目标或“更多分组”按钮。
 */
function findDropTargetAtPoint(x: number, y: number) {
  const elements = document.elementsFromPoint(x, y);
  let groupId: string | null = null;
  let groupName: string | null = null;
  let moreTrigger = false;

  for (const element of elements) {
    if (!(element instanceof HTMLElement)) continue;

    if (!groupId && element.dataset.groupDropId) {
      groupId = element.dataset.groupDropId;
      groupName = element.dataset.groupDropName ?? null;
    }

    if (element.dataset.groupMoreTrigger === "true") {
      moreTrigger = true;
    }
  }

  return { groupId, groupName, moreTrigger };
}

/**
 * 计算拖拽随行悬浮徽标的定位，防止贴近右侧或底部时溢出视口。
 */
function resolveDragBadgeStyle(x: number, y: number) {
  const maxLeft = Math.max(8, window.innerWidth - 220);
  const maxTop = Math.max(8, window.innerHeight - 40);

  return {
    left: Math.min(x + 12, maxLeft),
    top: Math.min(y + 12, maxTop),
  };
}

/**
 * 生成未设摘要条目的默认拖拽标签。
 */
function typeFallbackLabel(
  t: TFunction<["clipboard", "commands"]>,
  item: ClipboardItem,
) {
  const typeKey = item.subKind ?? item.kind;
  return t(`types.${typeKey}`);
}

/**
 * 提取列表项的多选轻量元信息。
 */
function toSelectionEntry(item: ClipboardItem): ClipboardItemSelectionEntry {
  return {
    id: item.id,
    isFavorite: item.isFavorite,
    isImage: item.kind === "image" || item.filesPreviewKind === "imagePreview",
    isPinned: item.isPinned,
    isSensitive: item.isSensitive,
    kind: item.kind,
  };
}

/**
 * 组装与列表展示保持一致的轻量多选查询条件。
 */
function buildSelectionQuery(
  range: ClipboardRange,
  groupId: string | null,
  keyword: string,
  category: ClipboardKind | null,
  sort: ClipboardItemSort,
  sourceAppId: string | null,
  dateRange: ClipboardDateRange | null,
  hasNoteOnly: boolean,
  searchRegex = false,
): ClipboardItemQuery {
  const isUngrouped = groupId === UNGROUPED_FILTER_ID;

  return {
    dateRange: dateRange ?? void 0,
    favorite: range === "favorite" ? true : void 0,
    groupId: groupId && !isUngrouped ? groupId : void 0,
    hasNote: hasNoteOnly ? true : void 0,
    keyword,
    kind: category ?? void 0,
    regex: searchRegex && keyword.trim() ? true : void 0,
    sort,
    sourceAppId: sourceAppId ?? void 0,
    ungroupedOnly: isUngrouped ? true : void 0,
  };
}

export default List;
