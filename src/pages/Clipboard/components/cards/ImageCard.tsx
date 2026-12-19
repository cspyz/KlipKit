import type { CSSProperties, FC, MouseEvent, SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import AssetImage from "@/components/AssetImage";
import Tooltip from "@/components/Tooltip";
import { settingsState } from "@/stores/settings";
import type { ClipboardItem } from "@/types/clipboard";
import { formatBytes } from "@/utils/format";

interface ImageCardProps extends ClipboardItem {
  gridMode?: boolean;
  onViewImage?: () => void;
}

/**
 * 图片类卡片：按 `content`（文件名）向 Rust 取缩略图路径并 `convertFileSrc` 加载。
 * 提前用 DB 宽高锁定占位尺寸（先于 async PNG 解码），避免 Virtuoso 滚动时出现高度跳变/卡死。
 */
const ImageCard: FC<ImageCardProps> = (props) => {
  const {
    gridMode = false,
    height,
    imageThumbnailPath,
    onViewImage,
    size,
    width,
  } = props;
  const { t } = useTranslation("clipboard");
  const { clipboard } = useSnapshot(settingsState);
  const maxHeight = clipboard.display.imageMaxHeight;

  let reservedStyle: CSSProperties = { maxHeight };
  let aspectStyle: CSSProperties | undefined;
  if (width && height && width > 0 && height > 0) {
    const capHeight = gridMode ? Math.min(maxHeight, 96) : maxHeight;
    const capWidth = gridMode ? 148 : 300;
    const ratio = Math.min(capHeight / height, capWidth / width, 1);
    const reservedW = Math.max(24, Math.round(width * ratio));
    const reservedH = Math.max(24, Math.round(height * ratio));
    reservedStyle = {
      height: reservedH,
      maxHeight: capHeight,
      maxWidth: "100%",
      objectFit: "contain",
      width: reservedW,
    };
    aspectStyle = {
      height: reservedH,
      maxWidth: "100%",
      width: reservedW,
    };
  }

  const dimensionText = width && height ? `${width} × ${height}` : null;
  const sizeText =
    typeof size === "number" && size > 0 ? formatBytes(size) : null;
  const metaText = [dimensionText, sizeText].filter(Boolean).join(" · ");

  const stopViewButtonEvent = (event: SyntheticEvent<HTMLButtonElement>) => {
    event.stopPropagation();
  };

  const handleViewImageClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onViewImage?.();
  };

  return (
    <div className="flex flex-col gap-1">
      <div
        className="group/image relative inline-flex self-start overflow-hidden rounded-1 bg-ant-fill-quaternary"
        style={aspectStyle}
      >
        <AssetImage
          className="block self-start"
          draggable={false}
          src={imageThumbnailPath}
          style={reservedStyle}
        />

        {onViewImage ? (
          <div className="absolute top-1.5 right-1.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/image:opacity-100">
            <Tooltip title={t("imageViewer.open")}>
              <button
                aria-label={t("imageViewer.open")}
                className="flex size-6 cursor-pointer items-center justify-center rounded-1.5 border border-ant-border-secondary bg-ant-container/90 p-0 text-ant-secondary shadow-sm transition-colors hover:border-ant-primary hover:text-ant-primary"
                onAuxClick={stopViewButtonEvent}
                onClick={handleViewImageClick}
                onContextMenu={stopViewButtonEvent}
                onDoubleClick={stopViewButtonEvent}
                onMouseDown={stopViewButtonEvent}
                onPointerDown={stopViewButtonEvent}
                type="button"
              >
                <i aria-hidden="true" className="i-lucide:zoom-in text-xs!" />
              </button>
            </Tooltip>
          </div>
        ) : null}
      </div>

      {metaText ? (
        <span className="text-ant-tertiary text-xs tabular-nums">
          {metaText}
        </span>
      ) : null}
    </div>
  );
};

export default ImageCard;
