import { convertFileSrc } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useEventListener, useMount, useUnmount } from "ahooks";
import { Button, Empty, Input, Modal, Slider, Spin } from "antd";
import type {
  FC,
  PointerEvent as ReactPointerEvent,
  SyntheticEvent,
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  copyClipboardImageBase64,
  copyPlainTextToClipboard,
  cropClipboardImageItem,
  decodeClipboardImageQr,
  deleteClipboardItem,
  flipClipboardImageItem,
  getImageViewerItem,
  hideWindow,
  listClipboardGroups,
  listImageViewerIds,
  openExternalUrl,
  openImageInDefaultApp,
  readClipboardImageDataUrl,
  recognizeClipboardImageText,
  revealClipboardItem,
  saveClipboardImageToFile,
  saveEncodedImageToFile,
  setImageViewerAlwaysOnTop,
  setImageViewerPinMode,
  setWindowOpacity,
  toggleClipboardItemFavorite,
  toggleClipboardItemPinned,
  updateClipboardItemGroup,
  updateClipboardItemNote,
  writeToClipboard,
} from "@/commands";
import ClipboardGroupIcon from "@/components/ClipboardGroupIcon";
import CustomIconButton from "@/components/CustomIconButton";
import Dropdown, { type DropdownMenuItems } from "@/components/Dropdown";
import Popover from "@/components/Popover";
import Tooltip from "@/components/Tooltip";
import { TAURI_EVENT } from "@/constants/events";
import { WINDOW_LABEL } from "@/constants/windows";
import { useKeyboardEvent } from "@/hooks/useKeyboardEvent";
import { useTauriListen } from "@/hooks/useTauriListen";
import type {
  ClipboardGroupRecord,
  ClipboardItemQuery,
  ImageCropMode,
  ImageCropRect,
  ImageViewerPayload,
} from "@/types/clipboard";
import { cn } from "@/utils/cn";
import { getMessageApi } from "@/utils/feedback";
import { formatBytes } from "@/utils/format";
import { isMac } from "@/utils/is";
import { log } from "@/utils/log";
import {
  ImageAnnotatorCanvas,
  ImageAnnotatorToolbar,
  useImageAnnotator,
} from "./ImageAnnotator";
import { encodeImageToDataUrl } from "./imageExport";

interface Point2D {
  x: number;
  y: number;
}

interface Size2D {
  height: number;
  width: number;
}

interface PanSession {
  originOffsetX: number;
  originOffsetY: number;
  pointerId: number;
  startX: number;
  startY: number;
}

interface CropDragSession {
  currentX: number;
  currentY: number;
  pointerId: number;
  startX: number;
  startY: number;
}

interface CropViewportBox {
  height: number;
  left: number;
  naturalRect: ImageCropRect;
  top: number;
  width: number;
}

interface BeforeDestroyPayload {
  label: string;
}

interface WindowVisibilityPayload {
  label: string;
  visible: boolean;
}

interface ImageViewerShowPayload {
  itemId: string;
  query?: ClipboardItemQuery;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const ZOOM_STEP_FACTOR = 1.25;
const WHEEL_SENSITIVITY = 0.0015;
const VIEWPORT_PADDING = 32;
const MIN_CROP_NATURAL_SIZE = 4;
const UNGROUPED_KEY = "__ungrouped__";
const HTTP_URL_RE = /^https?:\/\/\S+$/i;

const clampScale = (value: number) => {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
};

const computeFitScale = (
  viewport: Size2D,
  natural: Size2D | null,
  rotation: number,
) => {
  if (!natural || natural.width <= 0 || natural.height <= 0) return 1;
  if (viewport.width <= 0 || viewport.height <= 0) return 1;

  const swapped = rotation % 180 !== 0;
  const effectiveWidth = swapped ? natural.height : natural.width;
  const effectiveHeight = swapped ? natural.width : natural.height;

  const availableWidth = Math.max(32, viewport.width - VIEWPORT_PADDING);
  const availableHeight = Math.max(32, viewport.height - VIEWPORT_PADDING);
  const ratio = Math.min(
    availableWidth / effectiveWidth,
    availableHeight / effectiveHeight,
  );

  return clampScale(Math.min(1, ratio));
};

const shouldKeepNativeCopy = () => {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed);
};

const isEditableFocused = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;

  const tagName = target.tagName.toLowerCase();
  return (
    target.isContentEditable || tagName === "input" || tagName === "textarea"
  );
};

/**
 * 独立图片查看器窗口：支持滚轮以指针为中心缩放、拖拽平移、旋转翻转、框选裁剪、
 * 上下条切换、置顶与透明度、OCR 文字提取、离线二维码解码及底部快捷工具栏。
 */
const ImageViewer: FC = () => {
  const { t } = useTranslation(["clipboard", "commands", "common"]);

  const [item, setItem] = useState<ImageViewerPayload | null>(null);
  const [fallbackDataUrl, setFallbackDataUrl] = useState<string | null>(null);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [imageRevision, setImageRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [rotation, setRotation] = useState(0);
  const [scale, setScale] = useState(1);
  const [zoomMode, setZoomMode] = useState<"custom" | "fit">("fit");
  const [offset, setOffset] = useState<Point2D>({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState<Size2D | null>(null);
  const [viewportSize, setViewportSize] = useState<Size2D>({
    height: 0,
    width: 0,
  });
  const [isPanning, setIsPanning] = useState(false);

  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const [opacity, setOpacity] = useState(100);
  const [groups, setGroups] = useState<ClipboardGroupRecord[]>([]);
  const [exportPopoverOpen, setExportPopoverOpen] = useState(false);
  const [exportQuality, setExportQuality] = useState(90);
  const [exportBusy, setExportBusy] = useState(false);

  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrText, setOcrText] = useState<string | null>(null);
  const [ocrOpen, setOcrOpen] = useState(false);

  const [qrLoading, setQrLoading] = useState(false);
  const [qrResults, setQrResults] = useState<string[] | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const [isCropping, setIsCropping] = useState(false);
  const [isAnnotating, setIsAnnotating] = useState(false);
  const [cropBox, setCropBox] = useState<CropViewportBox | null>(null);
  const [croppingBusy, setCroppingBusy] = useState(false);
  const [flipBusy, setFlipBusy] = useState(false);

  const canvasRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const panSessionRef = useRef<PanSession | null>(null);
  const cropDragRef = useRef<CropDragSession | null>(null);
  const itemRef = useRef<ImageViewerPayload | null>(null);
  const loadRequestSeqRef = useRef(0);
  const loadingInFlightRef = useRef(false);
  const fallbackRequestedIdRef = useRef<string | null>(null);
  const visibilitySyncTimerRef = useRef<number | null>(null);
  const transformStateRef = useRef({
    naturalSize: null as Size2D | null,
    offset: { x: 0, y: 0 },
    rotation: 0,
    scale: 1,
    viewportSize: { height: 0, width: 0 },
  });

  itemRef.current = item;
  transformStateRef.current = {
    naturalSize,
    offset,
    rotation,
    scale,
    viewportSize,
  };

  const resetViewerTransform = useCallback(() => {
    setFallbackDataUrl(null);
    setImageLoadError(false);
    fallbackRequestedIdRef.current = null;
    setRotation(0);
    setZoomMode("fit");
    setOffset({ x: 0, y: 0 });
    setNaturalSize(null);
    setIsCropping(false);
    setIsAnnotating(false);
    setCropBox(null);
    setOcrText(null);
    setOcrOpen(false);
    setQrResults(null);
    setQrOpen(false);
    cropDragRef.current = null;
  }, []);

  const clearVisibilitySyncTimer = useCallback(() => {
    if (visibilitySyncTimerRef.current === null) return;

    window.clearTimeout(visibilitySyncTimerRef.current);
    visibilitySyncTimerRef.current = null;
  }, []);

  const syncViewportSize = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    setViewportSize((current) => {
      if (current.width === rect.width && current.height === rect.height) {
        return current;
      }

      return { height: rect.height, width: rect.width };
    });
  }, []);

  const refreshItemIds = useCallback(async (query?: ClipboardItemQuery) => {
    try {
      const ids = await listImageViewerIds(query);
      setItemIds(ids);
      return ids;
    } catch {
      return [];
    }
  }, []);

  const loadGroups = useCallback(async () => {
    try {
      const next = await listClipboardGroups();
      setGroups(next);
    } catch {
      // 错误提示与日志已由 commands 层统一收口。
    }
  }, []);

  const loadItem = useCallback(
    async (targetId?: string) => {
      clearVisibilitySyncTimer();
      const requestSeq = ++loadRequestSeqRef.current;
      loadingInFlightRef.current = true;
      setLoading(true);
      resetViewerTransform();

      try {
        const next = await getImageViewerItem(targetId);
        if (requestSeq !== loadRequestSeqRef.current) return;

        setItem(next);
        if (next?.width && next?.height) {
          setNaturalSize({ height: next.height, width: next.width });
        }
      } catch (error) {
        if (requestSeq !== loadRequestSeqRef.current) return;

        log.error("load image viewer item failed", error);
        setItem(null);
        setImageLoadError(true);
      } finally {
        if (requestSeq === loadRequestSeqRef.current) {
          loadingInFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [clearVisibilitySyncTimer, resetViewerTransform],
  );

  useMount(() => {
    void loadItem();
    void refreshItemIds();
    void loadGroups();
  });

  useUnmount(() => {
    clearVisibilitySyncTimer();
  });

  useTauriListen<ImageViewerShowPayload>(
    TAURI_EVENT.IMAGE_VIEWER_SHOW,
    (event) => {
      void loadItem(event.payload.itemId);
      void refreshItemIds(event.payload.query);
      void loadGroups();
    },
  );

  useTauriListen<WindowVisibilityPayload>(
    TAURI_EVENT.WINDOW_VISIBILITY,
    (event) => {
      if (event.payload.label !== WINDOW_LABEL.IMAGE_VIEWER) return;

      clearVisibilitySyncTimer();

      if (!event.payload.visible) {
        loadRequestSeqRef.current += 1;
        loadingInFlightRef.current = false;
        panSessionRef.current = null;
        cropDragRef.current = null;
        setPinMode(false);
        setIsCropping(false);
        setIsAnnotating(false);
        setCropBox(null);
        setOcrOpen(false);
        setQrOpen(false);
        setFallbackDataUrl(null);
        setImageLoadError(false);
        fallbackRequestedIdRef.current = null;
        setItem(null);
        setLoading(true);
        return;
      }

      setPinMode(false);
      window.requestAnimationFrame(() => {
        syncViewportSize();
      });

      visibilitySyncTimerRef.current = window.setTimeout(() => {
        visibilitySyncTimerRef.current = null;
        if (!itemRef.current && !loadingInFlightRef.current) {
          void loadItem();
          void refreshItemIds();
          void loadGroups();
        }
      }, 40);
    },
  );

  useTauriListen<BeforeDestroyPayload>(
    TAURI_EVENT.WINDOW_BEFORE_DESTROY,
    (event) => {
      if (event.payload.label !== WINDOW_LABEL.IMAGE_VIEWER) return;

      clearVisibilitySyncTimer();
      loadRequestSeqRef.current += 1;
      loadingInFlightRef.current = false;
      panSessionRef.current = null;
      cropDragRef.current = null;
      setPinMode(false);
      setIsAnnotating(false);
      setFallbackDataUrl(null);
      setImageLoadError(false);
      fallbackRequestedIdRef.current = null;
      setItem(null);
    },
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    syncViewportSize();
    const observer = new ResizeObserver(syncViewportSize);
    observer.observe(canvas);

    return () => {
      observer.disconnect();
    };
  }, [syncViewportSize]);

  const fitScale = useMemo(() => {
    return computeFitScale(viewportSize, naturalSize, rotation);
  }, [naturalSize, rotation, viewportSize]);

  useEffect(() => {
    if (zoomMode !== "fit") return;

    setScale(fitScale);
  }, [fitScale, zoomMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleWheel = (event: WheelEvent) => {
      if (isCropping) return;

      event.preventDefault();

      if (event.shiftKey) {
        const step = event.deltaY < 0 ? 5 : -5;
        setOpacity((currentOpacity) => {
          const next = Math.min(100, Math.max(20, currentOpacity + step));
          if (next !== currentOpacity) {
            void setWindowOpacity(WINDOW_LABEL.IMAGE_VIEWER, next);
          }
          return next;
        });
        return;
      }

      const current = transformStateRef.current;
      const oldScale = current.scale;
      const zoomFactor = Math.exp(-event.deltaY * WHEEL_SENSITIVITY);
      const nextScale = clampScale(oldScale * zoomFactor);
      if (Math.abs(nextScale - oldScale) < 1e-4) return;

      const rect = canvas.getBoundingClientRect();
      const cursorX = event.clientX - rect.left - rect.width / 2;
      const cursorY = event.clientY - rect.top - rect.height / 2;
      const ratio = nextScale / oldScale;

      setZoomMode("custom");
      setScale(nextScale);
      setOffset({
        x: cursorX - (cursorX - current.offset.x) * ratio,
        y: cursorY - (cursorY - current.offset.y) * ratio,
      });
    };

    canvas.addEventListener("wheel", handleWheel, { passive: false });

    return () => {
      canvas.removeEventListener("wheel", handleWheel);
    };
  }, [isCropping]);

  const handleImageLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const target = event.currentTarget;
    if (target.naturalWidth <= 0 || target.naturalHeight <= 0) return;

    setImageLoadError(false);
    setNaturalSize({
      height: target.naturalHeight,
      width: target.naturalWidth,
    });
  };

  const handleImageError = async () => {
    const currentItem = itemRef.current;
    if (!currentItem) {
      setImageLoadError(true);
      return;
    }

    if (fallbackRequestedIdRef.current === currentItem.id) {
      setImageLoadError(true);
      return;
    }

    fallbackRequestedIdRef.current = currentItem.id;
    try {
      const dataUrl = await readClipboardImageDataUrl(currentItem.id);
      if (itemRef.current?.id !== currentItem.id) return;

      setFallbackDataUrl(dataUrl);
      setImageLoadError(false);
    } catch (error) {
      if (itemRef.current?.id !== currentItem.id) return;

      log.error("read fallback image data url failed", error);
      setImageLoadError(true);
    }
  };

  const handleRetryLoad = () => {
    const targetId = item?.id;
    setFallbackDataUrl(null);
    setImageLoadError(false);
    fallbackRequestedIdRef.current = null;
    setImageRevision((rev) => {
      return rev + 1;
    });
    void loadItem(targetId);
  };

  const applyZoomFactorCentered = useCallback((factor: number) => {
    setZoomMode("custom");
    setScale((currentScale) => {
      const nextScale = clampScale(currentScale * factor);
      const ratio = nextScale / currentScale;

      setOffset((currentOffset) => {
        return {
          x: currentOffset.x * ratio,
          y: currentOffset.y * ratio,
        };
      });

      return nextScale;
    });
  }, []);

  const handleZoomIn = useCallback(() => {
    applyZoomFactorCentered(ZOOM_STEP_FACTOR);
  }, [applyZoomFactorCentered]);

  const handleZoomOut = useCallback(() => {
    applyZoomFactorCentered(1 / ZOOM_STEP_FACTOR);
  }, [applyZoomFactorCentered]);

  const handleFitZoom = useCallback(() => {
    setZoomMode("fit");
    setOffset({ x: 0, y: 0 });
    setCropBox(null);
    setScale(fitScale);
  }, [fitScale]);

  const handleActualZoom = useCallback(() => {
    setZoomMode("custom");
    setOffset({ x: 0, y: 0 });
    setCropBox(null);
    setScale(1);
  }, []);

  const handleRotate = useCallback((deltaDeg = 90) => {
    setIsCropping(false);
    setCropBox(null);
    setRotation((current) => {
      return (current + deltaDeg + 360) % 360;
    });
  }, []);

  const handleTogglePinMode = useCallback(
    async (explicit?: boolean) => {
      const next = explicit ?? !pinMode;
      if (next) {
        setIsCropping(false);
        setIsAnnotating(false);
        setCropBox(null);
        setExportPopoverOpen(false);
      }
      await setImageViewerPinMode(next);
      setPinMode(next);
    },
    [pinMode],
  );

  const handleCloseViewer = useCallback(async () => {
    if (pinMode) {
      await setImageViewerPinMode(false);
      setPinMode(false);
    }
    await hideWindow(WINDOW_LABEL.IMAGE_VIEWER);
  }, [pinMode]);

  const handleCanvasDoubleClick = () => {
    if (pinMode) {
      void handleTogglePinMode(false);
      return;
    }

    if (!item?.imageExists || isCropping || isAnnotating) return;

    if (zoomMode === "fit") {
      handleActualZoom();
      return;
    }

    handleFitZoom();
  };

  const computeCropBoxFromSession = (
    session: CropDragSession,
  ): CropViewportBox | null => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    const nat = transformStateRef.current.naturalSize;
    if (!canvas || !img || !nat || nat.width <= 0 || nat.height <= 0) {
      return null;
    }

    const imgRect = img.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) return null;

    const minX = Math.max(
      imgRect.left,
      Math.min(session.startX, session.currentX),
    );
    const maxX = Math.min(
      imgRect.right,
      Math.max(session.startX, session.currentX),
    );
    const minY = Math.max(
      imgRect.top,
      Math.min(session.startY, session.currentY),
    );
    const maxY = Math.min(
      imgRect.bottom,
      Math.max(session.startY, session.currentY),
    );

    const viewWidth = maxX - minX;
    const viewHeight = maxY - minY;
    if (viewWidth < 4 || viewHeight < 4) return null;

    const scaleX = nat.width / imgRect.width;
    const scaleY = nat.height / imgRect.height;
    const natX = Math.max(0, Math.round((minX - imgRect.left) * scaleX));
    const natY = Math.max(0, Math.round((minY - imgRect.top) * scaleY));
    const natWidth = Math.max(
      1,
      Math.min(nat.width - natX, Math.round(viewWidth * scaleX)),
    );
    const natHeight = Math.max(
      1,
      Math.min(nat.height - natY, Math.round(viewHeight * scaleY)),
    );

    if (natWidth < MIN_CROP_NATURAL_SIZE || natHeight < MIN_CROP_NATURAL_SIZE) {
      return null;
    }

    return {
      height: viewHeight,
      left: minX - canvasRect.left,
      naturalRect: {
        height: natHeight,
        width: natWidth,
        x: natX,
        y: natY,
      },
      top: minY - canvasRect.top,
      width: viewWidth,
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !item?.imageExists) return;

    event.preventDefault();

    if (pinMode) {
      void getCurrentWebviewWindow().startDragging();
      return;
    }

    if (isCropping) {
      const session: CropDragSession = {
        currentX: event.clientX,
        currentY: event.clientY,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      };
      cropDragRef.current = session;
      setCropBox(null);
      return;
    }

    panSessionRef.current = {
      originOffsetX: offset.x,
      originOffsetY: offset.y,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    setIsPanning(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const cropSession = cropDragRef.current;
    if (cropSession && cropSession.pointerId === event.pointerId) {
      cropSession.currentX = event.clientX;
      cropSession.currentY = event.clientY;
      setCropBox(computeCropBoxFromSession(cropSession));
      return;
    }

    const session = panSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    setOffset({
      x: session.originOffsetX + (event.clientX - session.startX),
      y: session.originOffsetY + (event.clientY - session.startY),
    });
  };

  const handlePointerUp = () => {
    cropDragRef.current = null;
    const session = panSessionRef.current;
    if (!session) return;

    panSessionRef.current = null;
    setIsPanning(false);
  };

  useEventListener("pointerup", handlePointerUp);
  useEventListener("pointercancel", handlePointerUp);

  const currentIndex = useMemo(() => {
    if (!item) return -1;
    return itemIds.indexOf(item.id);
  }, [item, itemIds]);

  const canNavigatePrev = currentIndex > 0;
  const canNavigateNext =
    currentIndex !== -1 && currentIndex < itemIds.length - 1;

  const handleNavigateOffset = useCallback(
    (delta: -1 | 1) => {
      if (currentIndex === -1) return;

      const targetId = itemIds[currentIndex + delta];
      if (!targetId) return;

      void loadItem(targetId);
    },
    [currentIndex, itemIds, loadItem],
  );

  const handleToggleAlwaysOnTop = async () => {
    const next = !alwaysOnTop;
    await setImageViewerAlwaysOnTop(next);
    setAlwaysOnTop(next);
  };

  const handleOpacityChange = (nextOpacity: number) => {
    setOpacity(nextOpacity);
    void setWindowOpacity(WINDOW_LABEL.IMAGE_VIEWER, nextOpacity);
  };

  const handleCopyImage = useCallback(async () => {
    if (!item) return;

    await writeToClipboard(item.id, false);
  }, [item]);

  const handleSaveOrReveal = useCallback(async () => {
    if (!item) return;

    if (item.kind === "files") {
      await revealClipboardItem(item.id);
      return;
    }

    await saveClipboardImageToFile(item.id);
  }, [item]);

  const handleExportFormat = async (format: "jpg" | "png" | "webp") => {
    if (!item || exportBusy) return;

    setExportPopoverOpen(false);
    if (format === "png") {
      await saveClipboardImageToFile(item.id);
      return;
    }

    const src =
      fallbackDataUrl ??
      (item.imageExists ? convertFileSrc(item.imagePath) : null);
    if (!src) return;

    setExportBusy(true);
    try {
      const dataUrl = await encodeImageToDataUrl(
        src,
        format,
        exportQuality,
        rotation,
        imgRef.current,
      );
      const baseStem = item.fileName.replace(/\.[^.]+$/, "");
      const savedPath = await saveEncodedImageToFile(format, dataUrl, baseStem);
      if (savedPath) {
        getMessageApi().success(t("clipboard:imageViewer.exported"));
      }
    } finally {
      setExportBusy(false);
    }
  };

  const handleFlip = useCallback(
    async (horizontal: boolean) => {
      if (!item || flipBusy) return;

      setFlipBusy(true);
      setIsCropping(false);
      setIsAnnotating(false);
      setCropBox(null);

      try {
        const next = await flipClipboardImageItem(item.id, horizontal);
        setItem(next);
        setImageRevision((rev) => {
          return rev + 1;
        });
        if (next.width && next.height) {
          setNaturalSize({ height: next.height, width: next.width });
        }
        if (next.id !== item.id) {
          void refreshItemIds();
        }
        getMessageApi().success(t("clipboard:imageViewer.flipped"));
      } finally {
        setFlipBusy(false);
      }
    },
    [flipBusy, item, refreshItemIds, t],
  );

  const handleCopyBase64 = async () => {
    if (!item) return;

    await copyClipboardImageBase64(item.id);
    getMessageApi().success(t("clipboard:imageViewer.base64Copied"));
  };

  const handleOpenInDefaultApp = async () => {
    if (!item) return;

    await openImageInDefaultApp(item.id);
  };

  const handleToggleCropMode = () => {
    if (!item?.imageExists) return;

    if (isCropping) {
      setIsCropping(false);
      setCropBox(null);
      cropDragRef.current = null;
      return;
    }

    setRotation(0);
    setCropBox(null);
    setIsAnnotating(false);
    setIsCropping(true);
  };

  const handleToggleAnnotateMode = () => {
    if (!item?.imageExists) return;

    if (isAnnotating) {
      setIsAnnotating(false);
      return;
    }

    setCropBox(null);
    cropDragRef.current = null;
    setIsCropping(false);
    setIsAnnotating(true);
  };

  const handleExecuteCrop = async (mode: ImageCropMode) => {
    if (!item || !cropBox || croppingBusy) return;

    setCroppingBusy(true);
    try {
      const result = await cropClipboardImageItem(
        item.id,
        cropBox.naturalRect,
        mode,
      );

      if (mode === "copy") {
        getMessageApi().success(t("clipboard:imageViewer.cropCopied"));
      } else if (mode === "saveAsNew") {
        getMessageApi().success(t("clipboard:imageViewer.cropSavedNew"));
        void refreshItemIds();
      } else if (result.path) {
        getMessageApi().success(t("clipboard:imageViewer.cropExported"));
      }

      setIsCropping(false);
      setCropBox(null);
    } finally {
      setCroppingBusy(false);
    }
  };

  const handleRunOcr = useCallback(async () => {
    if (!item || ocrLoading) return;

    setOcrLoading(true);
    try {
      const recognized = await recognizeClipboardImageText(item.id, true);
      if (!recognized.trim()) {
        getMessageApi().info(t("commands:messages.ocrNoTextFound"));
        return;
      }

      setQrOpen(false);
      setOcrText(recognized);
      setOcrOpen(true);
      getMessageApi().success(t("commands:messages.ocrCopied"));
    } finally {
      setOcrLoading(false);
    }
  }, [item, ocrLoading, t]);

  const handleCopyOcrText = async () => {
    if (!ocrText) return;

    await copyPlainTextToClipboard(ocrText);
  };

  const handleCloseOcrDrawer = () => {
    setOcrOpen(false);
  };

  const handleDecodeQr = async () => {
    if (!item || qrLoading) return;

    setQrLoading(true);
    try {
      const decoded = await decodeClipboardImageQr(item.id);
      setOcrOpen(false);
      setQrResults(decoded);
      setQrOpen(true);
    } finally {
      setQrLoading(false);
    }
  };

  const handleCloseQrDrawer = () => {
    setQrOpen(false);
  };

  const handleOpenNoteModal = () => {
    if (!item) return;

    setNoteDraft(item.note ?? "");
    setNoteModalOpen(true);
  };

  const handleSaveNote = async () => {
    if (!item || savingNote) return;

    setSavingNote(true);
    try {
      const res = await updateClipboardItemNote(item.id, noteDraft);
      setItem((current) => {
        if (!current) return null;
        return {
          ...current,
          isFavorite: current.isFavorite || res.autoFavorited,
          note: res.note,
        };
      });
      await emitTo(WINDOW_LABEL.CLIPBOARD, TAURI_EVENT.CLIPBOARD_UPDATED, {
        id: item.id,
        updated: true,
      });
      setNoteModalOpen(false);
    } finally {
      setSavingNote(false);
    }
  };

  const handleMoveToGroup = async ({ key }: { key: string }) => {
    if (!item) return;

    const nextGroupId = key === UNGROUPED_KEY ? null : key;
    await updateClipboardItemGroup(item.id, nextGroupId);
    setItem((current) => {
      if (!current) return null;
      return { ...current, groupId: nextGroupId };
    });
    await emitTo(WINDOW_LABEL.CLIPBOARD, TAURI_EVENT.CLIPBOARD_UPDATED, {
      id: item.id,
      updated: true,
    });
  };

  const handleToggleFavorite = useCallback(async () => {
    if (!item) return;

    const next = await toggleClipboardItemFavorite(item.id, !item.isFavorite);
    setItem((current) => {
      return current ? { ...current, isFavorite: next } : null;
    });

    await emitTo(WINDOW_LABEL.CLIPBOARD, TAURI_EVENT.CLIPBOARD_ITEM_MUTATED, {
      id: item.id,
      isFavorite: next,
      type: "patch",
    });
  }, [item]);

  const handleTogglePinned = useCallback(async () => {
    if (!item) return;

    const next = await toggleClipboardItemPinned(item.id, !item.isPinned);
    setItem((current) => {
      return current ? { ...current, isPinned: next } : null;
    });

    await emitTo(WINDOW_LABEL.CLIPBOARD, TAURI_EVENT.CLIPBOARD_ITEM_MUTATED, {
      id: item.id,
      isPinned: next,
      type: "patch",
    });
  }, [item]);

  const handleDelete = useCallback(async () => {
    if (!item) return;

    const deleted = await deleteClipboardItem(
      item.id,
      item.isFavorite,
      item.isPinned,
    );
    if (!deleted) return;

    const deletedId = item.id;
    const prevIdx = itemIds.indexOf(deletedId);
    const remaining = itemIds.filter((entryId) => {
      return entryId !== deletedId;
    });
    setItemIds(remaining);

    await emitTo(WINDOW_LABEL.CLIPBOARD, TAURI_EVENT.CLIPBOARD_ITEM_MUTATED, {
      id: deletedId,
      type: "delete",
    });

    const neighborId =
      prevIdx !== -1
        ? (remaining[prevIdx] ?? remaining[prevIdx - 1] ?? null)
        : (remaining[0] ?? null);
    if (neighborId) {
      await loadItem(neighborId);
      return;
    }

    await hideWindow(WINDOW_LABEL.IMAGE_VIEWER);
  }, [item, itemIds, loadItem]);

  const assetSrc = item?.imageExists ? convertFileSrc(item.imagePath) : null;
  const imageSrc = fallbackDataUrl ?? assetSrc;
  const annotator = useImageAnnotator({
    active: isAnnotating,
    imageSrc,
    imgRef,
    itemId: item?.id,
    naturalSize,
    onDone: () => {
      setIsAnnotating(false);
    },
    onSavedNew: () => {
      void refreshItemIds();
    },
  });

  useKeyboardEvent("keydown", (event) => {
    const modifierPressed = isMac ? event.metaKey : event.ctrlKey;

    if (event.key === "Escape") {
      event.preventDefault();
      if (isCropping) {
        setIsCropping(false);
        setCropBox(null);
        return;
      }
      if (isAnnotating) {
        setIsAnnotating(false);
        return;
      }
      if (pinMode) {
        void handleTogglePinMode(false);
        return;
      }
      if (noteModalOpen) {
        setNoteModalOpen(false);
        return;
      }
      if (qrOpen) {
        setQrOpen(false);
        return;
      }
      if (ocrOpen) {
        setOcrOpen(false);
        return;
      }
      void handleCloseViewer();
      return;
    }

    if (noteModalOpen || isEditableFocused(event.target)) return;

    if (isAnnotating && modifierPressed && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) {
        annotator.redo();
      } else {
        annotator.undo();
      }
      return;
    }

    if (
      isAnnotating &&
      modifierPressed &&
      !event.shiftKey &&
      event.key.toLowerCase() === "y"
    ) {
      event.preventDefault();
      annotator.redo();
      return;
    }

    if (!modifierPressed && !event.altKey) {
      const lower = event.key.toLowerCase();
      if (lower === "r") {
        if (!imageSrc) return;
        event.preventDefault();
        handleRotate(event.shiftKey ? -90 : 90);
        return;
      }
      if (lower === "h") {
        if (!imageSrc) return;
        event.preventDefault();
        void handleFlip(true);
        return;
      }
      if (lower === "v") {
        if (!imageSrc) return;
        event.preventDefault();
        void handleFlip(false);
        return;
      }
      if (lower === "c") {
        if (!imageSrc) return;
        event.preventDefault();
        handleToggleCropMode();
        return;
      }
      if (lower === "m") {
        if (!imageSrc) return;
        event.preventDefault();
        handleToggleAnnotateMode();
        return;
      }
      if (lower === "t") {
        event.preventDefault();
        void handleTogglePinMode();
        return;
      }
    }

    if (event.key === "ArrowLeft" && !isCropping && !isAnnotating && !pinMode) {
      event.preventDefault();
      handleNavigateOffset(-1);
      return;
    }

    if (
      event.key === "ArrowRight" &&
      !isCropping &&
      !isAnnotating &&
      !pinMode
    ) {
      event.preventDefault();
      handleNavigateOffset(1);
      return;
    }

    if (modifierPressed && event.key.toLowerCase() === "c") {
      if (shouldKeepNativeCopy()) return;

      event.preventDefault();
      void handleCopyImage();
      return;
    }

    if (
      event.key === "Delete" ||
      (modifierPressed && event.key === "Backspace")
    ) {
      event.preventDefault();
      void handleDelete();
      return;
    }

    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      handleZoomIn();
      return;
    }

    if (event.key === "-") {
      event.preventDefault();
      handleZoomOut();
      return;
    }

    if (event.key === "0") {
      event.preventDefault();
      handleFitZoom();
      return;
    }

    if (event.key === "1") {
      event.preventDefault();
      handleActualZoom();
    }
  });

  const groupMenuItems: DropdownMenuItems = [
    ...groups.map((record) => {
      return {
        icon: <ClipboardGroupIcon icon={record.icon} inheritColor />,
        key: record.id,
        label: record.name,
      };
    }),
    ...(groups.length > 0 && item?.groupId
      ? [{ type: "divider" as const }]
      : []),
    ...(item?.groupId
      ? [
          {
            icon: "i-lucide:folder-minus",
            key: UNGROUPED_KEY,
            label: t("clipboard:selection.removeFromGroup"),
          },
        ]
      : []),
  ];

  const scalePercent = Math.round(scale * 100);
  const dimensionLabel =
    naturalSize && naturalSize.width > 0 && naturalSize.height > 0
      ? `${naturalSize.width} × ${naturalSize.height}`
      : null;
  const sizeLabel =
    typeof item?.size === "number" && item.size > 0
      ? formatBytes(item.size)
      : null;
  const metaParts = [dimensionLabel, sizeLabel, item?.sourceAppName ?? null]
    .filter(Boolean)
    .join(" · ");

  const exportPopoverContent = (
    <div className="flex w-52 flex-col gap-2.5">
      <Button
        block
        disabled={!item}
        icon={<i aria-hidden="true" className="i-lucide:image text-xs!" />}
        onClick={() => {
          void handleExportFormat("png");
        }}
        size="small"
        type="primary"
      >
        {t("clipboard:imageViewer.exportPng")}
      </Button>

      <div className="flex flex-col gap-1 border-ant-border-secondary border-t pt-2">
        <span className="text-ant-secondary text-xs">
          {t("clipboard:imageViewer.exportQuality", {
            quality: exportQuality,
          })}
        </span>
        <Slider
          className="m-0!"
          max={100}
          min={10}
          onChange={setExportQuality}
          value={exportQuality}
        />
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <Button
          loading={exportBusy}
          onClick={() => {
            void handleExportFormat("jpg");
          }}
          size="small"
        >
          {t("clipboard:imageViewer.exportJpg")}
        </Button>
        <Button
          loading={exportBusy}
          onClick={() => {
            void handleExportFormat("webp");
          }}
          size="small"
        >
          {t("clipboard:imageViewer.exportWebp")}
        </Button>
      </div>
    </div>
  );

  return (
    <div
      className={cn(
        "group flex h-screen select-none flex-col overflow-hidden bg-ant-container text-ant-text",
        pinMode && "rounded-1 border border-ant-primary/50",
      )}
    >
      {/* 顶部信息栏：贴图模式下隐藏，常规模式显示文件名与窗口控制 */}
      {!pinMode ? (
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-ant-border-secondary border-b bg-ant-elevated px-3">
          <div
            className="flex min-w-0 flex-1 items-center gap-2"
            data-tauri-drag-region
          >
            <span className="truncate font-medium text-ant-text text-sm">
              {item?.fileName ?? t("clipboard:imageViewer.title")}
            </span>
            {item?.note ? (
              <Tooltip title={item.note}>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-1 bg-ant-fill-secondary px-1.5 py-0.5 text-[11px] text-ant-secondary">
                  <i aria-hidden className="i-lucide:sticky-note text-xs" />
                  <span className="max-w-32 truncate">{item.note}</span>
                </span>
              </Tooltip>
            ) : null}
            {metaParts ? (
              <span className="shrink-0 text-ant-tertiary text-xs">
                {metaParts}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {itemIds.length > 1 ? (
              <div className="flex items-center gap-1">
                <Tooltip title={t("clipboard:imageViewer.prev")}>
                  <CustomIconButton
                    aria-label={t("clipboard:imageViewer.prev")}
                    disabled={!canNavigatePrev}
                    icon={
                      <i
                        aria-hidden
                        className="i-lucide:chevron-left text-sm!"
                      />
                    }
                    onClick={() => {
                      handleNavigateOffset(-1);
                    }}
                    size="small"
                    type="text"
                  />
                </Tooltip>
                <span className="min-w-10 text-center text-ant-secondary text-xs tabular-nums">
                  {currentIndex >= 0
                    ? `${currentIndex + 1} / ${itemIds.length}`
                    : itemIds.length}
                </span>
                <Tooltip title={t("clipboard:imageViewer.next")}>
                  <CustomIconButton
                    aria-label={t("clipboard:imageViewer.next")}
                    disabled={!canNavigateNext}
                    icon={
                      <i
                        aria-hidden
                        className="i-lucide:chevron-right text-sm!"
                      />
                    }
                    onClick={() => {
                      handleNavigateOffset(1);
                    }}
                    size="small"
                    type="text"
                  />
                </Tooltip>
              </div>
            ) : null}

            <Tooltip
              title={t("clipboard:imageViewer.opacity", { percent: opacity })}
            >
              <div className="flex items-center gap-1.5 rounded-1.5 border border-ant-border-secondary bg-ant-fill-quaternary px-2 py-0.5">
                <i
                  aria-hidden
                  className="i-lucide:sun-dim shrink-0 text-ant-secondary text-xs"
                />
                <Slider
                  className="m-0! w-16!"
                  max={100}
                  min={20}
                  onChange={handleOpacityChange}
                  tooltip={{
                    formatter: (val) => {
                      return `${val}%`;
                    },
                  }}
                  value={opacity}
                />
              </div>
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.pinMode")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.pinMode")}
                disabled={!imageSrc}
                icon={
                  <i
                    aria-hidden="true"
                    className="i-lucide:picture-in-picture-2 text-sm!"
                  />
                }
                onClick={() => {
                  void handleTogglePinMode(true);
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip
              title={t(
                alwaysOnTop
                  ? "clipboard:imageViewer.unpinWindow"
                  : "clipboard:imageViewer.pinWindow",
              )}
            >
              <CustomIconButton
                aria-label={t(
                  alwaysOnTop
                    ? "clipboard:imageViewer.unpinWindow"
                    : "clipboard:imageViewer.pinWindow",
                )}
                icon={<i aria-hidden className="i-lucide:pin text-sm!" />}
                onClick={() => {
                  void handleToggleAlwaysOnTop();
                }}
                size="small"
                type={alwaysOnTop ? "primary" : "text"}
              />
            </Tooltip>
          </div>
        </div>
      ) : null}

      {/* 主画布区：居中展示缩放与旋转后的图片，裁剪/标注激活时叠加交互层 */}
      <div
        aria-label={item?.fileName ?? t("clipboard:imageViewer.title")}
        className={cn(
          "relative flex flex-1 items-center justify-center overflow-hidden bg-ant-layout",
          pinMode
            ? "cursor-move"
            : isCropping
              ? "cursor-crosshair"
              : isPanning
                ? "cursor-grabbing"
                : "cursor-grab",
        )}
        onDoubleClick={handleCanvasDoubleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        ref={canvasRef}
        role="application"
      >
        {loading ? (
          <Spin />
        ) : imageSrc && !imageLoadError ? (
          <>
            {naturalSize && naturalSize.width > 0 && naturalSize.height > 0 ? (
              <div
                className="relative shrink-0 will-change-transform"
                ref={wrapperRef}
                style={{
                  height: naturalSize.height,
                  transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
                  transformOrigin: "center center",
                  width: naturalSize.width,
                }}
              >
                <img
                  alt={item?.fileName ?? t("clipboard:imageViewer.title")}
                  className="block size-full select-none object-contain"
                  draggable={false}
                  key={`${item?.id ?? "none"}:${imageRevision}`}
                  onError={() => {
                    void handleImageError();
                  }}
                  onLoad={handleImageLoad}
                  ref={imgRef}
                  src={imageSrc}
                />
                {isAnnotating ? (
                  <ImageAnnotatorCanvas
                    controller={annotator}
                    naturalSize={naturalSize}
                    rotation={rotation}
                    scale={scale}
                    wrapperRef={wrapperRef}
                  />
                ) : null}
              </div>
            ) : (
              <img
                alt={item?.fileName ?? t("clipboard:imageViewer.title")}
                className="max-h-none max-w-none select-none object-contain will-change-transform"
                draggable={false}
                key={`${item?.id ?? "none"}:${imageRevision}`}
                onError={() => {
                  void handleImageError();
                }}
                onLoad={handleImageLoad}
                ref={imgRef}
                src={imageSrc}
                style={{
                  transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
                  transformOrigin: "center center",
                }}
              />
            )}
            {isCropping && cropBox ? (
              <div
                className="pointer-events-none absolute border-2 border-ant-primary bg-ant-primary/15 shadow-sm"
                style={{
                  height: cropBox.height,
                  left: cropBox.left,
                  top: cropBox.top,
                  width: cropBox.width,
                }}
              >
                <span className="absolute -top-6 left-0 rounded-1 bg-ant-primary px-1.5 py-0.5 text-[11px] text-ant-light-solid tabular-nums shadow">
                  {cropBox.naturalRect.width} × {cropBox.naturalRect.height}
                </span>
              </div>
            ) : null}
          </>
        ) : imageLoadError ? (
          <Empty
            description={t("clipboard:imageViewer.imageLoadFailed")}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          >
            <Button onClick={handleRetryLoad} size="small" type="primary">
              {t("clipboard:imageViewer.retry")}
            </Button>
          </Empty>
        ) : (
          <Empty
            description={t("clipboard:imageViewer.imageMissing")}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        )}

        {/* 裁剪提示横幅与动作栏 */}
        {isCropping ? (
          <div
            className="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-2 border border-ant-border-secondary bg-ant-elevated/95 px-3 py-1.5 shadow-lg backdrop-blur"
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
          >
            <span className="text-ant-secondary text-xs">
              {cropBox
                ? `${cropBox.naturalRect.width} × ${cropBox.naturalRect.height} px`
                : t("clipboard:imageViewer.cropHint")}
            </span>
            {cropBox ? (
              <>
                <Button
                  loading={croppingBusy}
                  onClick={() => {
                    void handleExecuteCrop("copy");
                  }}
                  size="small"
                  type="primary"
                >
                  {t("clipboard:imageViewer.cropCopy")}
                </Button>
                <Button
                  loading={croppingBusy}
                  onClick={() => {
                    void handleExecuteCrop("saveAsNew");
                  }}
                  size="small"
                >
                  {t("clipboard:imageViewer.cropSaveNew")}
                </Button>
                <Button
                  loading={croppingBusy}
                  onClick={() => {
                    void handleExecuteCrop("exportFile");
                  }}
                  size="small"
                >
                  {t("clipboard:imageViewer.cropExport")}
                </Button>
              </>
            ) : null}
            <Button
              disabled={croppingBusy}
              onClick={handleToggleCropMode}
              size="small"
            >
              {t("common:actions.cancel")}
            </Button>
          </div>
        ) : null}

        {isAnnotating ? (
          <ImageAnnotatorToolbar
            controller={annotator}
            onCancel={handleToggleAnnotateMode}
          />
        ) : null}

        {pinMode ? (
          <>
            <div
              className="absolute top-2 right-2 z-30 flex items-center gap-1 rounded-full border border-ant-border-secondary bg-ant-elevated/90 px-2 py-0.5 opacity-0 shadow-md backdrop-blur transition-opacity group-hover:opacity-100"
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
            >
              <span className="px-1 text-[11px] text-ant-secondary tabular-nums">
                {opacity}%
              </span>
              <Tooltip title={t("clipboard:imageViewer.copy")}>
                <CustomIconButton
                  aria-label={t("clipboard:imageViewer.copy")}
                  icon={
                    <i aria-hidden="true" className="i-lucide:copy text-xs!" />
                  }
                  onClick={() => {
                    void handleCopyImage();
                  }}
                  size="small"
                  type="text"
                />
              </Tooltip>
              <Tooltip title={t("clipboard:imageViewer.exitPinMode")}>
                <CustomIconButton
                  aria-label={t("clipboard:imageViewer.exitPinMode")}
                  icon={
                    <i
                      aria-hidden="true"
                      className="i-lucide:maximize-2 text-xs!"
                    />
                  }
                  onClick={() => {
                    void handleTogglePinMode(false);
                  }}
                  size="small"
                  type="text"
                />
              </Tooltip>
              <Tooltip title={t("clipboard:imageViewer.close")}>
                <CustomIconButton
                  aria-label={t("clipboard:imageViewer.close")}
                  icon={
                    <i aria-hidden="true" className="i-lucide:x text-xs!" />
                  }
                  onClick={() => {
                    void handleCloseViewer();
                  }}
                  size="small"
                  type="text"
                />
              </Tooltip>
            </div>
            <div className="pointer-events-none absolute bottom-2 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] text-white opacity-0 transition-opacity group-hover:opacity-100">
              {t("clipboard:imageViewer.pinModeHint")}
            </div>
          </>
        ) : null}

        {/* OCR 提取结果抽屉 */}
        {ocrOpen && ocrText !== null ? (
          <div
            className="absolute top-3 right-3 z-20 flex w-72 flex-col gap-2 rounded-2 border border-ant-border-secondary bg-ant-elevated p-3 shadow-lg"
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ant-text text-xs">
                {t("clipboard:imageViewer.ocrResult")}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  onClick={() => {
                    void handleCopyOcrText();
                  }}
                  size="small"
                  type="link"
                >
                  {t("clipboard:imageViewer.copyText")}
                </Button>
                <Tooltip title={t("clipboard:imageViewer.close")}>
                  <CustomIconButton
                    aria-label={t("clipboard:imageViewer.close")}
                    icon={<i aria-hidden className="i-lucide:x text-xs!" />}
                    onClick={handleCloseOcrDrawer}
                    size="small"
                    type="text"
                  />
                </Tooltip>
              </div>
            </div>
            <Input.TextArea
              autoSize={{ maxRows: 10, minRows: 4 }}
              readOnly
              value={ocrText}
            />
          </div>
        ) : null}

        {/* 二维码扫描解码结果抽屉 */}
        {qrOpen && qrResults !== null ? (
          <div
            className="absolute top-3 right-3 z-20 flex max-h-80 w-72 flex-col gap-2 overflow-y-auto rounded-2 border border-ant-border-secondary bg-ant-elevated p-3 shadow-lg"
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ant-text text-xs">
                {t("clipboard:qr.decodeTitle")}
              </span>
              <Tooltip title={t("clipboard:imageViewer.close")}>
                <CustomIconButton
                  aria-label={t("clipboard:imageViewer.close")}
                  icon={<i aria-hidden className="i-lucide:x text-xs!" />}
                  onClick={handleCloseQrDrawer}
                  size="small"
                  type="text"
                />
              </Tooltip>
            </div>
            {qrResults.length > 0 ? (
              qrResults.map((entry) => {
                const isHttp = HTTP_URL_RE.test(entry);
                return (
                  <div
                    className="flex flex-col gap-1.5 rounded-1.5 border border-ant-border-secondary bg-ant-fill-quaternary p-2"
                    key={entry}
                  >
                    <div className="max-h-24 select-text overflow-y-auto break-all text-ant-text text-xs leading-relaxed">
                      {entry}
                    </div>
                    <div className="flex items-center justify-end gap-1">
                      {isHttp ? (
                        <Button
                          onClick={() => {
                            void openExternalUrl(entry);
                          }}
                          size="small"
                        >
                          {t("clipboard:quickActions.openLink")}
                        </Button>
                      ) : null}
                      <Button
                        onClick={() => {
                          void copyPlainTextToClipboard(entry);
                        }}
                        size="small"
                        type="primary"
                      >
                        {t("clipboard:imageViewer.copyText")}
                      </Button>
                    </div>
                  </div>
                );
              })
            ) : (
              <Empty
                description={t("clipboard:qr.notDetected")}
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            )}
          </div>
        ) : null}
      </div>

      {/* 底部操作工具栏：贴图模式下隐藏 */}
      {!pinMode ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-ant-border-secondary border-t bg-ant-elevated px-3 py-2">
          {/* 左侧缩放、旋转、翻转与裁剪控制 */}
          <div className="flex items-center gap-1">
            <Tooltip title={t("clipboard:imageViewer.zoomOut")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.zoomOut")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:zoom-out text-sm!" />}
                onClick={handleZoomOut}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.fit")}>
              <Button onClick={handleFitZoom} size="small" type="text">
                <span className="text-xs tabular-nums">{scalePercent}%</span>
              </Button>
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.zoomIn")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.zoomIn")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:zoom-in text-sm!" />}
                onClick={handleZoomIn}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.actualSize")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.actualSize")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:scan text-sm!" />}
                onClick={handleActualZoom}
                size="small"
                type={
                  zoomMode === "custom" && scalePercent === 100
                    ? "primary"
                    : "text"
                }
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.fit")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.fit")}
                disabled={!imageSrc}
                icon={
                  <i aria-hidden className="i-lucide:maximize-2 text-sm!" />
                }
                onClick={handleFitZoom}
                size="small"
                type={zoomMode === "fit" ? "primary" : "text"}
              />
            </Tooltip>

            <span className="mx-1 h-4 w-px bg-ant-split" />

            <Tooltip title={t("clipboard:imageViewer.rotate")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.rotate")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:rotate-cw text-sm!" />}
                onClick={() => {
                  handleRotate(90);
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.flipHorizontal")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.flipHorizontal")}
                disabled={!imageSrc || flipBusy}
                icon={
                  <i
                    aria-hidden
                    className="i-lucide:flip-horizontal-2 text-sm!"
                  />
                }
                onClick={() => {
                  void handleFlip(true);
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.flipVertical")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.flipVertical")}
                disabled={!imageSrc || flipBusy}
                icon={
                  <i
                    aria-hidden
                    className="i-lucide:flip-vertical-2 text-sm!"
                  />
                }
                onClick={() => {
                  void handleFlip(false);
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.crop")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.crop")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:crop text-sm!" />}
                onClick={handleToggleCropMode}
                size="small"
                type={isCropping ? "primary" : "text"}
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.annotate")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.annotate")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:pen-tool text-sm!" />}
                onClick={handleToggleAnnotateMode}
                size="small"
                type={isAnnotating ? "primary" : "text"}
              />
            </Tooltip>
          </div>

          {/* 右侧常用业务操作：复制、Base64、默认应用打开、OCR、QR、保存、备注、分组、收藏、置顶、删除 */}
          <div className="flex items-center gap-1">
            <Button
              disabled={!item}
              icon={<i aria-hidden className="i-lucide:copy text-sm!" />}
              onClick={() => {
                void handleCopyImage();
              }}
              size="small"
              type="primary"
            >
              {t("clipboard:imageViewer.copy")}
            </Button>

            <Tooltip title={t("clipboard:imageViewer.copyBase64")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.copyBase64")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:file-code text-sm!" />}
                onClick={() => {
                  void handleCopyBase64();
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.openDefaultApp")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.openDefaultApp")}
                disabled={!imageSrc}
                icon={
                  <i aria-hidden className="i-lucide:external-link text-sm!" />
                }
                onClick={() => {
                  void handleOpenInDefaultApp();
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.ocr")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.ocr")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:scan-text text-sm!" />}
                loading={ocrLoading}
                onClick={() => {
                  void handleRunOcr();
                }}
                size="small"
                type={ocrOpen ? "primary" : "text"}
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.decodeQr")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.decodeQr")}
                disabled={!imageSrc}
                icon={<i aria-hidden className="i-lucide:qr-code text-sm!" />}
                loading={qrLoading}
                onClick={() => {
                  void handleDecodeQr();
                }}
                size="small"
                type={qrOpen ? "primary" : "text"}
              />
            </Tooltip>

            {item?.kind === "files" ? (
              <Tooltip title={t("clipboard:imageViewer.reveal")}>
                <CustomIconButton
                  aria-label={t("clipboard:imageViewer.reveal")}
                  disabled={!item}
                  icon={
                    <i aria-hidden className="i-lucide:folder-open text-sm!" />
                  }
                  onClick={() => {
                    void handleSaveOrReveal();
                  }}
                  size="small"
                  type="text"
                />
              </Tooltip>
            ) : (
              <Popover
                content={exportPopoverContent}
                onOpenChange={setExportPopoverOpen}
                open={exportPopoverOpen}
                placement="topRight"
                tooltip={t("clipboard:imageViewer.save")}
                trigger="click"
              >
                <CustomIconButton
                  aria-label={t("clipboard:imageViewer.save")}
                  disabled={!item}
                  icon={
                    <i aria-hidden className="i-lucide:download text-sm!" />
                  }
                  loading={exportBusy}
                  size="small"
                  type="text"
                />
              </Popover>
            )}

            <Tooltip title={t("clipboard:imageViewer.editNote")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.editNote")}
                disabled={!item}
                icon={
                  <i
                    aria-hidden
                    className={cn("i-lucide:sticky-note text-sm!", {
                      "text-ant-primary!": Boolean(item?.note),
                    })}
                  />
                }
                onClick={handleOpenNoteModal}
                size="small"
                type="text"
              />
            </Tooltip>

            <Dropdown
              disabled={!item || (groups.length === 0 && !item.groupId)}
              menu={{
                className: "max-h-56 overflow-y-auto",
                items: groupMenuItems,
                onClick: (info) => {
                  void handleMoveToGroup(info);
                },
                selectedKeys: item?.groupId ? [item.groupId] : [UNGROUPED_KEY],
              }}
              onOpenChange={(open) => {
                if (open) void loadGroups();
              }}
              placement="topRight"
              tooltip={t("clipboard:imageViewer.moveToGroup")}
              trigger={["click"]}
            >
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.moveToGroup")}
                disabled={!item || (groups.length === 0 && !item.groupId)}
                icon={
                  <i
                    aria-hidden
                    className={cn("i-lucide:folder-input text-sm!", {
                      "text-ant-primary!": Boolean(item?.groupId),
                    })}
                  />
                }
                size="small"
                type="text"
              />
            </Dropdown>

            <Tooltip
              title={t(
                item?.isFavorite
                  ? "clipboard:imageViewer.unfavorite"
                  : "clipboard:imageViewer.favorite",
              )}
            >
              <CustomIconButton
                aria-label={t(
                  item?.isFavorite
                    ? "clipboard:imageViewer.unfavorite"
                    : "clipboard:imageViewer.favorite",
                )}
                disabled={!item}
                icon={
                  <i
                    aria-hidden
                    className={cn("i-lucide:star text-sm!", {
                      "text-ant-warning!": item?.isFavorite,
                    })}
                  />
                }
                onClick={() => {
                  void handleToggleFavorite();
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip
              title={t(
                item?.isPinned
                  ? "clipboard:imageViewer.unpin"
                  : "clipboard:imageViewer.pin",
              )}
            >
              <CustomIconButton
                aria-label={t(
                  item?.isPinned
                    ? "clipboard:imageViewer.unpin"
                    : "clipboard:imageViewer.pin",
                )}
                disabled={!item}
                icon={
                  <i
                    aria-hidden
                    className={cn("i-lucide:pin text-sm!", {
                      "text-ant-primary!": item?.isPinned,
                    })}
                  />
                }
                onClick={() => {
                  void handleTogglePinned();
                }}
                size="small"
                type="text"
              />
            </Tooltip>

            <Tooltip title={t("clipboard:imageViewer.delete")}>
              <CustomIconButton
                aria-label={t("clipboard:imageViewer.delete")}
                danger
                disabled={!item}
                icon={<i aria-hidden className="i-lucide:trash-2 text-sm!" />}
                onClick={() => {
                  void handleDelete();
                }}
                size="small"
                type="text"
              />
            </Tooltip>
          </div>
        </div>
      ) : null}

      {/* 图片备注编辑弹窗 */}
      <Modal
        confirmLoading={savingNote}
        destroyOnHidden
        okText={t("common:actions.save")}
        onCancel={() => {
          setNoteModalOpen(false);
        }}
        onOk={() => {
          void handleSaveNote();
        }}
        open={noteModalOpen}
        title={t("clipboard:imageViewer.editNote")}
        width={400}
      >
        <Input.TextArea
          autoFocus
          autoSize={{ maxRows: 6, minRows: 3 }}
          onChange={(event) => {
            setNoteDraft(event.target.value);
          }}
          placeholder={t("clipboard:note.placeholder")}
          value={noteDraft}
        />
      </Modal>
    </div>
  );
};

export default ImageViewer;
