import { useMount } from "ahooks";
import { Badge } from "antd";
import type { TFunction } from "i18next";
import type {
  Dispatch,
  FC,
  MouseEvent,
  RefObject,
  SetStateAction,
} from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import {
  countTrashedClipboardItems,
  createClipboardGroup,
  deleteClipboardGroup,
  exportClipboardGroupTextsToFile,
  listClipboardGroups,
  openPreferenceWithHighlight,
  saveClipboardGroupToLocal,
  setClipboardWindowPinned,
  showWindow,
  updateClipboardGroup,
} from "@/commands";
import ClipboardGroupIcon from "@/components/ClipboardGroupIcon";
import ClipboardGroupModal from "@/components/ClipboardGroupModal";
import Dropdown, { type DropdownMenuItems } from "@/components/Dropdown";
import KeyHint from "@/components/KeyHint";
import KlipKitLogo from "@/components/KlipKitLogo";
import Tooltip from "@/components/Tooltip";
import { TAURI_EVENT } from "@/constants/events";
import { WINDOW_LABEL } from "@/constants/windows";
import { useKeyboardEvent } from "@/hooks/useKeyboardEvent";
import { useTauriListen } from "@/hooks/useTauriListen";
import { clipboardDragState } from "@/stores/clipboardDrag";
import {
  clipboardViewState,
  UNGROUPED_FILTER_ID,
} from "@/stores/clipboardView";
import type {
  ClipboardCategory,
  ClipboardGroupIcon as ClipboardGroupIconValue,
  ClipboardGroupInput,
  ClipboardGroupRecord,
  ClipboardRange,
  TextExportFormat,
} from "@/types/clipboard";
import { cn } from "@/utils/cn";
import { getMessageApi, getModalApi } from "@/utils/feedback";

type GroupModalMode = "create" | "edit";
type MoreMenuAction = "manageGroups" | "newGroup";
type GroupMenuAction =
  | "delete"
  | "edit"
  | "exportTextsMd"
  | "exportTextsTxt"
  | "hide"
  | "saveToLocal";
type MoreMenuGroupKey = `group:${string}`;

interface RangeGroupOption {
  labelKey: string;
  value: ClipboardRange;
  icon: ClipboardGroupIconValue;
}

interface CategoryGroupOption {
  labelKey: string;
  value: ClipboardCategory;
  icon: ClipboardGroupIconValue;
}

interface OverflowGroupMenuLabelProps {
  dropHovered?: boolean;
  menuItems: DropdownMenuItems;
  onContext: (record: ClipboardGroupRecord) => void;
  onMenuClick: (info: { key: string }) => void;
  record: ClipboardGroupRecord;
}

interface GroupSeparatorProps {
  separatorRef?: RefObject<HTMLSpanElement | null>;
}

const RANGE_GROUP_OPTIONS: RangeGroupOption[] = [
  { icon: "i-lucide:layers", labelKey: "groups.all", value: "all" },
  {
    icon: "i-lucide:bookmark",
    labelKey: "groups.favorite",
    value: "favorite",
  },
];

const CATEGORY_GROUP_OPTIONS: CategoryGroupOption[] = [
  { icon: "i-lucide:align-left", labelKey: "groups.text", value: "text" },
  { icon: "i-lucide:image", labelKey: "groups.image", value: "image" },
  {
    icon: "i-lucide:folder-open",
    labelKey: "groups.files",
    value: "files",
  },
];

const GROUP_MENU_ACTION = {
  DELETE: "delete",
  EDIT: "edit",
  EXPORT_TEXTS_MD: "exportTextsMd",
  EXPORT_TEXTS_TXT: "exportTextsTxt",
  HIDE: "hide",
  SAVE_TO_LOCAL: "saveToLocal",
} as const satisfies Record<string, GroupMenuAction>;

const MORE_MENU_ACTION = {
  MANAGE_GROUPS: "manageGroups",
  NEW_GROUP: "newGroup",
} as const satisfies Record<string, MoreMenuAction>;

const CUSTOM_GROUPS_SETTING_ID = "organizing.customGroups";

const GROUP_BUTTON_BASE_CLASS =
  "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-2.5 border-0 bg-transparent p-0 transition-colors";
const GROUP_ICON_BUTTON_CLASS = GROUP_BUTTON_BASE_CLASS;
const GROUP_BUTTON_SIZE = 32;
const GROUP_BUTTON_GAP = 4;
const GROUP_SEPARATOR_MARGIN = 4;

/**
 * 左侧窄轨分组导航栏：顶部品牌标志、内置筛选分类、自定义分组、底部回收站与偏好设置入口。
 */
const Group: FC = () => {
  const { t } = useTranslation(["clipboard", "common"]);
  const { category, groupId, range, windowPinned } =
    useSnapshot(clipboardViewState);
  const drag = useSnapshot(clipboardDragState);

  const [customGroups, setCustomGroups] = useState<ClipboardGroupRecord[]>([]);
  const [trashCount, setTrashCount] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<GroupModalMode>("create");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [openedMoreByDrag, setOpenedMoreByDrag] = useState(false);
  const [visibleCustomGroupCount, setVisibleCustomGroupCount] = useState(
    Number.POSITIVE_INFINITY,
  );
  const [editingGroup, setEditingGroup] = useState<ClipboardGroupRecord | null>(
    null,
  );
  const toolbarRef = useRef<HTMLDivElement>(null);
  const customGroupAnchorRef = useRef<HTMLSpanElement>(null);
  const contextGroupRef = useRef<ClipboardGroupRecord | null>(null);
  const deleteGroupRef = useRef<ClipboardGroupRecord | null>(null);
  const savingGroupRef = useRef(false);
  const moreHoverTimerRef = useRef<number | null>(null);
  const refreshTimerRef = useRef<number | null>(null);

  const hasCustomGroups = customGroups.length > 0;
  const visibleCustomGroups = customGroups.filter((record) => {
    return !record.isHidden;
  });
  const inlineCustomGroups = visibleCustomGroups.slice(
    0,
    visibleCustomGroupCount,
  );
  const overflowCustomGroups = visibleCustomGroups.slice(
    visibleCustomGroupCount,
  );

  /**
   * 从 Rust 拉取自定义分组。
   */
  const loadGroups = async () => {
    const groups = await listClipboardGroups();

    setCustomGroups(groups);
    scheduleVisibleCustomGroupCountUpdate(
      toolbarRef,
      customGroupAnchorRef,
      setVisibleCustomGroupCount,
      groups.filter((record) => {
        return !record.isHidden;
      }).length,
    );
    ensureSelectedGroupStillExists(groups);
  };

  /**
   * 首次挂载时拉取分组与回收站数量。
   */
  const loadTrashCount = async () => {
    try {
      const next = await countTrashedClipboardItems();
      setTrashCount(next);
    } catch {
      // 错误提示与日志已由 commands 层统一收口。
    }
  };

  useMount(() => {
    void loadGroups();
    void loadTrashCount();
  });

  /**
   * 其他窗口或命令修改分组后刷新本地列表。
   */
  const handleGroupsUpdated = () => {
    void loadGroups();
    void loadTrashCount();
  };

  useTauriListen(TAURI_EVENT.CLIPBOARD_GROUPS_UPDATED, handleGroupsUpdated);

  useTauriListen(TAURI_EVENT.CLIPBOARD_UPDATED, () => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }

    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void loadGroups();
      void loadTrashCount();
    }, 120);
  });

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, []);

  /**
   * 容器尺寸变化或首次新增/删空自定义分组（影响「未分组」按钮显隐）时重新测量溢出状态。
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: hasCustomGroups 变化会增减「未分组」按钮从而改变自定义分组可用宽度
  useEffect(() => {
    const toolbar = toolbarRef.current;
    const customAnchor = customGroupAnchorRef.current;
    if (!toolbar || !customAnchor) return;

    const updateVisibleCustomGroupCount = () => {
      commitVisibleCustomGroupCount(
        toolbar,
        customAnchor,
        setVisibleCustomGroupCount,
        visibleCustomGroups.length,
      );
    };

    const observer = new ResizeObserver(updateVisibleCustomGroupCount);
    observer.observe(toolbar);
    updateVisibleCustomGroupCount();

    return () => {
      observer.disconnect();
    };
  }, [hasCustomGroups, visibleCustomGroups.length]);

  useEffect(() => {
    if (moreHoverTimerRef.current !== null) {
      window.clearTimeout(moreHoverTimerRef.current);
      moreHoverTimerRef.current = null;
    }

    if (!drag.active) {
      if (openedMoreByDrag) {
        setMoreMenuOpen(false);
        setOpenedMoreByDrag(false);
      }
      return;
    }

    if (
      !drag.hoveredMoreTrigger ||
      moreMenuOpen ||
      overflowCustomGroups.length === 0
    ) {
      return;
    }

    moreHoverTimerRef.current = window.setTimeout(() => {
      moreHoverTimerRef.current = null;
      setMoreMenuOpen(true);
      setOpenedMoreByDrag(true);
    }, 250);

    return () => {
      if (moreHoverTimerRef.current !== null) {
        window.clearTimeout(moreHoverTimerRef.current);
        moreHoverTimerRef.current = null;
      }
    };
  }, [
    drag.active,
    drag.hoveredMoreTrigger,
    moreMenuOpen,
    openedMoreByDrag,
    overflowCustomGroups.length,
  ]);

  /**
   * 切换范围；范围必须始终保留一个选中项。
   */
  const selectRange = (value: ClipboardRange) => {
    clipboardViewState.range = value;
  };

  /**
   * 切换分类；再次点击当前分类时取消。
   */
  const toggleCategory = (value: ClipboardCategory) => {
    clipboardViewState.category =
      clipboardViewState.category === value ? null : value;
  };

  /**
   * 切换到自定义分组；再次点击当前分组时取消。
   */
  const toggleCustomGroup = (id: string) => {
    clipboardViewState.groupId = clipboardViewState.groupId === id ? null : id;
  };

  /**
   * 点击分组按钮时根据 data 属性切换筛选。
   */
  const handleGroupClick = (event: MouseEvent<HTMLButtonElement>) => {
    const type = event.currentTarget.dataset.type;
    const value = event.currentTarget.dataset.value;
    const nextGroupId = event.currentTarget.dataset.groupId;

    if (nextGroupId) {
      toggleCustomGroup(nextGroupId);
      return;
    }

    if (type === "range" && isRangeGroup(value)) {
      selectRange(value);
      return;
    }

    if (type === "category" && isCategoryGroup(value)) {
      toggleCategory(value);
    }
  };

  /**
   * 记录右键菜单所属分组。
   */
  const handleCustomGroupContextMenu = (
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    const nextGroupId = event.currentTarget.dataset.groupId;
    if (!nextGroupId) return;

    contextGroupRef.current =
      customGroups.find((record) => {
        return record.id === nextGroupId;
      }) ?? null;
  };

  /**
   * 处理分组栏快捷键：Cmd/Ctrl+Q 切换范围，左右键切分类，Tab / Shift+Tab 仅在可见自定义分组间循环。
   */
  const handleKeyDown = (event: KeyboardEvent) => {
    const eventModifierPressed = event.metaKey || event.ctrlKey;

    if (eventModifierPressed && event.key.toLowerCase() === "q") {
      event.preventDefault();
      toggleRange();

      return;
    }

    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !shouldUseNativeHorizontalNavigation(event)
    ) {
      event.preventDefault();
      selectAdjacentCategory(event.key === "ArrowLeft" ? -1 : 1);

      return;
    }

    if (event.key !== "Tab") return;

    event.preventDefault();

    const nextGroupId = selectAdjacentCustomGroup(
      visibleCustomGroups,
      groupId,
      event.shiftKey,
    );

    if (!nextGroupId) return;

    toggleCustomGroup(nextGroupId);
  };

  useKeyboardEvent("keydown", handleKeyDown);

  /**
   * 在全部 / 收藏范围之间循环切换，不影响分类与自定义分组筛选。
   */
  const toggleRange = () => {
    clipboardViewState.range =
      clipboardViewState.range === "all" ? "favorite" : "all";
  };

  /**
   * 按方向键在固定分类序列内循环；未选分类时从方向对应的端点进入。
   */
  const selectAdjacentCategory = (direction: -1 | 1) => {
    const options = CATEGORY_GROUP_OPTIONS.map((option) => {
      return option.value;
    });
    const currentCategory = clipboardViewState.category;
    const current = currentCategory ? options.indexOf(currentCategory) : -1;
    const startIndex = direction === 1 ? -1 : options.length;
    const nextIndex =
      (current === -1 ? startIndex + direction : current + direction) %
      options.length;
    const normalizedIndex = (nextIndex + options.length) % options.length;

    clipboardViewState.category = options[normalizedIndex];
  };

  /**
   * 打开新增分组弹框。
   */
  const openCreateModal = () => {
    setModalMode("create");
    setEditingGroup(null);
    setModalOpen(true);
  };

  /**
   * 打开编辑分组弹框。
   */
  const openEditModal = (record: ClipboardGroupRecord) => {
    setModalMode("edit");
    setEditingGroup(record);
    setModalOpen(true);
  };

  /**
   * 关闭新增 / 编辑分组弹框。
   */
  const closeModal = () => {
    setModalOpen(false);
    setEditingGroup(null);
  };

  /**
   * 保存分组弹框内容。
   */
  const handleModalSubmit = async (input: ClipboardGroupInput) => {
    if (modalMode === "create") {
      await createClipboardGroup(input);
      closeModal();
      return;
    }

    if (!editingGroup) return;

    await updateClipboardGroup(editingGroup.id, input);
    closeModal();
  };

  /**
   * 将指定分组内的图片和文件记录导出到用户选择的本地目录。
   */
  const exportGroupToLocal = async (record: ClipboardGroupRecord) => {
    if (savingGroupRef.current) return;

    savingGroupRef.current = true;

    try {
      await saveClipboardGroupToLocal(record.id);
    } catch {
      // 错误提示与日志已由 commands 层统一处理，此处吞掉以免产生未捕获 Promise 异常。
    } finally {
      savingGroupRef.current = false;
    }
  };

  /**
   * 将指定分组内的文本条目批量导出为 Markdown 或纯文本汇总文件。
   */
  const exportGroupTexts = async (
    record: ClipboardGroupRecord,
    format: TextExportFormat,
  ) => {
    if (savingGroupRef.current) return;

    savingGroupRef.current = true;

    try {
      const summary = await exportClipboardGroupTextsToFile(
        format,
        record.id,
        record.name,
      );
      if (!summary) return;
      if (summary.exportedCount === 0) {
        getMessageApi().info(t("clipboard:groups.exportTextsEmpty"));
        return;
      }

      getMessageApi().success(
        t("clipboard:groups.exportTextsSuccess", {
          count: summary.exportedCount,
        }),
      );
    } catch {
      // 错误提示与日志已由 commands 层统一处理，此处吞掉以免产生未捕获 Promise 异常。
    } finally {
      savingGroupRef.current = false;
    }
  };

  /**
   * 执行自定义分组右键菜单动作。
   */
  const handleGroupMenuClick = (info: { key: string }) => {
    const record = contextGroupRef.current;
    if (!record) return;

    const action = parseGroupMenuAction(info.key);
    if (!action) return;

    if (action === GROUP_MENU_ACTION.EDIT) {
      openEditModal(record);
      return;
    }

    if (action === GROUP_MENU_ACTION.HIDE) {
      void updateClipboardGroup(record.id, {
        icon: record.icon,
        isHidden: true,
        name: record.name,
      });
      return;
    }

    if (action === GROUP_MENU_ACTION.SAVE_TO_LOCAL) {
      void exportGroupToLocal(record);
      return;
    }

    if (action === GROUP_MENU_ACTION.EXPORT_TEXTS_MD) {
      void exportGroupTexts(record, "markdown");
      return;
    }

    if (action === GROUP_MENU_ACTION.EXPORT_TEXTS_TXT) {
      void exportGroupTexts(record, "plainText");
      return;
    }

    if (action === GROUP_MENU_ACTION.DELETE) {
      requestDeleteGroup(record);
    }
  };

  /**
   * 打开回收站或偏好设置。
   */
  const handleOpenTrash = () => {
    clipboardViewState.trashModalOpen = true;
  };

  const handleOpenPreference = () => {
    void showWindow(WINDOW_LABEL.PREFERENCE);
  };

  /**
   * 执行新增分组动作。
   */
  const handleCreateGroupAction = () => {
    openCreateModal();
  };

  /**
   * 打开偏好设置并定位到自定义分组管理项。
   */
  const openGroupPreference = async () => {
    await openPreferenceWithHighlight(CUSTOM_GROUPS_SETTING_ID);
  };

  /**
   * 执行更多菜单动作：新增 / 管理分组，或切换到溢出的自定义分组。
   */
  const handleMoreMenuOpenChange = (nextOpen: boolean) => {
    setMoreMenuOpen(nextOpen);
    if (!nextOpen) {
      setOpenedMoreByDrag(false);
    }
  };

  const handleMoreMenuClick = async (info: { key: string }) => {
    const action = parseMoreMenuAction(info.key);
    if (action === MORE_MENU_ACTION.NEW_GROUP) {
      setMoreMenuOpen(false);
      handleCreateGroupAction();
      return;
    }

    if (action === MORE_MENU_ACTION.MANAGE_GROUPS) {
      setMoreMenuOpen(false);
      await openGroupPreference();
      return;
    }

    const id = parseMoreMenuGroupId(info.key);
    if (!id) return;

    setMoreMenuOpen(false);
    toggleCustomGroup(id);
  };

  /**
   * 弹出删除确认框。
   */
  const requestDeleteGroup = (record: ClipboardGroupRecord) => {
    deleteGroupRef.current = record;

    getModalApi().confirm({
      centered: true,
      content: (
        <span className="text-ant-secondary text-sm">
          {t("clipboard:groups.deleteConfirmDescription", {
            group: record.name,
          })}
        </span>
      ),
      okButtonProps: { danger: true },
      okText: t("common:actions.delete"),
      onOk: confirmDeleteGroup,
      title: t("clipboard:groups.delete"),
    });
  };

  /**
   * 确认删除当前待删除分组。
   */
  const confirmDeleteGroup = async () => {
    const record = deleteGroupRef.current;
    if (!record) return;

    await deleteClipboardGroup(record.id);

    if (clipboardViewState.groupId === record.id) {
      clipboardViewState.groupId = null;
    }

    deleteGroupRef.current = null;
  };

  const groupMenuItems = buildGroupActionMenuItems(t);
  const createMenuItems = buildCreateMenuItems(t);

  /**
   * 记录溢出菜单中右键菜单所属分组。
   */
  const handleOverflowGroupContext = (record: ClipboardGroupRecord) => {
    contextGroupRef.current = record;
  };

  const moreMenuItems = buildMoreMenuItems(
    overflowCustomGroups,
    groupMenuItems,
    handleGroupMenuClick,
    handleOverflowGroupContext,
    drag.active ? drag.hoveredGroupId : null,
    t,
  );
  const moreMenuSelectedKeys = groupId ? [buildMoreMenuGroupKey(groupId)] : [];
  const moreButtonSelected = overflowCustomGroups.some((record) => {
    return record.id === groupId;
  });

  /**
   * 渲染溢出分组菜单按钮。
   */
  const renderMoreButton = () => {
    if (overflowCustomGroups.length === 0) return null;
    const moreDropActive = drag.active && drag.hoveredMoreTrigger;

    return (
      <Dropdown
        menu={{
          items: moreMenuItems,
          onClick: handleMoreMenuClick,
          selectedKeys: moreMenuSelectedKeys,
        }}
        onOpenChange={handleMoreMenuOpenChange}
        open={moreMenuOpen}
        placement="topRight"
        tooltip={
          drag.active
            ? false
            : { placement: "right", title: t("clipboard:groups.more") }
        }
        trigger={["click"]}
      >
        <button
          className={cn(GROUP_BUTTON_BASE_CLASS, {
            "bg-ant-primary text-ant-light-solid":
              moreDropActive && !moreButtonSelected,
            "bg-ant-primary-bg text-ant-primary":
              moreButtonSelected && !moreDropActive,
            "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text":
              !moreButtonSelected && !moreDropActive,
          })}
          data-group-more-trigger="true"
          type="button"
        >
          <KeyHint hintKey="N" onKeyPress={handleCreateGroupAction}>
            <i aria-hidden className="i-lucide:more-horizontal text-sm!" />
          </KeyHint>
        </button>
      </Dropdown>
    );
  };

  /**
   * 渲染独立新增按钮；存在溢出菜单时由菜单内新增入口承接。
   */
  const renderCreateButton = () => {
    if (overflowCustomGroups.length > 0) return null;

    return (
      <Dropdown
        menu={{
          items: createMenuItems,
          onClick: handleMoreMenuClick,
        }}
        placement="topRight"
        tooltip={{ placement: "right", title: t("clipboard:groups.add") }}
        trigger={["contextMenu"]}
      >
        <button
          className={cn(
            GROUP_BUTTON_BASE_CLASS,
            "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text",
          )}
          onClick={handleCreateGroupAction}
          type="button"
        >
          <KeyHint hintKey="N" onKeyPress={handleCreateGroupAction}>
            <i aria-hidden className="i-lucide:folder-plus text-sm!" />
          </KeyHint>
        </button>
      </Dropdown>
    );
  };

  /**
   * 渲染范围按钮。
   */
  const renderRangeButton = ({ labelKey, value, icon }: RangeGroupOption) => {
    const selected = range === value;
    const nextRange =
      range === "all" ? "favorite" : range === "favorite" ? "all" : void 0;
    const showShortcutHint = nextRange === value;

    return renderFilterButton({
      icon,
      label: t(`clipboard:${labelKey}`),
      selected,
      showShortcutHint,
      type: "range",
      value,
    });
  };

  /**
   * 渲染分类按钮。
   */
  const renderCategoryButton = ({
    labelKey,
    value,
    icon,
  }: CategoryGroupOption) => {
    const selected = category === value;

    return renderFilterButton({
      icon,
      label: t(`clipboard:${labelKey}`),
      selected,
      type: "category",
      value,
    });
  };

  /**
   * 渲染单个筛选按钮。
   */
  const renderFilterButton = (options: {
    icon: ClipboardGroupIconValue;
    label: string;
    selected: boolean;
    showShortcutHint?: boolean;
    type: "category" | "range";
    value: ClipboardCategory | ClipboardRange;
  }) => {
    const { icon, label, selected, showShortcutHint, type, value } = options;

    return (
      <Tooltip key={`${type}:${value}`} placement="right" title={label}>
        <button
          className={cn(GROUP_ICON_BUTTON_CLASS, {
            "bg-ant-primary text-ant-light-solid shadow-xs":
              selected && type === "range",
            "bg-ant-primary-bg text-ant-primary ring-1 ring-ant-primary/35 ring-inset":
              selected && type === "category",
            "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text":
              !selected,
          })}
          data-type={type}
          data-value={value}
          onClick={handleGroupClick}
          type="button"
        >
          {showShortcutHint ? (
            <KeyHint hintKey="Q">
              <ClipboardGroupIcon
                icon={icon}
                inheritColor
                selected={selected}
              />
            </KeyHint>
          ) : (
            <ClipboardGroupIcon icon={icon} inheritColor selected={selected} />
          )}
        </button>
      </Tooltip>
    );
  };

  const handleTogglePinned = async () => {
    const next = !windowPinned;

    await setClipboardWindowPinned(next);
    clipboardViewState.windowPinned = next;
  };

  return (
    <>
      <aside
        className="flex h-full w-13 shrink-0 flex-col items-center border-ant-border-secondary border-r bg-ant-container py-2.5"
        data-tauri-drag-region
      >
        <div
          className="mb-1.5 flex size-8 shrink-0 items-center justify-center"
          data-tauri-drag-region
        >
          <Tooltip placement="right" title="KlipKit">
            <div className="flex items-center justify-center">
              <KlipKitLogo size={26} />
            </div>
          </Tooltip>
        </div>

        <div
          className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-hidden"
          data-tauri-drag-region
          ref={toolbarRef}
        >
          {RANGE_GROUP_OPTIONS.map(renderRangeButton)}
          <GroupSeparator />
          {CATEGORY_GROUP_OPTIONS.map(renderCategoryButton)}
          {hasCustomGroups ? (
            <Tooltip
              placement="right"
              title={drag.active ? false : t("clipboard:groups.ungrouped")}
            >
              <button
                aria-label={t("clipboard:groups.ungrouped")}
                className={cn(GROUP_ICON_BUTTON_CLASS, {
                  "bg-ant-primary-bg text-ant-primary ring-1 ring-ant-primary/35 ring-inset":
                    groupId === UNGROUPED_FILTER_ID &&
                    !(
                      drag.active && drag.hoveredGroupId === UNGROUPED_FILTER_ID
                    ),
                  "border border-ant-primary border-dashed bg-ant-primary-bg text-ant-primary":
                    drag.active &&
                    drag.hoveredGroupId !== UNGROUPED_FILTER_ID &&
                    groupId !== UNGROUPED_FILTER_ID,
                  "scale-105 bg-ant-primary text-ant-light-solid shadow-sm":
                    drag.active && drag.hoveredGroupId === UNGROUPED_FILTER_ID,
                  "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text":
                    groupId !== UNGROUPED_FILTER_ID && !drag.active,
                })}
                data-group-drop-id={UNGROUPED_FILTER_ID}
                data-group-drop-name={t("clipboard:groups.ungrouped")}
                data-group-id={UNGROUPED_FILTER_ID}
                onClick={handleGroupClick}
                type="button"
              >
                <ClipboardGroupIcon
                  icon="i-lucide:inbox"
                  inheritColor
                  selected={
                    groupId === UNGROUPED_FILTER_ID ||
                    (drag.active && drag.hoveredGroupId === UNGROUPED_FILTER_ID)
                  }
                />
              </button>
            </Tooltip>
          ) : null}
          <GroupSeparator separatorRef={customGroupAnchorRef} />

          {inlineCustomGroups.length > 0 && (
            <div className="flex min-h-0 w-full shrink-0 flex-col items-center gap-1 overflow-hidden">
              {inlineCustomGroups.map((record) => {
                const selected = groupId === record.id;
                const isDropTarget = drag.active;
                const isDropHovered =
                  drag.active && drag.hoveredGroupId === record.id;

                return (
                  <Dropdown
                    key={record.id}
                    menu={{
                      items: groupMenuItems,
                      onClick: handleGroupMenuClick,
                    }}
                    placement="bottomLeft"
                    tooltip={
                      drag.active
                        ? false
                        : {
                            placement: "right",
                            title: `${record.name} (${record.itemCount})`,
                          }
                    }
                    trigger={["contextMenu"]}
                  >
                    <button
                      className={cn(GROUP_ICON_BUTTON_CLASS, {
                        "bg-ant-primary-bg text-ant-primary ring-1 ring-ant-primary/35 ring-inset":
                          selected && !isDropHovered,
                        "border border-ant-primary border-dashed bg-ant-primary-bg text-ant-primary":
                          isDropTarget && !isDropHovered && !selected,
                        "scale-105 bg-ant-primary text-ant-light-solid shadow-sm":
                          isDropHovered,
                        "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text":
                          !selected && !isDropTarget,
                      })}
                      data-group-drop-id={record.id}
                      data-group-drop-name={record.name}
                      data-group-id={record.id}
                      onClick={handleGroupClick}
                      onContextMenu={handleCustomGroupContextMenu}
                      type="button"
                    >
                      <ClipboardGroupIcon
                        icon={record.icon}
                        inheritColor
                        selected={selected || isDropHovered}
                      />
                    </button>
                  </Dropdown>
                );
              })}
            </div>
          )}

          {renderMoreButton()}
          {renderCreateButton()}
        </div>

        <div className="mt-1 flex w-full shrink-0 flex-col items-center gap-1 border-ant-border-secondary border-t pt-2">
          <Tooltip
            placement="right"
            title={t(
              windowPinned ? "clipboard:header.unpin" : "clipboard:header.pin",
            )}
          >
            <button
              aria-label={t(
                windowPinned
                  ? "clipboard:header.unpin"
                  : "clipboard:header.pin",
              )}
              aria-pressed={windowPinned}
              className={cn(GROUP_BUTTON_BASE_CLASS, {
                "bg-ant-primary text-ant-light-solid shadow-xs": windowPinned,
                "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text":
                  !windowPinned,
              })}
              onClick={handleTogglePinned}
              type="button"
            >
              <KeyHint
                hintKey="P"
                iconName={windowPinned ? "i-lucide:pin-off" : "i-lucide:pin"}
                onKeyPress={handleTogglePinned}
              />
            </button>
          </Tooltip>

          <Tooltip placement="right" title={t("clipboard:footer.trash")}>
            <Badge
              count={trashCount}
              offset={[-4, 4]}
              overflowCount={99}
              size="small"
            >
              <button
                aria-label={t("clipboard:footer.trash")}
                className={cn(
                  GROUP_BUTTON_BASE_CLASS,
                  "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text",
                )}
                onClick={handleOpenTrash}
                type="button"
              >
                <i
                  aria-hidden
                  className="i-lucide:archive-restore text-base!"
                />
              </button>
            </Badge>
          </Tooltip>

          <Tooltip
            placement="right"
            title={t("clipboard:header.openPreference")}
          >
            <button
              aria-label={t("clipboard:header.openPreference")}
              className={cn(
                GROUP_BUTTON_BASE_CLASS,
                "text-ant-secondary hover:bg-ant-fill-tertiary hover:text-ant-text",
              )}
              onClick={handleOpenPreference}
              type="button"
            >
              <KeyHint
                hintKey=","
                iconName="i-lucide:settings-2"
                onKeyPress={handleOpenPreference}
              />
            </button>
          </Tooltip>
        </div>
      </aside>

      <ClipboardGroupModal
        group={editingGroup}
        mode={modalMode}
        onCancel={closeModal}
        onSubmit={handleModalSubmit}
        open={modalOpen}
      />
    </>
  );
};

/**
 * 分隔范围、分类、自定义分组三段。
 */
const GroupSeparator: FC<GroupSeparatorProps> = (props) => {
  const { separatorRef } = props;

  return (
    <span
      aria-hidden
      className="my-1 h-px w-6 shrink-0 bg-ant-split"
      ref={separatorRef}
    />
  );
};

/**
 * 溢出菜单里的分组行：左键选择分组，右键打开同一套分组管理菜单。
 */
const OverflowGroupMenuLabel: FC<OverflowGroupMenuLabelProps> = (props) => {
  const {
    dropHovered = false,
    menuItems,
    onContext,
    onMenuClick,
    record,
  } = props;

  const handleContextMenu = () => {
    onContext(record);
  };

  return (
    <Dropdown
      menu={{
        items: menuItems,
        onClick: onMenuClick,
      }}
      trigger={["contextMenu"]}
    >
      <span
        className={cn(
          "flex min-w-32 items-center gap-2 rounded-1 px-1 py-0.5",
          {
            "bg-ant-primary-bg text-ant-primary": dropHovered,
          },
        )}
        data-group-drop-id={record.id}
        data-group-drop-name={record.name}
        onContextMenu={handleContextMenu}
        role="menuitem"
        tabIndex={-1}
      >
        <ClipboardGroupIcon icon={record.icon} inheritColor />
        <span className="flex-1 truncate">{record.name}</span>
        <span className="text-ant-tertiary text-xs tabular-nums">
          {record.itemCount}
        </span>
      </span>
    </Dropdown>
  );
};

/**
 * 下一帧提交可见自定义分组数量；分组数据更新后等待 DOM 渲染完成再测量。
 */
function scheduleVisibleCustomGroupCountUpdate(
  toolbarRef: RefObject<HTMLDivElement | null>,
  customAnchorRef: RefObject<HTMLSpanElement | null>,
  setVisibleCustomGroupCount: Dispatch<SetStateAction<number>>,
  groupCount: number,
) {
  requestAnimationFrame(() => {
    commitVisibleCustomGroupCount(
      toolbarRef.current,
      customAnchorRef.current,
      setVisibleCustomGroupCount,
      groupCount,
    );
  });
}

/**
 * 根据自定义分组栏可用宽度写入可见分组数量。
 */
function commitVisibleCustomGroupCount(
  toolbar: HTMLDivElement | null,
  customAnchor: HTMLSpanElement | null,
  setVisibleCustomGroupCount: Dispatch<SetStateAction<number>>,
  groupCount: number,
) {
  const rawCapacity =
    toolbar && customAnchor
      ? computeCustomGroupCapacity(toolbar, customAnchor)
      : groupCount;
  const visibleCount = Math.min(groupCount, rawCapacity);

  setVisibleCustomGroupCount((current) => {
    if (current === visibleCount) return current;

    return visibleCount;
  });
}

/**
 * 按纵向分组栏剩余高度计算自定义分组可显示数量。
 */
function computeCustomGroupCapacity(
  toolbar: HTMLDivElement,
  customAnchor: HTMLSpanElement,
) {
  const toolbarRect = toolbar.getBoundingClientRect();
  const customRect = customAnchor.getBoundingClientRect();
  const customStart =
    customRect.bottom -
    toolbarRect.top +
    GROUP_SEPARATOR_MARGIN +
    GROUP_BUTTON_GAP;
  const actionSlotHeight = GROUP_BUTTON_GAP + GROUP_BUTTON_SIZE;
  const availableHeight = Math.max(
    0,
    toolbar.clientHeight - customStart - actionSlotHeight,
  );

  return Math.max(
    0,
    Math.floor(
      (availableHeight + GROUP_BUTTON_GAP) /
        (GROUP_BUTTON_SIZE + GROUP_BUTTON_GAP),
    ),
  );
}

/**
 * 构建自定义分组右键菜单；内联分组和溢出菜单分组共用这一份定义。
 */
function buildGroupActionMenuItems(
  t: TFunction<["clipboard", "common"]>,
): DropdownMenuItems {
  return [
    {
      icon: "i-lucide:pencil",
      key: GROUP_MENU_ACTION.EDIT,
      label: t("clipboard:groups.edit"),
    },
    {
      icon: "i-lucide:eye-off",
      key: GROUP_MENU_ACTION.HIDE,
      label: t("clipboard:groups.hide"),
    },
    {
      icon: "i-lucide:download",
      key: GROUP_MENU_ACTION.SAVE_TO_LOCAL,
      label: t("clipboard:groups.saveToLocal"),
    },
    {
      icon: "i-lucide:file-text",
      key: GROUP_MENU_ACTION.EXPORT_TEXTS_MD,
      label: t("clipboard:groups.exportTextsMd"),
    },
    {
      icon: "i-lucide:file-code",
      key: GROUP_MENU_ACTION.EXPORT_TEXTS_TXT,
      label: t("clipboard:groups.exportTextsTxt"),
    },
    { type: "divider" },
    {
      danger: true,
      icon: "i-lucide:trash-2",
      key: GROUP_MENU_ACTION.DELETE,
      label: t("clipboard:groups.delete"),
    },
  ];
}

/**
 * 构建新增按钮右键菜单；左键继续新增，右键提供管理入口。
 */
function buildCreateMenuItems(
  t: TFunction<["clipboard", "common"]>,
): DropdownMenuItems {
  return [
    {
      icon: "i-lucide:settings-2",
      key: MORE_MENU_ACTION.MANAGE_GROUPS,
      label: t("clipboard:groups.manage"),
    },
  ];
}

/**
 * 构建更多菜单项：新增 / 管理入口 + 溢出分组快速入口。
 */
function buildMoreMenuItems(
  groups: ClipboardGroupRecord[],
  groupMenuItems: DropdownMenuItems,
  onGroupMenuClick: (info: { key: string }) => void,
  onGroupContext: (record: ClipboardGroupRecord) => void,
  hoveredGroupId: string | null,
  t: TFunction<["clipboard", "common"]>,
): DropdownMenuItems {
  const groupItems = groups.map((record) => {
    return {
      key: buildMoreMenuGroupKey(record.id),
      label: (
        <OverflowGroupMenuLabel
          dropHovered={hoveredGroupId === record.id}
          menuItems={groupMenuItems}
          onContext={onGroupContext}
          onMenuClick={onGroupMenuClick}
          record={record}
        />
      ),
    };
  });

  if (groupItems.length === 0) {
    return [
      {
        icon: "i-lucide:plus",
        key: MORE_MENU_ACTION.NEW_GROUP,
        label: t("clipboard:groups.add"),
      },
      {
        icon: "i-lucide:settings-2",
        key: MORE_MENU_ACTION.MANAGE_GROUPS,
        label: t("clipboard:groups.manage"),
      },
    ];
  }

  return [
    ...groupItems,
    { type: "divider" },
    {
      icon: "i-lucide:plus",
      key: MORE_MENU_ACTION.NEW_GROUP,
      label: t("clipboard:groups.add"),
    },
    {
      icon: "i-lucide:settings-2",
      key: MORE_MENU_ACTION.MANAGE_GROUPS,
      label: t("clipboard:groups.manage"),
    },
  ];
}

/**
 * 解析自定义分组右键菜单动作。
 */
function parseGroupMenuAction(key: string): GroupMenuAction | null {
  const actions = Object.values(GROUP_MENU_ACTION);
  if (!actions.includes(key as GroupMenuAction)) return null;

  return key as GroupMenuAction;
}

/**
 * 解析更多菜单动作。
 */
function parseMoreMenuAction(key: string): MoreMenuAction | null {
  const actions = Object.values(MORE_MENU_ACTION);
  if (!actions.includes(key as MoreMenuAction)) return null;

  return key as MoreMenuAction;
}

/**
 * 生成更多菜单中的分组 key。
 */
function buildMoreMenuGroupKey(id: string): MoreMenuGroupKey {
  return `group:${id}`;
}

/**
 * 从更多菜单 key 中解析自定义分组 id。
 */
function parseMoreMenuGroupId(key: string) {
  if (!key.startsWith("group:")) return null;

  return key.slice("group:".length);
}

/**
 * 判断字符串是否为范围分组值。
 */
function isRangeGroup(value: unknown): value is ClipboardRange {
  return RANGE_GROUP_OPTIONS.some((option) => {
    return option.value === value;
  });
}

/**
 * 判断字符串是否为分类分组值。
 */
function isCategoryGroup(value: unknown): value is ClipboardCategory {
  return CATEGORY_GROUP_OPTIONS.some((option) => {
    return option.value === value;
  });
}

/**
 * 在可见自定义分组间前后循环；当前未选中分组时，正向取第一个，反向取最后一个。
 */
function selectAdjacentCustomGroup(
  groups: ClipboardGroupRecord[],
  groupId: string | null,
  reverse: boolean,
) {
  if (groups.length === 0) return null;

  const currentIndex = groupId
    ? groups.findIndex((record) => {
        return record.id === groupId;
      })
    : -1;

  if (reverse) {
    if (currentIndex === -1) return groups[groups.length - 1]?.id ?? null;

    return (
      groups[(currentIndex - 1 + groups.length) % groups.length]?.id ?? null
    );
  }

  if (currentIndex === -1) return groups[0]?.id ?? null;

  return groups[(currentIndex + 1) % groups.length]?.id ?? null;
}

/**
 * 判断左右键是否应交给输入控件原生光标导航。
 */
function shouldUseNativeHorizontalNavigation(event: KeyboardEvent) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;

  const tagName = target.tagName.toLowerCase();
  if (target.isContentEditable) return true;

  return tagName === "input" || tagName === "textarea";
}

/**
 * 当前选中分组被删除或不再存在时，回到全部分组。
 */
function ensureSelectedGroupStillExists(groups: ClipboardGroupRecord[]) {
  const selectedGroupId = clipboardViewState.groupId;
  if (!selectedGroupId) return;

  if (selectedGroupId === UNGROUPED_FILTER_ID) {
    if (groups.length === 0) {
      clipboardViewState.groupId = null;
    }
    return;
  }

  const exists = groups.some((record) => {
    return record.id === selectedGroupId;
  });
  if (exists) return;

  clipboardViewState.groupId = null;
}

export default Group;
