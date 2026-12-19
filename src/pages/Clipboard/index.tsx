import { useMount } from "ahooks";
import { Button } from "antd";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  clearPasteStack,
  getClipboardListenStatus,
  getPasteStackState,
  pasteNextFromStack,
  removePasteStackItem,
  resumeClipboardListen,
  setPasteStackConfig,
} from "@/commands";
import CustomIconButton from "@/components/CustomIconButton";
import Tooltip from "@/components/Tooltip";
import { TAURI_EVENT } from "@/constants/events";
import { useClipboardWindowEditableFocus } from "@/hooks/useClipboardWindowEditableFocus";
import { useTauriListen } from "@/hooks/useTauriListen";
import type {
  ListenStatusPayload,
  PasteStackSnapshot,
} from "@/types/clipboard";
import Footer from "./components/Footer";
import Group from "./components/Group";
import Header from "./components/Header";
import List from "./components/List";

const formatRemainingCountdown = (
  pausedUntil: number | null,
  nowMs: number,
) => {
  if (pausedUntil === null) return null;
  const diffSec = Math.max(0, Math.ceil((pausedUntil - nowMs) / 1000));
  const min = Math.floor(diffSec / 60);
  const sec = diffSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};

const Clipboard = () => {
  useClipboardWindowEditableFocus();

  const { t } = useTranslation("clipboard");
  const [listenStatus, setListenStatus] = useState<ListenStatusPayload>({
    isPaused: false,
    pausedUntil: null,
  });
  const [pasteStack, setPasteStack] = useState<PasteStackSnapshot>({
    count: 0,
    enabled: false,
    fifo: true,
    items: [],
    previews: [],
  });
  const [pasteStackExpanded, setPasteStackExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useMount(() => {
    void getClipboardListenStatus().then(setListenStatus);
    void getPasteStackState().then(setPasteStack);
  });

  useTauriListen<ListenStatusPayload>(
    TAURI_EVENT.CLIPBOARD_LISTEN_STATUS,
    (event) => {
      setListenStatus(event.payload);
      setNowMs(Date.now());
    },
  );

  useTauriListen<PasteStackSnapshot>(
    TAURI_EVENT.PASTE_STACK_UPDATED,
    (event) => {
      setPasteStack(event.payload);
    },
  );

  useEffect(() => {
    if (!listenStatus.isPaused || listenStatus.pausedUntil === null) return;

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [listenStatus.isPaused, listenStatus.pausedUntil]);

  const countdown = formatRemainingCountdown(listenStatus.pausedUntil, nowMs);
  const showPasteStackBar = pasteStack.enabled || pasteStack.count > 0;

  return (
    <div
      className="flex size-screen flex-row overflow-hidden bg-ant-layout text-ant-text"
      data-tauri-drag-region
    >
      <Group />

      <div
        className="flex min-w-0 flex-1 flex-col overflow-hidden bg-ant-layout"
        data-tauri-drag-region
      >
        <Header
          listenStatus={listenStatus}
          pasteStackEnabled={pasteStack.enabled}
        />

        {listenStatus.isPaused ? (
          <div className="mx-2.5 mb-1.5 flex items-center justify-between gap-2 rounded-2 border border-ant-warning-border bg-ant-warning-bg px-2.5 py-1 text-xs">
            <div className="flex min-w-0 items-center gap-1.5 text-ant-warning">
              <i
                aria-hidden="true"
                className="i-lucide:pause-circle shrink-0 text-sm!"
              />
              <span className="truncate font-medium">
                {countdown
                  ? t("listenBanner.pausedTimed", { countdown })
                  : t("listenBanner.pausedIndefinite")}
              </span>
            </div>
            <Button
              onClick={() => {
                void resumeClipboardListen();
              }}
              size="small"
              type="link"
            >
              {t("listenBanner.resume")}
            </Button>
          </div>
        ) : null}

        {showPasteStackBar ? (
          <div className="mx-2.5 mb-1.5 flex flex-col gap-1 rounded-2 border border-ant-primary-border bg-ant-primary-bg px-2.5 py-1.5 text-xs">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <i
                  aria-hidden="true"
                  className="i-lucide:layers shrink-0 text-ant-primary text-sm!"
                />
                <span className="truncate font-medium text-ant-text">
                  {t("pasteStack.title", { count: pasteStack.count })}
                </span>
                <Tooltip
                  title={
                    pasteStack.fifo
                      ? t("pasteStack.modeFifoTip")
                      : t("pasteStack.modeLifoTip")
                  }
                >
                  <Button
                    onClick={() => {
                      void setPasteStackConfig(void 0, !pasteStack.fifo);
                    }}
                    size="small"
                    type="default"
                  >
                    {pasteStack.fifo ? "FIFO" : "LIFO"}
                  </Button>
                </Tooltip>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {pasteStack.count > 0 ? (
                  <Tooltip
                    title={t(
                      pasteStackExpanded
                        ? "pasteStack.collapseQueue"
                        : "pasteStack.expandQueue",
                    )}
                  >
                    <CustomIconButton
                      aria-label={t(
                        pasteStackExpanded
                          ? "pasteStack.collapseQueue"
                          : "pasteStack.expandQueue",
                      )}
                      icon={
                        <i
                          aria-hidden="true"
                          className={
                            pasteStackExpanded
                              ? "i-lucide:chevron-up text-sm!"
                              : "i-lucide:chevron-down text-sm!"
                          }
                        />
                      }
                      onClick={() => {
                        setPasteStackExpanded((prev) => !prev);
                      }}
                      size="small"
                      type="text"
                    />
                  </Tooltip>
                ) : null}
                <Tooltip title={t("pasteStack.pasteNext")}>
                  <CustomIconButton
                    aria-label={t("pasteStack.pasteNext")}
                    disabled={pasteStack.count === 0}
                    icon={
                      <i
                        aria-hidden="true"
                        className="i-lucide:clipboard-paste text-sm!"
                      />
                    }
                    onClick={() => {
                      void pasteNextFromStack();
                    }}
                    size="small"
                    type="primary"
                  />
                </Tooltip>
                <Tooltip title={t("pasteStack.clear")}>
                  <CustomIconButton
                    aria-label={t("pasteStack.clear")}
                    disabled={pasteStack.count === 0}
                    icon={
                      <i
                        aria-hidden="true"
                        className="i-lucide:eraser text-sm!"
                      />
                    }
                    onClick={() => {
                      void clearPasteStack();
                    }}
                    size="small"
                    type="text"
                  />
                </Tooltip>
                <Tooltip title={t("pasteStack.close")}>
                  <CustomIconButton
                    aria-label={t("pasteStack.close")}
                    icon={
                      <i aria-hidden="true" className="i-lucide:x text-sm!" />
                    }
                    onClick={() => {
                      setPasteStackExpanded(false);
                      void setPasteStackConfig(false);
                    }}
                    size="small"
                    type="text"
                  />
                </Tooltip>
              </div>
            </div>

            {pasteStackExpanded &&
            pasteStack.previews &&
            pasteStack.previews.length > 0 ? (
              <div className="flex max-h-28 flex-col gap-1 overflow-y-auto border-ant-primary-border/40 border-t pt-1">
                {pasteStack.previews.map((entry, idx) => {
                  return (
                    <div
                      className="flex items-center justify-between gap-1.5 rounded-1 bg-ant-container/80 px-1.5 py-0.5 text-[11px]"
                      key={entry.id}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-ant-primary/15 font-medium text-[10px] text-ant-primary tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="truncate text-ant-text">
                          {entry.label}
                        </span>
                      </div>
                      <Tooltip title={t("pasteStack.removeItem")}>
                        <CustomIconButton
                          aria-label={t("pasteStack.removeItem")}
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:x text-xs!"
                            />
                          }
                          onClick={() => {
                            void removePasteStackItem(entry.id);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        <List />

        <Footer />
      </div>
    </div>
  );
};

export default Clipboard;
