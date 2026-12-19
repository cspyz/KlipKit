import { Switch } from "antd";
import type { FC } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import PreferenceSettingControl from "@/pages/Preference/components/settingControls/PreferenceSettingControl";
import {
  findPreferenceSectionSettings,
  findPreferenceSetting,
} from "@/pages/Preference/config/preferenceSchema";
import { commitSettingChange } from "@/pages/Preference/services/preferenceSettings";
import type {
  PreferenceSetting,
  SettingValue,
} from "@/pages/Preference/types/preferences";
import { translatePreferenceSetting } from "@/pages/Preference/utils/preferenceI18n";
import { settingsState } from "@/stores/settings";
import type { AccentColor, Settings } from "@/types/settings";
import { isWin } from "@/utils/is";
import { formatShortcutDisplay } from "@/utils/shortcut";

const PERMISSION_SETTINGS = findPreferenceSectionSettings("permissions");
const AUTO_START_SETTING = findPreferenceSetting("control.autoStart");
const REDACT_SECRETS_SETTING = findPreferenceSetting("sensitive.redactSecrets");

const ACCENT_DOT_COLORS: Record<AccentColor, string> = {
  graphite: "#475569",
  indigo: "#4F46E5",
  teal: "#0D9488",
  vermilion: "#EA580C",
};

/**
 * 首次启动第 2 步：权限与常驻配置 + 实时配置概览与快捷提示。
 */
const ReadyStep: FC = () => {
  const { t } = useTranslation("onboarding");
  const { t: tPref } = useTranslation("preferences");
  const settings = useSnapshot(settingsState) as Settings;
  const accent = settings.appearance.accentColor ?? "indigo";
  const openShortcut = formatShortcutDisplay(
    settings.shortcuts.openClipboard,
    " ",
  );

  const handleChange = async (
    setting: PreferenceSetting | null,
    value: SettingValue,
  ) => {
    if (!setting) return;
    await commitSettingChange(setting, value);
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-206 flex-col justify-center gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 font-semibold text-ant-text text-xl">
          {t("ready.title")}
        </h1>
        <p className="m-0 text-ant-secondary text-sm">
          {t("ready.description")}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <section className="flex flex-col gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
                <i
                  aria-hidden="true"
                  className="i-lucide:shield-check text-sm!"
                />
              </span>
              <h2 className="m-0 font-semibold text-ant-text text-sm">
                {t("ready.permissionsTitle")}
              </h2>
            </div>
            {isWin ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-ant-success-bg px-2 py-0.5 font-medium text-[11px] text-ant-success">
                <i aria-hidden="true" className="i-lucide:check-circle-2" />
                <span>{t("ready.windowsReadyBadge")}</span>
              </span>
            ) : null}
          </div>

          <div className="flex flex-col gap-2.5">
            {PERMISSION_SETTINGS.map((setting) => {
              return (
                <div
                  className="flex items-center justify-between gap-2 rounded-2 border border-ant-border-secondary/80 bg-ant-fill-quaternary px-3 py-2"
                  key={setting.id}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-ant-text text-xs">
                      {translatePreferenceSetting(tPref, setting, "title")}
                    </div>
                  </div>
                  <PreferenceSettingControl
                    disabled={false}
                    onChange={handleChange}
                    setting={setting}
                    settings={settings}
                    value={setting.value?.(settings)}
                  />
                </div>
              );
            })}

            <div className="flex items-center justify-between gap-2 border-ant-border-secondary/70 border-t pt-2.5">
              <div className="flex flex-col">
                <span className="font-medium text-ant-text text-xs">
                  {t("ready.autoStartLabel")}
                </span>
                <span className="text-[11px] text-ant-tertiary">
                  {t("ready.autoStartDesc")}
                </span>
              </div>
              <Switch
                checked={settings.general.autoStart}
                onChange={(checked) => {
                  void handleChange(AUTO_START_SETTING, checked);
                }}
                size="small"
              />
            </div>

            <div className="flex items-center justify-between gap-2 border-ant-border-secondary/70 border-t pt-2.5">
              <div className="flex flex-col">
                <span className="font-medium text-ant-text text-xs">
                  {t("ready.redactSecretsLabel")}
                </span>
                <span className="text-[11px] text-ant-tertiary">
                  {t("ready.redactSecretsDesc")}
                </span>
              </div>
              <Switch
                checked={settings.clipboard.sensitive.redactSecrets}
                onChange={(checked) => {
                  void handleChange(REDACT_SECRETS_SETTING, checked);
                }}
                size="small"
              />
            </div>
          </div>
        </section>

        <section className="flex flex-col justify-between gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
                <i aria-hidden="true" className="i-lucide:rocket text-sm!" />
              </span>
              <h2 className="m-0 font-semibold text-ant-text text-sm">
                {t("ready.summaryTitle")}
              </h2>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-2 border border-ant-border-secondary/80 bg-ant-fill-quaternary px-3 py-2">
                <div className="text-[11px] text-ant-tertiary">
                  {t("ready.summaryTheme")}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 font-medium text-ant-text text-xs">
                  <span
                    aria-hidden="true"
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: ACCENT_DOT_COLORS[accent] }}
                  />
                  <span>
                    {t(
                      `quickSetup.theme${settings.appearance.theme.charAt(0).toUpperCase()}${settings.appearance.theme.slice(1)}`,
                    )}
                  </span>
                </div>
              </div>

              <div className="rounded-2 border border-ant-border-secondary/80 bg-ant-fill-quaternary px-3 py-2">
                <div className="text-[11px] text-ant-tertiary">
                  {t("ready.summaryShortcut")}
                </div>
                <div className="mt-0.5 truncate font-medium font-mono text-ant-primary text-xs">
                  {openShortcut || "--"}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 border-ant-border-secondary/70 border-t pt-2.5">
              <div className="font-medium text-ant-secondary text-xs">
                {t("ready.tipsTitle")}
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-ant-secondary">
                  {t("ready.tipPaste")}
                </span>
                <kbd className="rounded-1 border border-ant-border-secondary bg-ant-fill-quaternary px-1.5 py-0.5 font-mono text-[11px] text-ant-text">
                  Enter
                </kbd>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-ant-secondary">
                  {t("ready.tipPlain")}
                </span>
                <kbd className="rounded-1 border border-ant-border-secondary bg-ant-fill-quaternary px-1.5 py-0.5 font-mono text-[11px] text-ant-text">
                  {formatShortcutDisplay("CmdOrCtrl+Enter", " ")}
                </kbd>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-ant-secondary">
                  {t("ready.tipPreview")}
                </span>
                <kbd className="rounded-1 border border-ant-border-secondary bg-ant-fill-quaternary px-1.5 py-0.5 font-mono text-[11px] text-ant-text">
                  Space
                </kbd>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-2 bg-ant-fill-quaternary px-3 py-2 text-[11px] text-ant-secondary">
            <i
              aria-hidden="true"
              className="i-lucide:database-backup shrink-0 text-ant-primary text-sm!"
            />
            <span>{t("ready.legacyHint")}</span>
          </div>
        </section>
      </div>
    </div>
  );
};

export default ReadyStep;
