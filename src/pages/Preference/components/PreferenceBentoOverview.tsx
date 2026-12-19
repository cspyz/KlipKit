import { Button, Switch } from "antd";
import type { FC } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { runAutoBackupNow, type StorageUsage } from "@/commands";
import type { AccentColor, Settings } from "@/types/settings";
import { cn } from "@/utils/cn";
import { getMessageApi } from "@/utils/feedback";
import { formatShortcutDisplay } from "@/utils/shortcut";
import { findPreferenceSetting } from "../config/preferenceSchema";
import type {
  PreferenceSettingChangeHandler,
  PreferenceStorageState,
  PreferenceTabId,
} from "../types/preferences";
import { formatBytes, storageTargetBytes } from "../utils/storageUsage";
import StorageMaintenanceModal from "./StorageMaintenanceModal";

interface PreferenceBentoOverviewProps {
  onChange: PreferenceSettingChangeHandler;
  onNavigateTab: (tabId: PreferenceTabId) => void;
  onStorageMutated: () => void;
  settings: Settings;
  storageState: PreferenceStorageState;
  storageUsage: StorageUsage | null;
}

const ACCENT_DOT_COLORS: Record<AccentColor, string> = {
  graphite: "#475569",
  indigo: "#4F46E5",
  teal: "#0D9488",
  vermilion: "#EA580C",
};

const AUTO_START_SETTING = findPreferenceSetting("control.autoStart");
const PLAIN_DEFAULT_SETTING = findPreferenceSetting("paste.plainDefault");
const REDACT_SECRETS_SETTING = findPreferenceSetting("sensitive.redactSecrets");
const COMPACT_MODE_SETTING = findPreferenceSetting("appearance.compactMode");

/**
 * 架构 1 首页 Bento 便当格概览：快捷开关矩阵 + 实时三段式本地存储健康 + 自动备份与外观快照。
 */
const PreferenceBentoOverview: FC<PreferenceBentoOverviewProps> = (props) => {
  const {
    onChange,
    onNavigateTab,
    onStorageMutated,
    settings,
    storageState,
    storageUsage,
  } = props;
  const { t } = useTranslation("preferences");
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [backupRunning, setBackupRunning] = useState(false);

  const totalBytes = storageUsage?.totalBytes ?? 0;
  const databaseBytes = storageUsage?.databaseBytes ?? 0;
  const resourcesBytes = storageUsage?.resourcesBytes ?? 0;
  const settingsBytes = storageUsage?.settingsBytes ?? 0;
  const targetBytes = storageUsage ? storageTargetBytes(totalBytes) : 1;
  const safeDenominator = Math.max(totalBytes, 1);
  const dbPercent =
    totalBytes > 0
      ? Math.max(4, Math.round((databaseBytes / safeDenominator) * 100))
      : 0;
  const resPercent =
    totalBytes > 0
      ? Math.max(
          resourcesBytes > 0 ? 4 : 0,
          Math.round((resourcesBytes / safeDenominator) * 100),
        )
      : 0;
  const cfgPercent =
    totalBytes > 0 ? Math.max(2, 100 - dbPercent - resPercent) : 0;

  const autoBackupEnabled = settings.clipboard.autoBackup.enabled;
  const accent = settings.appearance.accentColor ?? "indigo";
  const openShortcut = formatShortcutDisplay(
    settings.shortcuts.openClipboard,
    " ",
  );

  const handleRunBackupNow = async () => {
    setBackupRunning(true);
    try {
      const path = await runAutoBackupNow();
      getMessageApi().success(t("autoBackup.backupCreated", { path }));
      onStorageMutated();
    } finally {
      setBackupRunning(false);
    }
  };

  const quickToggleRows = [
    {
      checked: settings.general.autoStart,
      icon: "i-lucide:power",
      label: t("bento.toggles.autoStart"),
      setting: AUTO_START_SETTING,
    },
    {
      checked: settings.clipboard.content.pastePlain,
      icon: "i-lucide:type",
      label: t("bento.toggles.pastePlain"),
      setting: PLAIN_DEFAULT_SETTING,
    },
    {
      checked: settings.clipboard.sensitive.redactSecrets,
      icon: "i-lucide:shield-alert",
      label: t("bento.toggles.redactSecrets"),
      setting: REDACT_SECRETS_SETTING,
    },
    {
      checked: settings.appearance.compactMode,
      icon: "i-lucide:rows-3",
      label: t("bento.toggles.compactMode"),
      setting: COMPACT_MODE_SETTING,
    },
  ];

  return (
    <>
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="flex flex-col justify-between gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
              <i
                aria-hidden="true"
                className="i-lucide:sliders-horizontal text-sm!"
              />
            </span>
            <h2 className="m-0 font-semibold text-ant-text text-sm">
              {t("bento.toggles.title")}
            </h2>
          </div>

          <div className="flex flex-col gap-2">
            {quickToggleRows.map((row) => {
              return (
                <div
                  className="flex items-center justify-between gap-2 rounded-2 bg-ant-fill-quaternary/80 px-2.5 py-1.5"
                  key={row.label}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <i
                      aria-hidden="true"
                      className={cn(
                        row.icon,
                        "shrink-0 text-ant-secondary text-xs!",
                      )}
                    />
                    <span className="truncate text-ant-text text-xs">
                      {row.label}
                    </span>
                  </div>
                  <Switch
                    checked={row.checked}
                    disabled={!row.setting}
                    onChange={(checked) => {
                      if (!row.setting) return;
                      void onChange(row.setting, checked);
                    }}
                    size="small"
                  />
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
                <i
                  aria-hidden="true"
                  className="i-lucide:hard-drive text-sm!"
                />
              </span>
              <h2 className="m-0 font-semibold text-ant-text text-sm">
                {t("bento.storage.title")}
              </h2>
            </div>
            <span className="font-mono text-ant-secondary text-xs tabular-nums">
              {storageState === "ready" && storageUsage
                ? `${formatBytes(totalBytes)} / ${formatBytes(targetBytes)}`
                : storageState === "error"
                  ? t("storage.error")
                  : t("storage.loading")}
            </span>
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-ant-fill-secondary">
              {totalBytes > 0 ? (
                <>
                  <span
                    className="h-full bg-ant-primary transition-all"
                    style={{ width: `${dbPercent}%` }}
                  />
                  <span
                    className="h-full bg-ant-success transition-all"
                    style={{ width: `${resPercent}%` }}
                  />
                  <span
                    className="h-full bg-ant-warning transition-all"
                    style={{ width: `${cfgPercent}%` }}
                  />
                </>
              ) : null}
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              <div className="flex flex-col rounded-1.5 bg-ant-fill-quaternary px-2 py-1.5">
                <span className="flex items-center gap-1 text-ant-tertiary">
                  <span className="size-1.5 rounded-full bg-ant-primary" />
                  {t("bento.storage.database")}
                </span>
                <span className="mt-0.5 font-medium font-mono text-ant-text tabular-nums">
                  {storageUsage ? formatBytes(databaseBytes) : "--"}
                </span>
              </div>
              <div className="flex flex-col rounded-1.5 bg-ant-fill-quaternary px-2 py-1.5">
                <span className="flex items-center gap-1 text-ant-tertiary">
                  <span className="size-1.5 rounded-full bg-ant-success" />
                  {t("bento.storage.resources")}
                </span>
                <span className="mt-0.5 font-medium font-mono text-ant-text tabular-nums">
                  {storageUsage ? formatBytes(resourcesBytes) : "--"}
                </span>
              </div>
              <div className="flex flex-col rounded-1.5 bg-ant-fill-quaternary px-2 py-1.5">
                <span className="flex items-center gap-1 text-ant-tertiary">
                  <span className="size-1.5 rounded-full bg-ant-warning" />
                  {t("bento.storage.config")}
                </span>
                <span className="mt-0.5 font-medium font-mono text-ant-text tabular-nums">
                  {storageUsage ? formatBytes(settingsBytes) : "--"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              className="flex-1"
              onClick={() => {
                setMaintenanceOpen(true);
              }}
              size="small"
              type="default"
            >
              {t("bento.storage.maintenance")}
            </Button>
            <Button
              className="flex-1"
              onClick={() => {
                onNavigateTab("storage");
              }}
              size="small"
              type="text"
            >
              {t("bento.storage.manageAll")}
            </Button>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
                <i
                  aria-hidden="true"
                  className="i-lucide:shield-check text-sm!"
                />
              </span>
              <h2 className="m-0 font-semibold text-ant-text text-sm">
                {t("bento.backup.title")}
              </h2>
            </div>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 font-medium text-[11px]",
                autoBackupEnabled
                  ? "bg-ant-success-bg text-ant-success"
                  : "bg-ant-fill-tertiary text-ant-secondary",
              )}
            >
              {autoBackupEnabled
                ? t("bento.backup.enabled")
                : t("bento.backup.disabled")}
            </span>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between rounded-2 bg-ant-fill-quaternary/80 px-2.5 py-2 text-xs">
              <span className="text-ant-secondary">
                {t("bento.backup.formatLabel")}
              </span>
              <span className="font-mono text-ant-text">.klipkitbak</span>
            </div>

            <div className="flex items-center justify-between rounded-2 bg-ant-fill-quaternary/80 px-2.5 py-2 text-xs">
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: ACCENT_DOT_COLORS[accent] }}
                />
                <span className="text-ant-secondary">
                  {t("bento.backup.shortcutLabel")}
                </span>
              </div>
              <span className="font-mono text-ant-primary">
                {openShortcut || "--"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              className="flex-1"
              loading={backupRunning}
              onClick={() => {
                void handleRunBackupNow();
              }}
              size="small"
              type="primary"
            >
              {t("bento.backup.runNow")}
            </Button>
            <Button
              onClick={() => {
                onNavigateTab("appearance");
              }}
              size="small"
              type="default"
            >
              {t("bento.backup.themeJump")}
            </Button>
            <Button
              onClick={() => {
                onNavigateTab("shortcuts");
              }}
              size="small"
              type="default"
            >
              {t("bento.backup.shortcutJump")}
            </Button>
          </div>
        </div>
      </section>

      <StorageMaintenanceModal
        onCancel={() => {
          setMaintenanceOpen(false);
        }}
        onMutated={onStorageMutated}
        open={maintenanceOpen}
      />
    </>
  );
};

export default PreferenceBentoOverview;
