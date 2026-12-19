import { Alert, Button, Modal, Tag } from "antd";
import type { FC } from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { copyPlainTextToClipboard } from "@/commands";
import { cn } from "@/utils/cn";
import { computeLineDiff } from "@/utils/textDiff";

export interface DiffTargetText {
  text: string;
  title: string;
}

interface TextDiffModalProps {
  left: DiffTargetText | null;
  onClose: () => void;
  right: DiffTargetText | null;
}

/**
 * 双条目行级文本差异对比弹窗：展示增删行统计、逐行对比视图及两侧原文快速复制按钮。
 */
const TextDiffModal: FC<TextDiffModalProps> = (props) => {
  const { left, onClose, right } = props;
  const { t } = useTranslation("clipboard");
  const open = Boolean(left && right);

  const diff = useMemo(() => {
    if (!left || !right) {
      return { additions: 0, deletions: 0, lines: [] };
    }
    return computeLineDiff(left.text, right.text);
  }, [left, right]);

  const identical = open && diff.additions === 0 && diff.deletions === 0;

  return (
    <Modal
      destroyOnHidden
      footer={null}
      onCancel={onClose}
      open={open}
      title={t("diff.title")}
      width={680}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Tag className="m-0!" color="red">
              {t("diff.deletions", { count: diff.deletions })}
            </Tag>
            <Tag className="m-0!" color="green">
              {t("diff.additions", { count: diff.additions })}
            </Tag>
            <span className="max-w-44 truncate text-ant-secondary">
              {t("diff.leftTitle")}: {left?.title}
            </span>
            <span className="max-w-44 truncate text-ant-secondary">
              {t("diff.rightTitle")}: {right?.title}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              disabled={!left}
              onClick={() => {
                if (left) {
                  void copyPlainTextToClipboard(left.text, { isReplay: true });
                }
              }}
              size="small"
            >
              {t("diff.copyLeft")}
            </Button>
            <Button
              disabled={!right}
              onClick={() => {
                if (right) {
                  void copyPlainTextToClipboard(right.text, { isReplay: true });
                }
              }}
              size="small"
            >
              {t("diff.copyRight")}
            </Button>
          </div>
        </div>

        {identical ? (
          <Alert showIcon title={t("diff.identical")} type="success" />
        ) : null}

        <div className="max-h-96 select-text overflow-auto rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary font-mono text-xs">
          {diff.lines.map((line, index) => {
            const prefix =
              line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
            return (
              <div
                className={cn(
                  "flex items-start gap-2 border-ant-border-secondary/40 border-b px-2 py-0.5 leading-5 last:border-b-0",
                  line.type === "add" && "bg-ant-green-1 text-ant-text",
                  line.type === "remove" && "bg-ant-red-1 text-ant-text",
                )}
                // biome-ignore lint/suspicious/noArrayIndexKey: 静态 diff 行结果只在内容变更时重算
                key={index}
              >
                <span className="w-8 shrink-0 select-none text-right text-[11px] text-ant-tertiary tabular-nums">
                  {line.leftLine ?? ""}
                </span>
                <span className="w-8 shrink-0 select-none text-right text-[11px] text-ant-tertiary tabular-nums">
                  {line.rightLine ?? ""}
                </span>
                <span
                  className={cn(
                    "w-3 shrink-0 select-none font-bold",
                    line.type === "add" && "text-ant-success",
                    line.type === "remove" && "text-ant-error",
                    line.type === "equal" && "text-ant-tertiary",
                  )}
                >
                  {prefix}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                  {line.text || " "}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
};

export default TextDiffModal;
