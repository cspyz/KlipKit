import { Alert, Button, Empty, Modal, Pagination, Spin, Tag } from "antd";
import type { FC } from "react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  emptyClipboardTrash,
  listTrashedClipboardItems,
  purgeTrashedClipboardItems,
  restoreClipboardItems,
} from "@/commands";
import AssetImage from "@/components/AssetImage";
import CustomIconButton from "@/components/CustomIconButton";
import Tooltip from "@/components/Tooltip";
import i18n from "@/i18n";
import type { TrashedClipboardItem } from "@/types/clipboard";
import { getMessageApi, getModalApi } from "@/utils/feedback";

interface TrashModalProps {
  onCancel: () => void;
  open: boolean;
}

const TRASH_PAGE_SIZE = 30;

/**
 * 软删除回收站弹窗：支持分页查看近 7 天内已删除记录、单条/批量恢复以及彻底清理。
 */
const TrashModal: FC<TrashModalProps> = (props) => {
  const { onCancel, open } = props;
  const { t } = useTranslation(["clipboard", "commands", "common"]);

  const [items, setItems] = useState<TrashedClipboardItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadPage = useCallback(async (targetPage: number) => {
    setLoading(true);
    try {
      const offset = (targetPage - 1) * TRASH_PAGE_SIZE;
      const res = await listTrashedClipboardItems(TRASH_PAGE_SIZE, offset);
      if (res.list.length === 0 && res.total > 0 && targetPage > 1) {
        const lastPage = Math.max(1, Math.ceil(res.total / TRASH_PAGE_SIZE));
        setPage(lastPage);
        const fallback = await listTrashedClipboardItems(
          TRASH_PAGE_SIZE,
          (lastPage - 1) * TRASH_PAGE_SIZE,
        );
        setItems(fallback.list);
        setTotal(fallback.total);
        return;
      }
      setItems(res.list);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;

    setPage(1);
    void loadPage(1);
  }, [open, loadPage]);

  const handleRestore = async (ids: string[]) => {
    if (ids.length === 0 || busy) return;

    setBusy(true);
    try {
      const restored = await restoreClipboardItems(ids);
      if (restored.length > 0) {
        getMessageApi().success(
          t("commands:messages.restored", { count: restored.length }),
        );
      }
      await loadPage(page);
    } finally {
      setBusy(false);
    }
  };

  const handlePurgeOne = (id: string) => {
    if (busy) return;

    getModalApi().confirm({
      cancelText: t("common:actions.cancel"),
      centered: true,
      content: t("clipboard:trash.purgeConfirm"),
      okButtonProps: { danger: true },
      okText: t("clipboard:trash.purge"),
      onOk: async () => {
        setBusy(true);
        try {
          const removed = await purgeTrashedClipboardItems([id]);
          if (removed > 0) {
            getMessageApi().success(
              i18n.t("commands:messages.trashPurged", { count: removed }),
            );
          }
          await loadPage(page);
        } finally {
          setBusy(false);
        }
      },
      title: t("clipboard:trash.purge"),
    });
  };

  const handleEmptyTrash = () => {
    if (busy || total === 0) return;

    getModalApi().confirm({
      cancelText: t("common:actions.cancel"),
      centered: true,
      content: t("clipboard:trash.emptyConfirm", { count: total }),
      okButtonProps: { danger: true },
      okText: t("clipboard:trash.emptyAll"),
      onOk: async () => {
        setBusy(true);
        try {
          const removed = await emptyClipboardTrash();
          getMessageApi().success(
            i18n.t("commands:messages.trashEmptied", { count: removed }),
          );
          setPage(1);
          await loadPage(1);
        } finally {
          setBusy(false);
        }
      },
      title: t("clipboard:trash.emptyAll"),
    });
  };

  return (
    <Modal
      destroyOnHidden
      footer={null}
      onCancel={onCancel}
      open={open}
      title={t("clipboard:trash.title")}
      width={600}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Alert
            className="flex-1 py-1! text-xs!"
            showIcon
            title={t("clipboard:trash.retentionHint")}
            type="info"
          />

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              disabled={items.length === 0 || busy || loading}
              icon={
                <i
                  aria-hidden="true"
                  className="i-lucide:rotate-ccw text-xs!"
                />
              }
              onClick={() => {
                void handleRestore(items.map((item) => item.id));
              }}
              size="small"
            >
              {t("clipboard:trash.restoreAll")}
            </Button>
            <Button
              danger
              disabled={total === 0 || busy || loading}
              icon={
                <i aria-hidden="true" className="i-lucide:trash-2 text-xs!" />
              }
              onClick={handleEmptyTrash}
              size="small"
            >
              {t("clipboard:trash.emptyAll")}
            </Button>
          </div>
        </div>

        <Spin spinning={loading}>
          <div className="flex max-h-96 min-h-48 flex-col gap-2 overflow-y-auto rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-2">
            {items.length > 0 ? (
              items.map((entry) => {
                const previewLabel =
                  entry.kind === "text"
                    ? (entry.summary ?? entry.content)
                    : entry.kind === "files"
                      ? entry.content.split("\n").filter(Boolean).join(", ")
                      : `${entry.width ?? "?"} × ${entry.height ?? "?"}`;
                return (
                  <div
                    className="flex items-center justify-between gap-2 rounded-1.5 border border-ant-border-secondary bg-ant-container px-2.5 py-2"
                    key={entry.id}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {entry.kind === "image" && entry.imageThumbnailPath ? (
                        <AssetImage
                          className="size-10 shrink-0 rounded-1 object-cover"
                          src={entry.imageThumbnailPath}
                        />
                      ) : (
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-1 bg-ant-fill-secondary text-ant-secondary">
                          <i
                            aria-hidden="true"
                            className={
                              entry.kind === "image"
                                ? "i-lucide:image text-sm!"
                                : entry.kind === "files"
                                  ? "i-lucide:files text-sm!"
                                  : "i-lucide:file-text text-sm!"
                            }
                          />
                        </span>
                      )}

                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="truncate text-ant-text text-xs">
                          {previewLabel}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ant-tertiary">
                          <Tag className="m-0! text-[10px]!">
                            {t(
                              `clipboard:types.${entry.subKind ?? entry.kind}`,
                            )}
                          </Tag>
                          {entry.sourceAppName ? (
                            <span className="truncate">
                              {entry.sourceAppName}
                            </span>
                          ) : null}
                          <span>
                            {t("clipboard:trash.deletedAt", {
                              time: entry.displayDeletedAt,
                            })}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <Tooltip title={t("clipboard:trash.restore")}>
                        <CustomIconButton
                          aria-label={t("clipboard:trash.restore")}
                          disabled={busy}
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:rotate-ccw text-sm!"
                            />
                          }
                          onClick={() => {
                            void handleRestore([entry.id]);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                      <Tooltip title={t("clipboard:trash.purge")}>
                        <CustomIconButton
                          aria-label={t("clipboard:trash.purge")}
                          danger
                          disabled={busy}
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:trash-2 text-sm!"
                            />
                          }
                          onClick={() => {
                            handlePurgeOne(entry.id);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="flex flex-1 items-center justify-center py-8">
                <Empty
                  description={t("clipboard:trash.empty")}
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                />
              </div>
            )}
          </div>
        </Spin>

        {total > TRASH_PAGE_SIZE ? (
          <div className="flex justify-end">
            <Pagination
              current={page}
              disabled={busy || loading}
              onChange={(nextPage) => {
                setPage(nextPage);
                void loadPage(nextPage);
              }}
              pageSize={TRASH_PAGE_SIZE}
              showSizeChanger={false}
              size="small"
              total={total}
            />
          </div>
        ) : null}
      </div>
    </Modal>
  );
};

export default TrashModal;
