import { Button } from "antd";
import type { FC } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { openExternalUrl, openOnboarding, openUpdateWindow } from "@/commands";
import KlipKitLogo from "@/components/KlipKitLogo";
import { GITHUB_URL } from "@/constants/urls";
import { APP_NAME_PLACEHOLDER } from "../constants";
import LegacyMigrationModal from "./LegacyMigrationModal";

interface PreferenceAboutBrandCardProps {
  appName: string;
  appVersion: string;
  onStorageMutated: () => void;
}

/**
 * 存储与关于页顶部的 KlipKit 品牌卡片、快捷入口（检查更新、GitHub、重开引导、迁移旧版数据）与 Apache-2.0 声明。
 */
const PreferenceAboutBrandCard: FC<PreferenceAboutBrandCardProps> = (props) => {
  const { appName, appVersion, onStorageMutated } = props;
  const { t } = useTranslation("preferences");
  const [legacyModalOpen, setLegacyModalOpen] = useState(false);

  return (
    <>
      <section className="flex flex-col gap-4 rounded-3 border border-ant-border-secondary bg-ant-container p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <KlipKitLogo size={42} />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <h2 className="m-0 font-semibold text-ant-text text-base">
                  {appName || APP_NAME_PLACEHOLDER}
                </h2>
                {appVersion ? (
                  <span className="rounded-full bg-ant-primary-bg px-2 py-0.5 font-medium font-mono text-[11px] text-ant-primary">
                    v{appVersion}
                  </span>
                ) : null}
              </div>
              <p className="m-0 text-ant-secondary text-xs">
                {t("aboutCard.tagline")}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              icon={
                <i
                  aria-hidden="true"
                  className="i-lucide:refresh-cw text-xs!"
                />
              }
              onClick={() => {
                void openUpdateWindow();
              }}
              size="small"
              type="primary"
            >
              {t("aboutCard.checkUpdates")}
            </Button>
            <Button
              icon={
                <i
                  aria-hidden="true"
                  className="i-lucide:database-backup text-xs!"
                />
              }
              onClick={() => {
                setLegacyModalOpen(true);
              }}
              size="small"
              type="default"
            >
              {t("aboutCard.migrateLegacy")}
            </Button>
            <Button
              icon={
                <i aria-hidden="true" className="i-lucide:compass text-xs!" />
              }
              onClick={() => {
                void openOnboarding();
              }}
              size="small"
              type="default"
            >
              {t("aboutCard.reopenOnboarding")}
            </Button>
            <Button
              icon={
                <i aria-hidden="true" className="i-lucide:github text-xs!" />
              }
              onClick={() => {
                void openExternalUrl(GITHUB_URL);
              }}
              size="small"
              type="text"
            >
              {t("aboutCard.github")}
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-ant-border-secondary/70 border-t pt-3 text-[11px] text-ant-tertiary">
          <span>{t("aboutCard.licenseNotice")}</span>
          <span className="font-mono">Apache-2.0</span>
        </div>
      </section>

      <LegacyMigrationModal
        onCancel={() => {
          setLegacyModalOpen(false);
        }}
        onImported={onStorageMutated}
        open={legacyModalOpen}
      />
    </>
  );
};

export default PreferenceAboutBrandCard;
