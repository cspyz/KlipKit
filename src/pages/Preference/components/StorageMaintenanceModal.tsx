import { Button, Modal, Spin } from "antd";
import type { FC } from "react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import {
  cleanMissingFileItems,
  cleanOrphanImageFiles,
  compressLargeClipboardImages,
  scanStorageCleanupSummary,
} from "@/commands";
import { settingsState } from "@/stores/settings";
import type { StorageCleanupScan } from "@/types/clipboard";
import { getMessageApi } from "@/utils/feedback";
import { formatBytes } from "@/utils/format";

interface StorageMaintenanceModalProps {
  open: boolean;
  onCancel: () => void;
  onMutated?: () => void;
}

/**
 * 存储专项维护弹窗：扫描并清理失效文件记录、孤立图片资产以及无损/缩放压缩大图。
 */
const StorageMaintenanceModal: FC<StorageMaintenanceModalProps> = (props) => {
  const { onCancel, onMutated, open } = props;
  const { t } = useTranslation(["preferences", "common"]);
  const settings = useSnapshot(settingsState);
  const thresholdMb = settings.clipboard.capture.compressImageThresholdMb;
  const maxDimension = settings.clipboard.capture.compressImageMaxDimension;

  const [scan, setScan] = useState<StorageCleanupScan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState<
    "compress" | "missing" | "orphan" | null
  >(null);

  const runScan = useCallback(async () => {
    setScanning(true);
    try {
      const next = await scanStorageCleanupSummary(thresholdMb);
      setScan(next);
    } finally {
      setScanning(false);
    }
  }, [thresholdMb]);

  useEffect(() => {
    if (!open) return;

    void runScan();
  }, [open, runScan]);

  const handleCleanMissing = async () => {
    if (busyKey !== null) return;

    setBusyKey("missing");
    try {
      const cleaned = await cleanMissingFileItems();
      getMessageApi().success(
        t("preferences:storageMaintenance.missingCleaned", { count: cleaned }),
      );
      onMutated?.();
      await runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCleanOrphans = async () => {
    if (busyKey !== null) return;

    setBusyKey("orphan");
    try {
      const res = await cleanOrphanImageFiles();
      getMessageApi().success(
        t("preferences:storageMaintenance.orphansCleaned", {
          count: res.removedFiles,
          size: formatBytes(res.removedBytes),
        }),
      );
      onMutated?.();
      await runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCompressLarge = async () => {
    if (busyKey !== null) return;

    setBusyKey("compress");
    try {
      const res = await compressLargeClipboardImages(thresholdMb, maxDimension);
      getMessageApi().success(
        t("preferences:storageMaintenance.imagesCompressed", {
          compressed: res.compressed,
          saved: formatBytes(res.savedBytes),
        }),
      );
      onMutated?.();
      await runScan();
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Modal
      destroyOnHidden
      footer={
        <div className="flex items-center justify-between">
          <Button
            disabled={scanning || busyKey !== null}
            onClick={() => {
              void runScan();
            }}
          >
            {t("preferences:storageMaintenance.rescan")}
          </Button>
          <Button onClick={onCancel} type="primary">
            {t("common:actions.close")}
          </Button>
        </div>
      }
      onCancel={onCancel}
      open={open}
      title={t("preferences:storageMaintenance.modalTitle")}
      width={500}
    >
      <Spin spinning={scanning}>
        <div className="flex flex-col gap-3 pt-2">
          <div className="flex items-center justify-between gap-3 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-ant-text text-sm">
                {t("preferences:storageMaintenance.missingTitle")}
              </span>
              <span className="text-ant-secondary text-xs">
                {t("preferences:storageMaintenance.missingSummary", {
                  count: scan?.missingFilesCount ?? 0,
                })}
              </span>
            </div>
            <Button
              disabled={
                scanning ||
                busyKey !== null ||
                (scan?.missingFilesCount ?? 0) === 0
              }
              loading={busyKey === "missing"}
              onClick={() => {
                void handleCleanMissing();
              }}
              size="small"
            >
              {t("preferences:storageMaintenance.cleanButton")}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-ant-text text-sm">
                {t("preferences:storageMaintenance.orphanTitle")}
              </span>
              <span className="text-ant-secondary text-xs">
                {t("preferences:storageMaintenance.orphanSummary", {
                  count: scan?.orphanFilesCount ?? 0,
                  size: formatBytes(scan?.orphanFilesTotalBytes ?? 0),
                })}
              </span>
            </div>
            <Button
              disabled={
                scanning ||
                busyKey !== null ||
                (scan?.orphanFilesCount ?? 0) === 0
              }
              loading={busyKey === "orphan"}
              onClick={() => {
                void handleCleanOrphans();
              }}
              size="small"
            >
              {t("preferences:storageMaintenance.cleanButton")}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-ant-text text-sm">
                {t("preferences:storageMaintenance.largeTitle")}
              </span>
              <span className="text-ant-secondary text-xs">
                {t("preferences:storageMaintenance.largeSummary", {
                  count: scan?.largeImagesCount ?? 0,
                  maxDim: maxDimension,
                  size: formatBytes(scan?.largeImagesTotalBytes ?? 0),
                  threshold: thresholdMb,
                })}
              </span>
            </div>
            <Button
              disabled={
                scanning ||
                busyKey !== null ||
                (scan?.largeImagesCount ?? 0) === 0
              }
              loading={busyKey === "compress"}
              onClick={() => {
                void handleCompressLarge();
              }}
              size="small"
              type="primary"
            >
              {t("preferences:storageMaintenance.compressButton")}
            </Button>
          </div>
        </div>
      </Spin>
    </Modal>
  );
};

export default StorageMaintenanceModal;
