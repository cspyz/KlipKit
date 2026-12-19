import { Button, Checkbox, Modal } from "antd";
import type { FC } from "react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  detectLegacyData,
  importLegacyData,
  type LegacyImportSelection,
  type OnboardingLegacyDataDetection,
} from "@/commands";
import CustomIconButton from "@/components/CustomIconButton";
import { getMessageApi } from "@/utils/feedback";
import { log } from "@/utils/log";

interface LegacyMigrationModalProps {
  onCancel: () => void;
  onImported: () => void;
  open: boolean;
}

/**
 * 历史旧版数据迁移弹窗：从引导流移至「设置 → 存储与关于」，按需检测并导入。
 */
const LegacyMigrationModal: FC<LegacyMigrationModalProps> = (props) => {
  const { onCancel, onImported, open } = props;
  const { t } = useTranslation(["preferences", "onboarding", "common"]);
  const [detection, setDetection] =
    useState<OnboardingLegacyDataDetection | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selectedTypes, setSelectedTypes] = useState<LegacyImportSelection[]>([
    "normal",
    "favorite",
  ]);

  const runDetection = useCallback(async () => {
    setLoading(true);
    try {
      const result = await detectLegacyData();
      setDetection(result);
    } catch (error) {
      log.warn("detect legacy data failed", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void runDetection();
  }, [open, runDetection]);

  const hasImportableData =
    detection?.importableItemCount !== void 0 &&
    detection.importableItemCount > 0;

  const handleImport = async () => {
    if (selectedTypes.length === 0) return;

    setImporting(true);
    try {
      await importLegacyData(selectedTypes);
      getMessageApi().success(t("preferences:aboutCard.legacyImportSuccess"));
      onImported();
      onCancel();
    } catch (error) {
      log.warn("import legacy data failed", error);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      centered
      footer={[
        <Button key="close" onClick={onCancel}>
          {t("common:actions.cancel")}
        </Button>,
        <Button
          disabled={!hasImportableData || selectedTypes.length === 0}
          key="import"
          loading={importing}
          onClick={() => {
            void handleImport();
          }}
          type="primary"
        >
          {t("onboarding:legacyImport.importAction")}
        </Button>,
      ]}
      onCancel={onCancel}
      open={open}
      title={t("preferences:aboutCard.legacyModalTitle")}
    >
      <div className="flex flex-col gap-3 pt-2">
        <div className="flex items-center justify-between gap-3">
          <p className="m-0 text-ant-secondary text-xs leading-relaxed">
            {t("onboarding:legacyImport.cardDescription")}
          </p>
          <CustomIconButton
            icon={<i aria-hidden="true" className="i-lucide:refresh-cw" />}
            loading={loading}
            onClick={() => {
              void runDetection();
            }}
          >
            {t("onboarding:legacyImport.refresh")}
          </CustomIconButton>
        </div>

        {detection?.found ? (
          <div className="rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary px-3.5 py-2.5 text-ant-secondary text-xs">
            <span className="font-medium text-ant-text">
              {t("onboarding:legacyImport.summary.detectedValue")}
            </span>
            <span className="mx-1.5">·</span>
            <span>
              {t("onboarding:legacyImport.summary.compactItems", {
                count: detection.importableItemCount,
              })}
            </span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary py-6 text-center">
            <i
              aria-hidden="true"
              className="i-lucide:database-backup text-2xl! text-ant-tertiary"
            />
            <span className="text-ant-secondary text-xs">
              {loading
                ? t("onboarding:legacyImport.detecting")
                : t("onboarding:legacyImport.emptyDescription")}
            </span>
          </div>
        )}

        {hasImportableData && detection ? (
          <Checkbox.Group
            className="flex flex-col gap-2"
            onChange={(checked) => {
              setSelectedTypes(checked as LegacyImportSelection[]);
            }}
            value={selectedTypes}
          >
            <div className="flex items-center justify-between rounded-2 border border-ant-border-secondary bg-ant-container px-3 py-2">
              <Checkbox value="normal">
                {t("onboarding:legacyImport.types.normal")}
              </Checkbox>
              <span className="font-mono font-semibold text-ant-text text-xs">
                {detection.normalItemCount}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-2 border border-ant-border-secondary bg-ant-container px-3 py-2">
              <Checkbox value="favorite">
                {t("onboarding:legacyImport.types.favorite")}
              </Checkbox>
              <span className="font-mono font-semibold text-ant-text text-xs">
                {detection.favoriteItemCount}
              </span>
            </div>
          </Checkbox.Group>
        ) : null}
      </div>
    </Modal>
  );
};

export default LegacyMigrationModal;
