import type { FC } from "react";
import { useSnapshot } from "valtio";
import AssetImage from "@/components/AssetImage";
import Highlight from "@/components/Highlight";
import { clipboardViewState } from "@/stores/clipboardView";
import type { ClipboardItem, FileEntry } from "@/types/clipboard";
import { cn } from "@/utils/cn";
import ImageCard from "./ImageCard";

interface FilesCardProps extends ClipboardItem {
  onViewImage?: () => void;
}

/**
 * 文件类卡片：`fileEntries` 与 `filesPreviewKind` 均由 Rust 命令层预处理，
 * 前端只按 kind 分支渲染：`imagePreview` 走单图预览，`list` 走文件列表；
 * 路径已删除（`exists = false`）的条目一律走 list 并对文件名划删除线。
 */
const FilesCard: FC<FilesCardProps> = (props) => {
  const { fileEntries, filesPreviewKind, onViewImage, ...itemProps } = props;
  const entries = fileEntries ?? [];
  const { keyword, searchRegex } = useSnapshot(clipboardViewState);

  if (filesPreviewKind === "imagePreview") {
    const [first] = entries;
    return (
      <ImageCard
        {...itemProps}
        fileEntries={fileEntries}
        filesPreviewKind={filesPreviewKind}
        imageThumbnailPath={first?.path}
        onViewImage={onViewImage}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1">
      {entries.map((entry) => {
        return (
          <FileRow
            entry={entry}
            isRegex={searchRegex}
            key={entry.path}
            keyword={keyword}
          />
        );
      })}
    </div>
  );
};

interface FileRowProps {
  entry: FileEntry;
  isRegex: boolean;
  keyword: string;
}

const FileRow: FC<FileRowProps> = (props) => {
  const { entry, isRegex, keyword } = props;

  return (
    <div className="flex items-center gap-1 truncate" title={entry.path}>
      <AssetImage className="size-5" src={entry.iconPath} />

      <Highlight
        className={cn("truncate", { "line-through": !entry.exists })}
        isRegex={isRegex}
        keyword={keyword}
        text={entry.name}
      />
    </div>
  );
};

export default FilesCard;
