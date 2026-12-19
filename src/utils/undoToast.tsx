import { Button } from "antd";
import i18n from "@/i18n";
import { getMessageApi } from "@/utils/feedback";

let undoToastCounter = 0;

/**
 * 展示带「撤销」按钮的删除反馈 toast（5 秒后自动消失）。
 */
export function showUndoDeleteToast(
  messageText: string,
  deletedIds: string[],
  onUndo: (ids: string[]) => Promise<void>,
): void {
  if (deletedIds.length === 0) return;

  const toastKey = `undo-delete-${Date.now()}-${undoToastCounter++}`;
  const msgApi = getMessageApi();
  let clicked = false;

  msgApi.open({
    content: (
      <span className="inline-flex items-center gap-2">
        <span>{messageText}</span>
        <Button
          className="h-auto! p-0! text-xs!"
          onClick={() => {
            if (clicked) return;
            clicked = true;
            msgApi.destroy(toastKey);
            void onUndo(deletedIds);
          }}
          size="small"
          type="link"
        >
          {i18n.t("commands:messages.undo")}
        </Button>
      </span>
    ),
    duration: 5,
    key: toastKey,
    type: "success",
  });
}
