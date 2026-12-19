import { proxy } from "valtio";

interface ClipboardDragState {
  active: boolean;
  count: number;
  hoveredGroupId: string | null;
  hoveredGroupName: string | null;
  hoveredMoreTrigger: boolean;
  itemIds: string[];
  label: string;
  x: number;
  y: number;
}

/**
 * 剪贴板窗口内部指针拖拽状态（非持久化），供 List 列表与 Group 分组栏联动高亮与松手归档。
 */
export const clipboardDragState = proxy<ClipboardDragState>({
  active: false,
  count: 0,
  hoveredGroupId: null,
  hoveredGroupName: null,
  hoveredMoreTrigger: false,
  itemIds: [],
  label: "",
  x: 0,
  y: 0,
});

/**
 * 开始一次窗口内卡片拖拽到分组手势。
 */
export const startClipboardInternalDrag = (options: {
  itemIds: string[];
  label: string;
  x: number;
  y: number;
}) => {
  clipboardDragState.active = true;
  clipboardDragState.count = options.itemIds.length;
  clipboardDragState.hoveredGroupId = null;
  clipboardDragState.hoveredGroupName = null;
  clipboardDragState.hoveredMoreTrigger = false;
  clipboardDragState.itemIds = [...options.itemIds];
  clipboardDragState.label = options.label;
  clipboardDragState.x = options.x;
  clipboardDragState.y = options.y;
};

/**
 * 更新拖拽指针坐标及当前命中的目标自定义分组 / 更多分组触发器。
 */
export const updateClipboardInternalDrag = (
  x: number,
  y: number,
  hoveredGroupId: string | null,
  hoveredGroupName: string | null,
  hoveredMoreTrigger: boolean,
) => {
  clipboardDragState.x = x;
  clipboardDragState.y = y;
  clipboardDragState.hoveredGroupId = hoveredGroupId;
  clipboardDragState.hoveredGroupName = hoveredGroupName;
  clipboardDragState.hoveredMoreTrigger = hoveredMoreTrigger;
};

/**
 * 结束并重置内部拖拽状态。
 */
export const endClipboardInternalDrag = () => {
  clipboardDragState.active = false;
  clipboardDragState.count = 0;
  clipboardDragState.hoveredGroupId = null;
  clipboardDragState.hoveredGroupName = null;
  clipboardDragState.hoveredMoreTrigger = false;
  clipboardDragState.itemIds = [];
  clipboardDragState.label = "";
  clipboardDragState.x = 0;
  clipboardDragState.y = 0;
};
