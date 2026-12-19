import { Button } from "antd";
import i18n from "@/i18n";
import { getMessageApi } from "@/utils/feedback";
import type { SaveClipboardGroupResult } from "./index";

interface SavedWithOpenFolderMessageOptions {
  level: "success" | "warning";
  onOpen: (path: string) => Promise<void>;
  path: string | null;
  text: string;
}

/**
 * 展示导出完成提示，并在存在有效路径时附带一键打开目标文件夹的链接按钮。
 */
export const showSavedWithOpenFolderMessage = (
  options: SavedWithOpenFolderMessageOptions,
) => {
  const { level, onOpen, path, text } = options;

  const handleOpen = () => {
    if (!path) return;

    void onOpen(path);
  };

  getMessageApi()[level]({
    content: (
      <span className="inline-flex items-center gap-2">
        <span>{text}</span>
        {path ? (
          <Button
            className="h-auto p-0 text-xs"
            onClick={handleOpen}
            size="small"
            type="link"
          >
            {i18n.t("commands:actions.openFolder")}
          </Button>
        ) : null}
      </span>
    ),
    duration: 6,
  });
};

/**
 * 统一处理分组导出与多选导出的结果提示。
 */
export const showLocalExportResultMessage = (
  result: SaveClipboardGroupResult,
  emptyMessageKey: string,
  onOpen: (path: string) => Promise<void>,
) => {
  if (result.status === "cancelled") {
    return;
  }

  if (result.status === "empty") {
    getMessageApi().info(i18n.t(emptyMessageKey));
    return;
  }

  const exported = result.exportedImages + result.exportedFiles;

  if (result.skippedCount > 0) {
    showSavedWithOpenFolderMessage({
      level: "warning",
      onOpen,
      path: result.path,
      text: i18n.t("commands:messages.clipboardGroupSavedToLocalPartial", {
        exported,
        skipped: result.skippedCount,
      }),
    });
    return;
  }

  showSavedWithOpenFolderMessage({
    level: "success",
    onOpen,
    path: result.path,
    text: i18n.t("commands:messages.clipboardGroupSavedToLocal", {
      count: exported,
    }),
  });
};
