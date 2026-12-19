import { useUnmount } from "ahooks";
import type { FC, MouseEvent, SyntheticEvent } from "react";
import { useRef, useState } from "react";
import Tooltip from "@/components/Tooltip";
import {
  filterAvailableItemActions,
  type ItemActionLabels,
  isCopyItemAction,
  resolveItemActionPresentation,
} from "@/constants/itemActions";
import type { ClipboardItem } from "@/types/clipboard";
import type { ItemAction } from "@/types/settings";
import { cn } from "@/utils/cn";

interface ClipboardQuickActionsProps {
  item: ClipboardItem;
  labels?: ItemActionLabels;
  onQuickAction?: (action: ItemAction) => Promise<void> | void;
  quickActions: ItemAction[];
  visible: boolean;
}

interface QuickActionButtonProps {
  action: ItemAction;
  isFavorite: boolean;
  hasNote: boolean;
  isPinned: boolean;
  labels: ItemActionLabels;
  onQuickAction: (action: ItemAction) => Promise<void> | void;
  tabIndex: 0 | -1;
}

/**
 * 在卡片 meta 右侧展示时间，并在 hover 时替换为当前条目可执行的快捷动作。
 */
const ClipboardQuickActions: FC<ClipboardQuickActionsProps> = (props) => {
  const { item, labels, onQuickAction, quickActions, visible } = props;
  const availableActions = filterAvailableItemActions(quickActions, item);
  const enabled =
    availableActions.length > 0 && Boolean(labels && onQuickAction);
  const actionsVisible = visible && enabled;
  const tabIndex = actionsVisible ? 0 : -1;

  return (
    <div className="grid h-6 shrink-0 items-center justify-items-end overflow-hidden">
      <span
        className={cn(
          "col-start-1 row-start-1 transition-opacity duration-100 ease-out motion-reduce:transition-none",
          {
            "opacity-0": actionsVisible,
          },
        )}
      >
        {item.displayCreatedAt ?? item.createdAt}
      </span>

      {enabled && onQuickAction && labels ? (
        <div
          aria-hidden={!actionsVisible}
          className={cn(
            "pointer-events-none col-start-1 row-start-1 flex items-center gap-0.5 rounded-2 border border-ant-border-secondary bg-ant-elevated/95 px-1 py-0.5 opacity-0 shadow-sm backdrop-blur transition-opacity duration-100 ease-out motion-reduce:transition-none",
            {
              "pointer-events-auto opacity-100": actionsVisible,
            },
          )}
        >
          {availableActions.map((action) => {
            return (
              <span className="flex w-5 overflow-hidden" key={action}>
                <QuickActionButton
                  action={action}
                  hasNote={Boolean(item.note)}
                  isFavorite={item.isFavorite}
                  isPinned={item.isPinned}
                  labels={labels}
                  onQuickAction={onQuickAction}
                  tabIndex={tabIndex}
                />
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

export default ClipboardQuickActions;

/**
 * 单个 hover 快捷动作按钮；按下时阻止事件冒泡，避免触发卡片点击或自动粘贴。
 */
const QuickActionButton: FC<QuickActionButtonProps> = (props) => {
  const {
    action,
    hasNote,
    isFavorite,
    isPinned,
    labels,
    onQuickAction,
    tabIndex,
  } = props;
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);
  const activeFavorite = action === "star" && isFavorite;
  const activeNote = action === "note" && hasNote;
  const activePinned = action === "pinItem" && isPinned;
  const activePrimary = activeNote || activePinned;
  const copyAction = isCopyItemAction(action);
  const presentation = resolveItemActionPresentation(action, labels, {
    copied,
    isFavorite: activeFavorite,
    isPinned: activePinned,
  });

  const stopQuickActionEvent = (event: SyntheticEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const clearCopiedResetTimer = () => {
    if (resetTimerRef.current === null) return;

    window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = null;
  };

  const startCopiedFeedback = () => {
    setCopied(true);
    clearCopiedResetTimer();
    resetTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      resetTimerRef.current = null;
    }, 1000);
  };

  useUnmount(() => {
    clearCopiedResetTimer();
  });

  const handleClick = async (event: MouseEvent<HTMLButtonElement>) => {
    stopQuickActionEvent(event);

    if (copyAction && copied) return;

    await onQuickAction(action);

    if (!copyAction) return;

    startCopiedFeedback();
  };

  return (
    <Tooltip title={presentation.label}>
      <button
        aria-label={presentation.label}
        className={cn(
          "flex size-5 items-center justify-center rounded-1.5 border-0 bg-transparent text-ant-secondary transition-colors hover:bg-ant-fill-tertiary hover:text-ant-text motion-reduce:transition-none",
          {
            "text-ant-error hover:text-ant-error": presentation.danger,
            "text-ant-primary hover:text-ant-primary": activePrimary,
            "text-ant-success hover:text-ant-success": copied,
            "text-ant-warning hover:text-ant-warning": activeFavorite,
          },
        )}
        onAuxClick={stopQuickActionEvent}
        onClick={handleClick}
        onContextMenu={stopQuickActionEvent}
        onDoubleClick={stopQuickActionEvent}
        onMouseDown={stopQuickActionEvent}
        onPointerDown={stopQuickActionEvent}
        tabIndex={tabIndex}
        type="button"
      >
        <i aria-hidden="true" className={cn(presentation.icon, "text-sm")} />
      </button>
    </Tooltip>
  );
};
