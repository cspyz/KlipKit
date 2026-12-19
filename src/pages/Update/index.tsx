import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useMount } from "ahooks";
import { Button, Progress } from "antd";
import type { FC } from "react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  checkForUpdates,
  downloadUpdate,
  hideWindow,
  installUpdate,
  openExternalUrl,
  skipUpdateVersion,
  type UpdateDownloadProgress,
  type UpdateMetadata,
} from "@/commands";
import KlipKitLogo from "@/components/KlipKitLogo";
import { TAURI_EVENT } from "@/constants/events";
import { GITHUB_URL } from "@/constants/urls";
import { WINDOW_LABEL } from "@/constants/windows";
import { useTauriListen } from "@/hooks/useTauriListen";
import { log } from "@/utils/log";

type UpdateViewState =
  | "idle"
  | "checking"
  | "available"
  | "latest"
  | "downloading"
  | "downloaded"
  | "error";

type UpdateErrorPhase = "checking" | "updating";

interface WindowVisibilityPayload {
  label: string;
  visible: boolean;
}

const PROGRESS_INDETERMINATE_PERCENT = 82;
const RELEASES_URL = `${GITHUB_URL}/releases`;

/**
 * 独立软件更新窗口。Rust updater 负责检查、签名校验和安装，React 负责渲染状态与 GitHub Releases 兜底入口。
 */
const Update: FC = () => {
  const { t } = useTranslation(["update", "common"]);
  const [state, setState] = useState<UpdateViewState>("idle");
  const [currentVersion, setCurrentVersion] = useState("");
  const [update, setUpdate] = useState<UpdateMetadata | null>(null);
  const [progress, setProgress] = useState<UpdateDownloadProgress>({
    downloaded: 0,
    progress: null,
    total: null,
  });
  const checkingRef = useRef(false);
  const [errorPhase, setErrorPhase] = useState<UpdateErrorPhase>("checking");
  const [errorMessage, setErrorMessage] = useState("");
  const statusText = resolveStatusText(t, state, errorPhase);
  const description = resolveDescription(
    t,
    state,
    currentVersion,
    update,
    errorPhase,
  );
  const progressPercent = resolveProgressPercent(state, progress.progress);
  const showReleaseNotesLink =
    update !== null && (state === "available" || state === "downloaded");
  const showProgress = state === "checking" || state === "downloading";

  const progressLabel = useMemo(() => {
    if (state !== "downloading") return "";
    if (!progress.total) return "";

    return `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`;
  }, [progress.downloaded, progress.total, state]);

  const checkUpdates = async () => {
    if (checkingRef.current) return;

    checkingRef.current = true;
    setState("checking");
    setErrorPhase("checking");
    setErrorMessage("");
    setUpdate(null);
    setProgress({ downloaded: 0, progress: null, total: null });

    try {
      const status = await checkForUpdates();
      setCurrentVersion(status.currentVersion);
      setUpdate(status.update);
      setState(status.update ? "available" : "latest");
    } catch (error) {
      log.warn("check for updates failed", error);
      setErrorPhase("checking");
      setState("error");
      setErrorMessage(resolveUnknownError(error));
    } finally {
      checkingRef.current = false;
    }
  };

  const downloadCurrentUpdate = async () => {
    if (!update) return;

    setState("downloading");
    setErrorPhase("updating");
    setErrorMessage("");
    setProgress({ downloaded: 0, progress: 0, total: null });

    try {
      const nextUpdate = await downloadUpdate(update.version);
      setUpdate(nextUpdate);
      setState("downloaded");
      setProgress({
        downloaded: progress.total ?? progress.downloaded,
        progress: 1,
        total: progress.total,
      });
    } catch (error) {
      log.warn("download update failed", error);
      setErrorPhase("updating");
      setState("error");
      setErrorMessage(resolveUnknownError(error));
    }
  };

  const installCurrentUpdate = async () => {
    if (!update) return;

    try {
      await installUpdate(update.version);
    } catch (error) {
      log.warn("install update failed", error);
      setErrorPhase("updating");
      setState("error");
      setErrorMessage(resolveUnknownError(error));
    }
  };

  const skipCurrentVersion = async () => {
    if (!update) return;

    try {
      const status = await skipUpdateVersion(update.version);
      setUpdate(status.update);
      setState("latest");
    } catch (error) {
      log.warn("skip update failed", error);
      setState("error");
      setErrorMessage(resolveUnknownError(error));
    }
  };

  const closeWindow = async () => {
    await hideWindow(getCurrentWebviewWindow().label);
  };

  const openReleaseNotes = async () => {
    if (!update) return;

    try {
      await openExternalUrl(resolveReleaseNotesUrl(update.version));
    } catch (error) {
      log.warn("open update release notes failed", error);
    }
  };

  const openReleasesPage = async () => {
    try {
      await openExternalUrl(RELEASES_URL);
    } catch (error) {
      log.warn("open releases page failed", error);
    }
  };

  useMount(async () => {
    try {
      const version = await getVersion();
      setCurrentVersion((prev) => {
        return prev || version;
      });
    } catch {
      // ignore version lookup fallback error
    }

    await checkUpdates();
  });

  useTauriListen<WindowVisibilityPayload>(
    TAURI_EVENT.WINDOW_VISIBILITY,
    (event) => {
      if (event.payload.label !== WINDOW_LABEL.UPDATE) return;
      if (!event.payload.visible) return;

      void checkUpdates();
    },
  );

  useTauriListen<UpdateDownloadProgress>(
    TAURI_EVENT.UPDATE_PROGRESS,
    (event) => {
      setProgress(event.payload);
    },
  );

  return (
    <div className="flex h-screen bg-ant-layout p-4 text-ant-text">
      <main className="flex min-h-0 flex-1 flex-col rounded-3 border border-ant-border-secondary bg-ant-container p-5 shadow-2xs">
        <div className="flex min-h-0 items-start gap-4">
          <div className="shrink-0 pt-0.5">
            <KlipKitLogo size={44} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="m-0 truncate font-semibold text-ant-text text-base leading-snug">
                {statusText}
              </h1>
              {currentVersion ? (
                <span className="shrink-0 rounded-full bg-ant-fill-tertiary px-2 py-0.5 font-mono text-[11px] text-ant-secondary">
                  v{currentVersion}
                </span>
              ) : null}
            </div>
            <p className="mt-1.5 mb-0 text-ant-secondary text-xs leading-relaxed">
              {description}
            </p>

            {showReleaseNotesLink ? (
              <Button
                className="mt-1 h-auto p-0 text-xs"
                onClick={openReleaseNotes}
                type="link"
              >
                {t("update:actions.releaseNotes")}
              </Button>
            ) : null}

            {state === "error" && errorMessage ? (
              <p className="mt-2 mb-0 line-clamp-2 rounded-1.5 bg-ant-error-bg/60 px-2.5 py-1.5 text-ant-error text-xs leading-relaxed">
                {errorMessage}
              </p>
            ) : null}

            {showProgress ? (
              <div className="mt-3">
                <Progress
                  percent={progressPercent}
                  showInfo={false}
                  size={["100%", 8]}
                  status={state === "checking" ? "active" : "normal"}
                />
                {progressLabel ? (
                  <p className="mt-1.5 mb-0 font-mono text-ant-secondary text-xs">
                    {progressLabel}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <footer className="mt-auto flex shrink-0 items-center gap-2 border-ant-border-secondary/60 border-t pt-3.5">
          {state === "available" ? (
            <Button onClick={skipCurrentVersion} size="small">
              {t("update:actions.skip")}
            </Button>
          ) : null}

          {state === "error" || state === "latest" ? (
            <Button
              icon={
                <i
                  aria-hidden="true"
                  className="i-lucide:external-link text-xs!"
                />
              }
              onClick={openReleasesPage}
              size="small"
              type="text"
            >
              {t("update:actions.openReleases")}
            </Button>
          ) : null}

          <span className="mr-auto" />

          {state === "available" ? (
            <Button onClick={closeWindow} size="small">
              {t("update:actions.later")}
            </Button>
          ) : null}

          {state === "checking" || state === "downloading" ? (
            <Button onClick={closeWindow} size="small">
              {t("update:actions.cancel")}
            </Button>
          ) : null}

          {state === "idle" || state === "error" ? (
            <Button onClick={checkUpdates} size="small">
              {t("update:actions.checkAgain")}
            </Button>
          ) : null}

          {state === "latest" || state === "error" ? (
            <Button onClick={closeWindow} size="small" type="primary">
              {t("update:actions.ok")}
            </Button>
          ) : null}

          {state === "available" ? (
            <Button onClick={downloadCurrentUpdate} size="small" type="primary">
              {t("update:actions.download")}
            </Button>
          ) : null}

          {state === "downloaded" ? (
            <Button onClick={installCurrentUpdate} size="small" type="primary">
              {t("update:actions.install")}
            </Button>
          ) : null}
        </footer>
      </main>
    </div>
  );
};

function resolveStatusText(
  t: ReturnType<typeof useTranslation<["update", "common"]>>["t"],
  state: UpdateViewState,
  errorPhase: UpdateErrorPhase,
) {
  if (state === "error") {
    return t(
      errorPhase === "checking"
        ? "update:status.checkError"
        : "update:status.updateError",
    );
  }

  return t(`update:status.${state}`);
}

function resolveDescription(
  t: ReturnType<typeof useTranslation<["update", "common"]>>["t"],
  state: UpdateViewState,
  currentVersion: string,
  update: UpdateMetadata | null,
  errorPhase: UpdateErrorPhase,
) {
  if (state === "available" && update) {
    return t("update:description.available", {
      currentVersion,
      version: update.version,
    });
  }

  if (state === "checking") return t("update:description.checking");
  if (state === "downloading") {
    return t("update:description.downloading", {
      version: update?.version ?? "",
    });
  }
  if (state === "downloaded") return t("update:description.downloaded");
  if (state === "error") {
    return t(
      errorPhase === "checking"
        ? "update:description.checkError"
        : "update:description.updateError",
    );
  }
  if (state === "latest") {
    return t("update:description.latest", { currentVersion });
  }

  return t("update:description.idle");
}

function resolveProgressPercent(
  state: UpdateViewState,
  progress: number | null,
) {
  if (state === "checking") return PROGRESS_INDETERMINATE_PERCENT;
  if (state !== "downloading") return 0;
  if (progress === null) return 12;

  return Math.round(progress * 100);
}

function resolveReleaseNotesUrl(version: string) {
  const tag = version.startsWith("v") ? version : `v${version}`;

  return `${GITHUB_URL}/releases/tag/${tag}`;
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;

  const kb = value / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;

  return `${(kb / 1024).toFixed(1)} MB`;
}

function resolveUnknownError(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }

  return String(error);
}

export default Update;
