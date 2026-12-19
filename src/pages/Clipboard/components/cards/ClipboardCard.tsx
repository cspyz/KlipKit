import { useUnmount } from "ahooks";
import { Checkbox } from "antd";
import type { FC, MouseEvent, PointerEvent, Ref, SyntheticEvent } from "react";
import { memo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  popupClipboardItemMenu,
  revealSensitiveClipboardItemText,
} from "@/commands";
import AssetImage from "@/components/AssetImage";
import ClipboardGroupIcon from "@/components/ClipboardGroupIcon";
import KeyHint from "@/components/KeyHint";
import Tooltip from "@/components/Tooltip";
import type { ItemActionLabels } from "@/constants/itemActions";
import type {
  ClipboardAction,
  ClipboardGroupRecord,
  ClipboardItem,
} from "@/types/clipboard";
import type { ItemAction } from "@/types/settings";
import { cn } from "@/utils/cn";
import { isMac } from "@/utils/is";
import ClipboardQuickActions from "./ClipboardQuickActions";
import FilesCard from "./FilesCard";
import ImageCard from "./ImageCard";
import NoteContentSwitcher from "./NoteContentSwitcher";
import TextCard from "./TextCard";

interface ClipboardCardProps {
  compact?: boolean;
  gridMode?: boolean;
  item: ClipboardItem;
  groupRecord?: ClipboardGroupRecord;
  isSelected?: boolean;
  selectionMode?: boolean;
  isChecked?: boolean;
  onToggleCheck?: (event: MouseEvent<HTMLElement>) => void;
  /**
   * 快捷键提示字符（"1"–"9" / "0"），存在时在 app 图标上叠加 KeyHint；
   * 按下修饰键（macOS ⌘ / Windows Ctrl）+ 该数字键触发快速粘贴。
   */
  hintKey?: string;
  /**
   * 快捷键触发时执行的粘贴操作，由父级列表注入。
   */
  onQuickPaste?: () => void;
  /**
   * MOD 键按下时，URL / Email 文本以链接态展示。
   */
  isLinkActive?: boolean;
  /**
   * 点击 URL / Email 文本时打开外部链接。
   */
  onOpenLink?: () => void;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: () => void;
  onPointerMove?: (event: PointerEvent<HTMLDivElement>) => void;
  onMouseDown?: (event: MouseEvent<HTMLDivElement>) => void;
  onAuxClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
  availableActions?: ClipboardAction[];
  quickActions?: ItemAction[];
  quickActionLabels?: ItemActionLabels;
  onQuickAction?: (action: ItemAction) => Promise<void> | void;
  onViewImage?: () => void;
  showOriginalOnHover?: boolean;
  rootRef?: Ref<HTMLDivElement>;
}

/**
 * 按 `kind` 分发到具体卡片组件，统一外层 padding / 时间戳 / 来源应用图标。
 * `isSelected` 为 true 时高亮背景与边框；指针事件由列表注入用于 hover preview；
 * 右键根节点弹出 Rust 端原生菜单（避免 tauri-apps/tauri#9470 的 muda use-after-free），
 * 点击菜单项后由列表层订阅 `clipboard://menu-action` 派发到实际处理逻辑。
 */
const ClipboardCard: FC<ClipboardCardProps> = (props) => {
  const {
    compact = false,
    gridMode = false,
    item,
    groupRecord,
    isSelected,
    selectionMode = false,
    isChecked = false,
    onToggleCheck,
    hintKey,
    onQuickPaste,
    isLinkActive,
    onOpenLink,
    onPointerDown,
    onPointerEnter,
    onPointerLeave,
    onPointerMove,
    onMouseDown,
    onAuxClick,
    onDoubleClick,
    availableActions,
    quickActions = [],
    quickActionLabels,
    onQuickAction,
    onViewImage,
    showOriginalOnHover = true,
    rootRef,
  } = props;
  const { kind, sourceAppId, subKind, sourceAppIconPath, sourceAppName } = item;
  const { t } = useTranslation("clipboard");
  const [hovered, setHovered] = useState(false);
  const [revealedText, setRevealedText] = useState<string | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const typeKey = subKind ?? kind;
  const typeLabel = t(`types.${typeKey}`);
  const effectiveItem =
    revealedText !== null ? { ...item, summary: revealedText } : item;
  const body = renderBody(
    effectiveItem,
    !selectionMode && isLinkActive,
    onOpenLink,
    onViewImage,
    gridMode,
  );
  const showSensitiveIndicator = item.isSensitive && item.kind === "text";
  const typeBadge = resolveTypeBadge(typeKey, showSensitiveIndicator);
  const cardHighlighted = selectionMode ? isChecked : Boolean(isSelected);
  const showHoverCheckbox =
    !selectionMode && hovered && !isLinkActive && Boolean(onToggleCheck);

  const clearRevealTimer = () => {
    if (revealTimerRef.current === null) return;
    window.clearTimeout(revealTimerRef.current);
    revealTimerRef.current = null;
  };

  useUnmount(() => {
    clearRevealTimer();
  });

  const handleToggleRevealSensitive = async (
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    if (revealedText !== null) {
      clearRevealTimer();
      setRevealedText(null);
      return;
    }

    const plain = await revealSensitiveClipboardItemText(item.id);
    if (!plain) return;

    clearRevealTimer();
    setRevealedText(plain);
    revealTimerRef.current = window.setTimeout(() => {
      setRevealedText(null);
      revealTimerRef.current = null;
    }, 5000);
  };
  const sourceAppIcon = sourceAppId ? (
    <AssetImage
      alt={sourceAppName}
      className="size-4"
      draggable={false}
      src={sourceAppIconPath}
    />
  ) : (
    <img
      alt="KlipKit"
      className="pointer-events-none size-4"
      draggable={false}
      src={isMac ? "/logo-mac.png" : "/logo.png"}
    />
  );

  const handleContextMenu = async (event: MouseEvent) => {
    event.preventDefault();
    if (selectionMode) return;

    const actions = availableActions ?? item.availableActions ?? [];
    const { isFavorite, isPinned, note } = item;

    if (actions.length === 0) return;

    await popupClipboardItemMenu(
      item.id,
      [...actions],
      item.groupId,
      isFavorite,
      isPinned,
      Boolean(note),
    );
  };

  const handlePointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    setHovered(true);
    onPointerEnter?.(event);
  };

  const handlePointerLeave = () => {
    setHovered(false);
    onPointerLeave?.();
  };

  const stopCheckboxEvent = (event: SyntheticEvent<HTMLButtonElement>) => {
    event.stopPropagation();
  };

  const handleCheckboxClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();

    onToggleCheck?.(event);
  };

  const handleCheckboxChange = () => {};

  const renderSelectionCheckbox = () => {
    return (
      <button
        aria-label={t("selection.selectItem")}
        className="flex size-4 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0"
        onAuxClick={stopCheckboxEvent}
        onClick={handleCheckboxClick}
        onContextMenu={stopCheckboxEvent}
        onDoubleClick={stopCheckboxEvent}
        onMouseDown={stopCheckboxEvent}
        onPointerDown={stopCheckboxEvent}
        tabIndex={selectionMode ? 0 : -1}
        type="button"
      >
        <Checkbox
          checked={isChecked}
          className="pointer-events-none"
          onChange={handleCheckboxChange}
          tabIndex={-1}
        />
      </button>
    );
  };

  const renderLeadingIcon = () => {
    if (selectionMode) {
      return (
        <>
          {renderSelectionCheckbox()}
          {sourceAppIcon}
        </>
      );
    }

    if (showHoverCheckbox) {
      return renderSelectionCheckbox();
    }

    if (hintKey) {
      return (
        <KeyHint hintKey={hintKey} onKeyPress={onQuickPaste}>
          {sourceAppIcon}
        </KeyHint>
      );
    }

    return sourceAppIcon;
  };

  return (
    <div
      aria-selected={cardHighlighted}
      className={cn(
        "relative flex flex-col overflow-hidden rounded-3 border border-ant-border-secondary bg-ant-container shadow-2xs transition-all duration-120 ease-out hover:border-ant-primary/40 hover:shadow-xs motion-reduce:transition-none",
        compact ? "gap-1 py-1.5 pr-2.5 pl-3" : "gap-1.5 py-2.5 pr-3 pl-3.5",
        {
          "border-ant-primary bg-ant-primary-bg/30 ring-1 ring-ant-primary/15":
            cardHighlighted,
          "border-ant-primary/35 bg-ant-primary-bg/20":
            item.isPinned && !cardHighlighted,
          "h-full": gridMode,
        },
      )}
      draggable={false}
      onAuxClick={onAuxClick}
      onContextMenu={handleContextMenu}
      onDoubleClick={onDoubleClick}
      onMouseDown={onMouseDown}
      onPointerDown={onPointerDown}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerMove={onPointerMove}
      ref={rootRef}
      role="option"
      tabIndex={-1}
    >
      {cardHighlighted ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2 bottom-2 left-1 w-0.75 rounded-full bg-ant-primary"
        />
      ) : null}
      <div className="flex items-center justify-between gap-2 text-ant-secondary text-xs">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {renderLeadingIcon()}

          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-medium text-[11px] leading-none",
              typeBadge.badgeClass,
            )}
          >
            {typeKey === "color" && item.colorPreview ? (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full ring-1 ring-ant-border"
                style={{ backgroundColor: item.colorPreview }}
              />
            ) : (
              <i
                aria-hidden="true"
                className={cn(typeBadge.icon, "text-[11px]!")}
              />
            )}
            <span className="truncate">{typeLabel}</span>
          </span>

          {showSensitiveIndicator && (hovered || revealedText !== null) ? (
            <Tooltip
              title={
                revealedText !== null
                  ? t("sensitive.hideReveal")
                  : t("sensitive.revealTemporarily")
              }
            >
              <button
                aria-label={t("sensitive.revealTemporarily")}
                className={cn(
                  "flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-1 border-0 bg-transparent p-0 text-ant-secondary transition-colors hover:bg-ant-fill-tertiary hover:text-ant-primary",
                  {
                    "text-ant-primary": revealedText !== null,
                  },
                )}
                onAuxClick={stopCheckboxEvent}
                onClick={handleToggleRevealSensitive}
                onContextMenu={stopCheckboxEvent}
                onDoubleClick={stopCheckboxEvent}
                onMouseDown={stopCheckboxEvent}
                onPointerDown={stopCheckboxEvent}
                type="button"
              >
                <i
                  aria-hidden="true"
                  className={cn("text-xs!", {
                    "i-lucide:eye": revealedText === null,
                    "i-lucide:eye-off": revealedText !== null,
                  })}
                />
              </button>
            </Tooltip>
          ) : null}

          {groupRecord ? (
            <span
              className="inline-flex max-w-28 shrink-0 items-center gap-1 rounded-full bg-ant-fill-tertiary px-1.5 py-0.5 text-[11px] text-ant-secondary leading-none"
              title={groupRecord.name}
            >
              <ClipboardGroupIcon
                className="size-3!"
                icon={groupRecord.icon}
                inheritColor
              />
              <span className="truncate">{groupRecord.name}</span>
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!hovered || selectionMode ? (
            <div className="flex items-center gap-1 text-[11px] text-ant-tertiary">
              {item.isPinned ? (
                <i
                  aria-hidden="true"
                  className="i-lucide:pin text-ant-primary text-xs!"
                />
              ) : null}
              {item.isFavorite ? (
                <i
                  aria-hidden="true"
                  className="i-lucide:bookmark text-ant-warning text-xs!"
                />
              ) : null}
              {item.displayCreatedAt ? (
                <span className="tabular-nums">{item.displayCreatedAt}</span>
              ) : null}
            </div>
          ) : null}

          <ClipboardQuickActions
            item={item}
            labels={quickActionLabels}
            onQuickAction={onQuickAction}
            quickActions={quickActions}
            visible={!selectionMode && hovered}
          />
        </div>
      </div>

      {item.note ? (
        <NoteContentSwitcher
          note={item.note}
          showOriginal={showOriginalOnHover && hovered}
        >
          {body}
        </NoteContentSwitcher>
      ) : (
        body
      )}
    </div>
  );
};

/**
 * 按条目类型和敏感状态解析卡片头部语义徽章样式。
 */
function resolveTypeBadge(typeKey: string, isSensitive: boolean) {
  if (isSensitive) {
    return {
      badgeClass: "bg-ant-warning-bg text-ant-warning",
      icon: "i-lucide:shield-alert",
    };
  }

  switch (typeKey) {
    case "url":
      return {
        badgeClass: "bg-ant-primary-bg text-ant-primary",
        icon: "i-lucide:link",
      };
    case "email":
      return {
        badgeClass: "bg-ant-primary-bg text-ant-primary",
        icon: "i-lucide:mail",
      };
    case "color":
      return {
        badgeClass: "bg-ant-fill-tertiary text-ant-text",
        icon: "i-lucide:palette",
      };
    case "image":
      return {
        badgeClass: "bg-ant-success-bg text-ant-success",
        icon: "i-lucide:image",
      };
    case "files":
    case "path":
      return {
        badgeClass: "bg-ant-info-bg text-ant-info",
        icon: "i-lucide:folder-open",
      };
    case "html":
    case "rtf":
      return {
        badgeClass: "bg-ant-primary-bg text-ant-primary",
        icon: "i-lucide:code-2",
      };
    default:
      return {
        badgeClass: "bg-ant-fill-tertiary text-ant-secondary",
        icon: "i-lucide:align-left",
      };
  }
}

const renderBody = (
  item: ClipboardItem,
  isLinkActive?: boolean,
  onOpenLink?: () => void,
  onViewImage?: () => void,
  gridMode = false,
) => {
  if (item.kind === "image") {
    return (
      <ImageCard {...item} gridMode={gridMode} onViewImage={onViewImage} />
    );
  }

  if (item.kind === "files") {
    return <FilesCard {...item} onViewImage={onViewImage} />;
  }

  return (
    <TextCard {...item} isLinkActive={isLinkActive} onOpenLink={onOpenLink} />
  );
};

export default memo(ClipboardCard);
