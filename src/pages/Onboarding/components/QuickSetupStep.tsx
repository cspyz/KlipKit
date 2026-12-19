import { Switch } from "antd";
import type { FC } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import PreferenceSettingControl from "@/pages/Preference/components/settingControls/PreferenceSettingControl";
import { findPreferenceSetting } from "@/pages/Preference/config/preferenceSchema";
import { commitSettingChange } from "@/pages/Preference/services/preferenceSettings";
import type {
  PreferenceSetting,
  SettingValue,
} from "@/pages/Preference/types/preferences";
import { settingsState } from "@/stores/settings";
import type { AccentColor, Settings, Theme } from "@/types/settings";
import { cn } from "@/utils/cn";

const THEME_OPTIONS: ReadonlyArray<{
  icon: string;
  labelKey: string;
  value: Theme;
}> = [
  { icon: "i-lucide:monitor", labelKey: "quickSetup.themeAuto", value: "auto" },
  { icon: "i-lucide:sun", labelKey: "quickSetup.themeLight", value: "light" },
  { icon: "i-lucide:moon", labelKey: "quickSetup.themeDark", value: "dark" },
];

const ACCENT_OPTIONS: ReadonlyArray<{
  color: string;
  labelKey: string;
  value: AccentColor;
}> = [
  { color: "#4F46E5", labelKey: "quickSetup.accentIndigo", value: "indigo" },
  { color: "#0D9488", labelKey: "quickSetup.accentTeal", value: "teal" },
  {
    color: "#EA580C",
    labelKey: "quickSetup.accentVermilion",
    value: "vermilion",
  },
  {
    color: "#475569",
    labelKey: "quickSetup.accentGraphite",
    value: "graphite",
  },
];

const THEME_SETTING = findPreferenceSetting("appearance.theme");
const ACCENT_SETTING = findPreferenceSetting("appearance.accentColor");
const OPEN_CLIPBOARD_SETTING = findPreferenceSetting("shortcuts.openClipboard");
const WIN_V_SETTING = findPreferenceSetting("shortcuts.winV");
const COMPACT_MODE_SETTING = findPreferenceSetting("appearance.compactMode");
const PLAIN_DEFAULT_SETTING = findPreferenceSetting("paste.plainDefault");

/**
 * 首次启动第 1 步：个性化快配（外观主题、品牌强调色、唤起快捷键、密度与纯文本体验）。
 */
const QuickSetupStep: FC = () => {
  const { t } = useTranslation("onboarding");
  const settings = useSnapshot(settingsState) as Settings;
  const activeTheme = settings.appearance.theme;
  const activeAccent = settings.appearance.accentColor ?? "indigo";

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
          {t("quickSetup.title")}
        </h1>
        <p className="m-0 text-ant-secondary text-sm">
          {t("quickSetup.description")}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <section className="flex flex-col gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
              <i aria-hidden="true" className="i-lucide:sun-moon text-sm!" />
            </span>
            <h2 className="m-0 font-semibold text-ant-text text-sm">
              {t("quickSetup.themeCardTitle")}
            </h2>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {THEME_OPTIONS.map((option) => {
              const selected = activeTheme === option.value;
              return (
                <button
                  className={cn(
                    "flex cursor-pointer flex-col items-center gap-1.5 rounded-2 border p-2.5 text-xs transition-colors",
                    selected
                      ? "border-ant-primary bg-ant-primary-bg font-medium text-ant-primary"
                      : "border-ant-border-secondary bg-ant-fill-quaternary text-ant-secondary hover:border-ant-primary/40 hover:text-ant-text",
                  )}
                  key={option.value}
                  onClick={() => {
                    void handleChange(THEME_SETTING, option.value);
                  }}
                  type="button"
                >
                  <i
                    aria-hidden="true"
                    className={cn(option.icon, "text-base!")}
                  />
                  <span>{t(option.labelKey)}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
              <i aria-hidden="true" className="i-lucide:palette text-sm!" />
            </span>
            <h2 className="m-0 font-semibold text-ant-text text-sm">
              {t("quickSetup.accentCardTitle")}
            </h2>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {ACCENT_OPTIONS.map((option) => {
              const selected = activeAccent === option.value;
              return (
                <button
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-2 border px-3 py-2 text-xs transition-colors",
                    selected
                      ? "border-ant-primary bg-ant-primary-bg font-medium text-ant-primary"
                      : "border-ant-border-secondary bg-ant-fill-quaternary text-ant-text hover:border-ant-primary/40",
                  )}
                  key={option.value}
                  onClick={() => {
                    void handleChange(ACCENT_SETTING, option.value);
                  }}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className="size-3.5 shrink-0 rounded-full ring-2 ring-ant-container"
                    style={{ backgroundColor: option.color }}
                  />
                  <span className="truncate">{t(option.labelKey)}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
              <i aria-hidden="true" className="i-lucide:keyboard text-sm!" />
            </span>
            <h2 className="m-0 font-semibold text-ant-text text-sm">
              {t("quickSetup.shortcutCardTitle")}
            </h2>
          </div>

          <div className="flex flex-col gap-2.5">
            {OPEN_CLIPBOARD_SETTING ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-ant-secondary text-xs">
                  {t("quickSetup.openClipboardLabel")}
                </span>
                <PreferenceSettingControl
                  disabled={false}
                  onChange={handleChange}
                  setting={OPEN_CLIPBOARD_SETTING}
                  settings={settings}
                  value={OPEN_CLIPBOARD_SETTING.value?.(settings)}
                />
              </div>
            ) : null}

            {WIN_V_SETTING ? (
              <div className="flex items-center justify-between gap-2 border-ant-border-secondary/70 border-t pt-2.5">
                <div className="flex flex-col">
                  <span className="font-medium text-ant-text text-xs">
                    {t("quickSetup.winVLabel")}
                  </span>
                  <span className="text-[11px] text-ant-tertiary">
                    {t("quickSetup.winVDesc")}
                  </span>
                </div>
                <Switch
                  checked={settings.shortcuts.winV}
                  onChange={(checked) => {
                    void handleChange(WIN_V_SETTING, checked);
                  }}
                  size="small"
                />
              </div>
            ) : null}
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-3 border border-ant-border-secondary bg-ant-container p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-2 bg-ant-primary-bg text-ant-primary">
              <i aria-hidden="true" className="i-lucide:sparkles text-sm!" />
            </span>
            <h2 className="m-0 font-semibold text-ant-text text-sm">
              {t("quickSetup.experienceCardTitle")}
            </h2>
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="font-medium text-ant-text text-xs">
                  {t("quickSetup.compactModeLabel")}
                </span>
                <span className="text-[11px] text-ant-tertiary">
                  {t("quickSetup.compactModeDesc")}
                </span>
              </div>
              <Switch
                checked={settings.appearance.compactMode}
                onChange={(checked) => {
                  void handleChange(COMPACT_MODE_SETTING, checked);
                }}
                size="small"
              />
            </div>

            <div className="flex items-center justify-between gap-2 border-ant-border-secondary/70 border-t pt-2.5">
              <div className="flex flex-col">
                <span className="font-medium text-ant-text text-xs">
                  {t("quickSetup.plainPasteLabel")}
                </span>
                <span className="text-[11px] text-ant-tertiary">
                  {t("quickSetup.plainPasteDesc")}
                </span>
              </div>
              <Switch
                checked={settings.clipboard.content.pastePlain}
                onChange={(checked) => {
                  void handleChange(PLAIN_DEFAULT_SETTING, checked);
                }}
                size="small"
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default QuickSetupStep;
