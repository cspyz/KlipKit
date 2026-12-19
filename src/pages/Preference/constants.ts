/* @unocss-include */
import type { PreferenceTabId } from "./types/preferences";

export const APP_NAME_PLACEHOLDER = "KlipKit";

export const STORAGE_WARNING_BYTES = 1024 * 1024 * 1024;
export const STORAGE_ERROR_BYTES = 2 * 1024 * 1024 * 1024;

interface PreferenceTabMeta {
  activeClass: string;
  icon: string;
}

export const PREFERENCE_TAB_META: Record<PreferenceTabId, PreferenceTabMeta> = {
  appearance: {
    activeClass: "bg-ant-primary text-ant-light-solid",
    icon: "i-lucide:palette",
  },
  capture: {
    activeClass: "bg-ant-primary text-ant-light-solid",
    icon: "i-lucide:radar",
  },
  overview: {
    activeClass: "bg-ant-primary text-ant-light-solid",
    icon: "i-lucide:layout-dashboard",
  },
  shortcuts: {
    activeClass: "bg-ant-primary text-ant-light-solid",
    icon: "i-lucide:keyboard",
  },
  storage: {
    activeClass: "bg-ant-primary text-ant-light-solid",
    icon: "i-lucide:hard-drive",
  },
};
