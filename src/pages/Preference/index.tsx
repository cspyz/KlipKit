import { getName, getVersion } from "@tauri-apps/api/app";
import { useMount } from "ahooks";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ChangeEvent, FC } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import {
  type BackupReceivedPayload,
  type ChangeStorageLocationResult,
  type CleanCacheResult,
  type ExportHistoryBackupResult,
  getStorageLocation,
  getStorageUsage,
  type ImportHistoryBackupResult,
  type StorageLocation,
  type StorageUsage,
  takePendingBackup,
  takePendingPreferenceHighlight,
} from "@/commands";
import ScrollArea from "@/components/ScrollArea";
import { TAURI_EVENT } from "@/constants/events";
import { useTauriListen } from "@/hooks/useTauriListen";
import { settingsState } from "@/stores/settings";
import { preloadSourceApps, reloadSourceApps } from "@/stores/sourceApps";
import type { Settings } from "@/types/settings";
import { log } from "@/utils/log";
import BackupImportModal from "./components/BackupImportModal";
import PreferenceAboutBrandCard from "./components/PreferenceAboutBrandCard";
import PreferenceBentoOverview from "./components/PreferenceBentoOverview";
import PreferenceSection from "./components/PreferenceSection";
import PreferenceTopNav from "./components/PreferenceTopNav";
import { preferenceTabs } from "./config/preferenceSchema";
import {
  commitSettingChange,
  settingValuesEqual,
} from "./services/preferenceSettings";
import type {
  PreferenceSetting,
  PreferenceStorageState,
  PreferenceTabId,
  SettingValue,
} from "./types/preferences";
import {
  resetContentScroll,
  scrollHighlightedSetting,
} from "./utils/preferenceScroll";
import {
  type PreferenceSearchResult,
  searchPreferenceSettings,
} from "./utils/preferenceSearch";

type PreferenceHighlightTarget = {
  settingId: string;
  token: number;
};

interface PreferenceHighlightSettingPayload {
  settingId: string;
}

interface AppMetadata {
  name: string;
  version: string;
}

/**
 * KlipKit 偏好设置（架构 1）：顶部横向胶囊导航 + 概览 Bento 仪表盘 + 分组卡片单列滚动。
 */
const Preference: FC = () => {
  const { t } = useTranslation("preferences");
  const settings = useSnapshot(settingsState) as Settings;
  const shouldReduceMotion = useReducedMotion();
  const reduceMotion = shouldReduceMotion === true;
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [activeTabId, setActiveTabId] = useState<PreferenceTabId>("overview");
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightTarget, setHighlightTarget] =
    useState<PreferenceHighlightTarget | null>(null);
  const [appMetadata, setAppMetadata] = useState<AppMetadata>({
    name: "",
    version: "",
  });
  const [storageState, setStorageState] =
    useState<PreferenceStorageState>("loading");
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null);
  const [storageLocation, setStorageLocation] =
    useState<StorageLocation | null>(null);
  const [backupImportTarget, setBackupImportTarget] =
    useState<BackupReceivedPayload | null>(null);

  const activeTab =
    preferenceTabs.find((tab) => {
      return tab.id === activeTabId;
    }) ?? preferenceTabs[0];
  const searchResults = useMemo(() => {
    return searchPreferenceSettings(searchQuery, t);
  }, [searchQuery, t]);

  const handleSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(event.target.value);
  };

  const handleTabSelect = (nextTabId: PreferenceTabId) => {
    setActiveTabId(nextTabId);
    resetContentScroll(contentRef.current);
  };

  const handlePickSearchResult = (result: PreferenceSearchResult) => {
    setActiveTabId(result.tab.id);
    setSearchQuery("");
    highlightSetting(result.setting.id);
  };

  /**
   * 切换到指定设置项所属标签页，并触发滚动高亮。
   */
  const highlightSetting = (settingId: string) => {
    const target = findPreferenceSettingWithTab(settingId);
    if (!target) return;

    setActiveTabId(target.tab.id);
    setSearchQuery("");
    setHighlightTarget((currentTarget) => {
      return {
        settingId,
        token: (currentTarget?.token ?? 0) + 1,
      };
    });
  };

  const handleSettingChange = async (
    setting: PreferenceSetting,
    value: SettingValue,
  ) => {
    if (!setting.path) return;

    const currentValue = setting.value?.(settings);
    if (currentValue === void 0) return;
    if (settingValuesEqual(currentValue, value)) return;

    try {
      await commitSettingChange(setting, value);
    } catch {
      // 错误 toast 已由 commands 层统一处理；设置镜像等待 Rust 事件回灌。
    }
  };

  const handleBackupReceived = (payload: BackupReceivedPayload) => {
    highlightSetting("backup.importHistory");
    setBackupImportTarget(payload);
  };

  const closeBackupImportModal = () => {
    setBackupImportTarget(null);
  };

  const handleBackupImported = (_result: ImportHistoryBackupResult) => {
    closeBackupImportModal();
    void initializeStorageUsage();
  };

  const handleActionComplete = (
    setting: PreferenceSetting,
    result?:
      | ChangeStorageLocationResult
      | CleanCacheResult
      | ExportHistoryBackupResult,
  ) => {
    if (result && "location" in result) {
      setStorageLocation(result.location);
      setStorageUsage(result.storageUsage);
      setStorageState("ready");
      return;
    }

    if (result && "storageUsage" in result) {
      setStorageUsage(result.storageUsage);
      setStorageState("ready");
      return;
    }

    if (
      setting.id.startsWith("localData.") ||
      setting.id.startsWith("backup.")
    ) {
      void initializeStorageUsage();
    }
  };

  const initializeStorageUsage = async () => {
    setStorageState("loading");

    try {
      const [usage, location] = await Promise.all([
        getStorageUsage(),
        getStorageLocation(),
      ]);

      setStorageUsage(usage);
      setStorageLocation(location);
      setStorageState("ready");
    } catch (error) {
      log.warn("load storage usage failed", error);
      setStorageState("error");
    }
  };

  const initializeAppMetadata = async () => {
    try {
      const [name, version] = await Promise.all([getName(), getVersion()]);

      setAppMetadata({ name, version });
    } catch (error) {
      log.warn("load app metadata failed", error);
    }
  };

  useMount(async () => {
    void initializeStorageUsage();
    void initializeAppMetadata();
    void preloadSourceApps();

    const pendingBackup = await takePendingBackup();

    if (pendingBackup) {
      handleBackupReceived(pendingBackup);
    }

    const pendingHighlight = await takePendingPreferenceHighlight();

    if (pendingHighlight) {
      highlightSetting(pendingHighlight);
    }
  });

  useTauriListen<BackupReceivedPayload>(
    TAURI_EVENT.BACKUP_RECEIVED,
    (event) => {
      handleBackupReceived(event.payload);
    },
  );

  useTauriListen<PreferenceHighlightSettingPayload>(
    TAURI_EVENT.PREFERENCE_HIGHLIGHT_SETTING,
    (event) => {
      highlightSetting(event.payload.settingId);
    },
  );

  useEffect(() => {
    if (!highlightTarget) return;

    const scrollTimer = window.setTimeout(
      () => {
        scrollHighlightedSetting(
          contentRef.current,
          highlightTarget.settingId,
          reduceMotion,
        );
      },
      reduceMotion ? 0 : 140,
    );
    const clearTimer = window.setTimeout(
      () => {
        setHighlightTarget((currentTarget) => {
          if (!currentTarget) return currentTarget;
          if (currentTarget.token !== highlightTarget.token) {
            return currentTarget;
          }

          return null;
        });
      },
      reduceMotion ? 1200 : 2200,
    );

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [highlightTarget, reduceMotion]);

  useEffect(() => {
    if (activeTabId !== "capture") return;

    void reloadSourceApps();
  }, [activeTabId]);

  if (!activeTab) return null;

  return (
    <div className="h-screen overflow-hidden bg-ant-layout text-ant-text">
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        className="flex h-full flex-col overflow-hidden bg-ant-layout"
        data-tauri-drag-region
        initial={{ opacity: 0, y: reduceMotion ? 0 : 6 }}
        transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
      >
        <PreferenceTopNav
          activeTabId={activeTabId}
          appName={appMetadata.name}
          appVersion={appMetadata.version}
          onPickSearchResult={handlePickSearchResult}
          onSearchChange={handleSearchChange}
          onTabSelect={handleTabSelect}
          searchQuery={searchQuery}
          searchResults={searchResults}
          shouldReduceMotion={reduceMotion}
        />

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ant-layout">
          <ScrollArea
            className="min-h-0 flex-1"
            contentClassName="px-6 py-5"
            data-tauri-drag-region
            ref={contentRef}
          >
            <AnimatePresence mode="wait">
              <motion.div
                animate={{ opacity: 1 }}
                className="mx-auto flex max-w-250 flex-col gap-5 pb-6"
                exit={{ opacity: 0 }}
                initial={{ opacity: 0 }}
                key={activeTabId}
                transition={{
                  duration: reduceMotion ? 0 : 0.12,
                  ease: "easeOut",
                }}
              >
                {activeTabId === "overview" ? (
                  <PreferenceBentoOverview
                    onChange={handleSettingChange}
                    onNavigateTab={handleTabSelect}
                    onStorageMutated={() => {
                      void initializeStorageUsage();
                    }}
                    settings={settings}
                    storageState={storageState}
                    storageUsage={storageUsage}
                  />
                ) : null}

                {activeTabId === "storage" ? (
                  <PreferenceAboutBrandCard
                    appName={appMetadata.name}
                    appVersion={appMetadata.version}
                    onStorageMutated={() => {
                      void initializeStorageUsage();
                    }}
                  />
                ) : null}

                {activeTab.sections.map((section) => {
                  return (
                    <PreferenceSection
                      highlightedSettingId={highlightTarget?.settingId ?? null}
                      highlightToken={highlightTarget?.token ?? 0}
                      key={section.id}
                      onActionComplete={handleActionComplete}
                      onChange={handleSettingChange}
                      section={section}
                      settings={settings}
                      shouldReduceMotion={reduceMotion}
                      storageLocation={storageLocation}
                    />
                  );
                })}
              </motion.div>
            </AnimatePresence>
          </ScrollArea>
        </main>
      </motion.div>

      <BackupImportModal
        onCancel={closeBackupImportModal}
        onImported={handleBackupImported}
        open={backupImportTarget !== null}
        target={backupImportTarget}
      />
    </div>
  );
};

/**
 * 从完整偏好设置 schema 中找到指定设置项及其所属标签页。
 */
function findPreferenceSettingWithTab(settingId: string) {
  for (const tab of preferenceTabs) {
    for (const section of tab.sections) {
      const setting = section.settings.find((item) => {
        return item.id === settingId;
      });
      if (!setting) continue;

      return { section, setting, tab };
    }
  }

  return null;
}

export default Preference;
