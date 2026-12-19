import { Button, type GetRef, Input, Modal, Spin } from "antd";
import type { ChangeEvent, FC, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getClipboardPreviewPayload,
  previewTransformText,
  updateClipboardItemText,
} from "@/commands";
import { prepareClipboardWindowEditableFocus } from "@/hooks/useClipboardWindowEditableFocus";
import type { ClipboardItem, TextTransformKind } from "@/types/clipboard";
import { getMessageApi } from "@/utils/feedback";

interface EditTextModalProps {
  item: ClipboardItem | null;
  onClose: () => void;
  onSaved: (updated: ClipboardItem) => void;
}

type TextAreaRef = GetRef<typeof Input.TextArea>;

const TRANSFORM_BUTTONS: ReadonlyArray<{
  key: TextTransformKind;
  labelKey: string;
}> = [
  { key: "trimWhitespace", labelKey: "editText.transforms.trim" },
  { key: "collapseBlankLines", labelKey: "editText.transforms.collapseLines" },
  { key: "dedupeLines", labelKey: "editText.transforms.dedupeLines" },
  { key: "sortLinesAsc", labelKey: "editText.transforms.sortLinesAsc" },
  { key: "sortLinesDesc", labelKey: "editText.transforms.sortLinesDesc" },
  { key: "toUpperCase", labelKey: "editText.transforms.upper" },
  { key: "toLowerCase", labelKey: "editText.transforms.lower" },
  { key: "jsonPretty", labelKey: "editText.transforms.jsonPretty" },
  { key: "jsonMinify", labelKey: "editText.transforms.jsonMinify" },
  { key: "urlEncode", labelKey: "editText.transforms.urlEncode" },
  { key: "urlDecode", labelKey: "editText.transforms.urlDecode" },
  { key: "base64Encode", labelKey: "editText.transforms.base64Encode" },
  { key: "base64Decode", labelKey: "editText.transforms.base64Decode" },
  { key: "extractUrls", labelKey: "editText.transforms.extractUrls" },
  { key: "extractIps", labelKey: "editText.transforms.extractIps" },
  { key: "extractEmails", labelKey: "editText.transforms.extractEmails" },
  {
    key: "stripHtmlMarkdown",
    labelKey: "editText.transforms.stripHtmlMarkdown",
  },
];

/**
 * 就地编辑与快速格式化弹窗：打开时按 id 拉取完整原文本（列表视图对超长文本只保留 256 字摘要），
 * 支持预览清洗/转换（配合撤销栈回退），点击保存才回写数据库与 FTS5 索引。
 */
const EditTextModal: FC<EditTextModalProps> = (props) => {
  const { item, onClose, onSaved } = props;
  const { t } = useTranslation(["clipboard", "common"]);
  const [value, setValue] = useState("");
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [loadingFull, setLoadingFull] = useState(false);
  const [saving, setSaving] = useState(false);
  const [transforming, setTransforming] = useState<TextTransformKind | null>(
    null,
  );
  const textAreaRef = useRef<TextAreaRef>(null);

  useEffect(() => {
    if (!item) return;

    let cancelled = false;
    setValue(item.summary ?? "");
    setUndoStack([]);
    setLoadingFull(true);

    void getClipboardPreviewPayload(item.id)
      .then((payload) => {
        if (cancelled) return;
        if (typeof payload?.text === "string") {
          setValue(payload.text);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFull(false);
      });

    return () => {
      cancelled = true;
    };
  }, [item]);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setValue(event.target.value);
  };

  const handleSave = async () => {
    if (!item) return;
    if (!value.trim()) {
      getMessageApi().warning(t("clipboard:editText.emptyWarning"));
      return;
    }

    setSaving(true);
    try {
      const updated = await updateClipboardItemText(item.id, value);
      onSaved(updated);
      getMessageApi().success(t("clipboard:editText.saved"));
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTransform = async (mode: TextTransformKind) => {
    if (!item || transforming || saving) return;

    setTransforming(mode);
    try {
      const next = await previewTransformText(value, mode);
      setUndoStack((prev) => [...prev, value]);
      setValue(next);
    } finally {
      setTransforming(null);
    }
  };

  const handleUndo = () => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previousText = prev[prev.length - 1];
      setValue(previousText);
      return prev.slice(0, -1);
    });
  };

  const handleTextAreaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "z" &&
      undoStack.length > 0
    ) {
      event.preventDefault();
      handleUndo();
    }
  };

  const handleAfterOpenChange = (open: boolean) => {
    if (!open) return;

    void (async () => {
      await prepareClipboardWindowEditableFocus();
      requestAnimationFrame(() => {
        textAreaRef.current?.focus({ cursor: "end" });
      });
    })();
  };

  return (
    <Modal
      afterOpenChange={handleAfterOpenChange}
      confirmLoading={saving}
      destroyOnHidden
      okText={t("common:actions.save")}
      onCancel={onClose}
      onOk={handleSave}
      open={Boolean(item)}
      title={t("clipboard:editText.title")}
      width={560}
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-1">
          {TRANSFORM_BUTTONS.map((btn) => {
            return (
              <Button
                disabled={loadingFull || saving || transforming !== null}
                key={btn.key}
                loading={transforming === btn.key}
                onClick={() => {
                  void handleTransform(btn.key);
                }}
                size="small"
              >
                {t(`clipboard:${btn.labelKey}`)}
              </Button>
            );
          })}
          {undoStack.length > 0 ? (
            <Button
              disabled={loadingFull || saving || transforming !== null}
              icon={
                <i aria-hidden="true" className="i-lucide:undo-2 text-xs!" />
              }
              onClick={handleUndo}
              size="small"
              type="dashed"
            >
              {t("clipboard:editText.undo", { count: undoStack.length })}
            </Button>
          ) : null}
        </div>

        <Spin spinning={loadingFull}>
          <Input.TextArea
            autoSize={{ maxRows: 12, minRows: 5 }}
            onChange={handleChange}
            onKeyDown={handleTextAreaKeyDown}
            placeholder={t("clipboard:editText.placeholder")}
            ref={textAreaRef}
            value={value}
          />
        </Spin>
      </div>
    </Modal>
  );
};

export default EditTextModal;
