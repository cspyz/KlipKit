import { Button } from "antd";
import type { FC, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveAnnotatedClipboardImage } from "@/commands";
import CustomIconButton from "@/components/CustomIconButton";
import Tooltip from "@/components/Tooltip";
import type { ImageCropMode } from "@/types/clipboard";
import { cn } from "@/utils/cn";
import { getMessageApi } from "@/utils/feedback";
import { loadUntaintedImageBitmap } from "./imageExport";

export type AnnotateTool = "arrow" | "highlight" | "mosaic" | "rect";

interface Point2D {
  x: number;
  y: number;
}

interface Size2D {
  height: number;
  width: number;
}

type AnnotateOp =
  | {
      color: string;
      end: Point2D;
      kind: "arrow" | "rect";
      start: Point2D;
      strokeWidth: number;
    }
  | {
      color: string;
      kind: "highlight";
      points: Point2D[];
      strokeWidth: number;
    }
  | {
      blockSize: number;
      cells: Array<{ cx: number; cy: number; rgba: string }>;
      kind: "mosaic";
    };

const ANNOTATE_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#3b82f6",
  "#ffffff",
] as const;

const SIZE_PRESETS = [
  { id: "sm", scale: 1 },
  { id: "md", scale: 1.75 },
  { id: "lg", scale: 2.75 },
] as const;

type SizePresetId = (typeof SIZE_PRESETS)[number]["id"];

interface UseImageAnnotatorOptions {
  active: boolean;
  imageSrc: string | null;
  imgRef: RefObject<HTMLImageElement | null>;
  itemId: string | undefined;
  naturalSize: Size2D | null;
  onDone: () => void;
  onSavedNew: () => void;
}

/**
 * 轻量图片标注与不可逆马赛克核心状态与渲染逻辑：
 * 在自然像素坐标系（naturalWidth × naturalHeight）下记录操作列表并支持撤销/重做/烘焙导出。
 */
export function useImageAnnotator(options: UseImageAnnotatorOptions) {
  const { active, imageSrc, imgRef, itemId, naturalSize, onDone, onSavedNew } =
    options;
  const { t } = useTranslation(["clipboard", "common"]);

  const [tool, setTool] = useState<AnnotateTool>("rect");
  const [color, setColor] = useState<string>(ANNOTATE_COLORS[0]);
  const [sizePreset, setSizePreset] = useState<SizePresetId>("md");
  const [history, setHistory] = useState<AnnotateOp[][]>([[]]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [busy, setBusy] = useState(false);

  const sourceImageDataRef = useRef<ImageData | null>(null);
  const activeOpRef = useRef<AnnotateOp | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const ops = history[historyIndex] ?? [];
  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;
  const hasOps = ops.length > 0;

  // 切换图片或关闭标注时清空记录并释放像素缓存。
  // biome-ignore lint/correctness/useExhaustiveDependencies: itemId/imageSrc 改变必须重置标注状态
  useEffect(() => {
    setHistory([[]]);
    setHistoryIndex(0);
    activeOpRef.current = null;
    sourceImageDataRef.current = null;
  }, [imageSrc, itemId]);

  // 进入标注模式后，异步解码一次原图像素数据以支持真实像素马赛克。
  useEffect(() => {
    if (!active || !imageSrc || !naturalSize) return;
    if (sourceImageDataRef.current) return;

    let cancelled = false;
    void (async () => {
      try {
        const loaded = await loadUntaintedImageBitmap(imageSrc, imgRef.current);
        try {
          if (cancelled) return;
          const off = document.createElement("canvas");
          off.width = naturalSize.width;
          off.height = naturalSize.height;
          const ctx = off.getContext("2d");
          if (!ctx) return;
          ctx.drawImage(
            loaded.source,
            0,
            0,
            naturalSize.width,
            naturalSize.height,
          );
          if (!cancelled) {
            sourceImageDataRef.current = ctx.getImageData(
              0,
              0,
              naturalSize.width,
              naturalSize.height,
            );
          }
        } finally {
          loaded.close?.();
        }
      } catch {
        // 像素读取失败时仍保留其它矢量标注工具可用。
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active, imageSrc, imgRef, naturalSize]);

  const redrawOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const op of ops) {
      drawAnnotateOp(ctx, op);
    }
    if (activeOpRef.current) {
      drawAnnotateOp(ctx, activeOpRef.current);
    }
  }, [ops]);

  useEffect(() => {
    if (active) {
      redrawOverlay();
    }
  }, [active, redrawOverlay]);

  const pushNextOps = useCallback(
    (nextOps: AnnotateOp[]) => {
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIndex + 1);
        return [...sliced, nextOps];
      });
      setHistoryIndex((idx) => idx + 1);
    },
    [historyIndex],
  );

  const undo = useCallback(() => {
    setHistoryIndex((idx) => Math.max(0, idx - 1));
  }, []);

  const redo = useCallback(() => {
    setHistoryIndex((idx) => Math.min(history.length - 1, idx + 1));
  }, [history.length]);

  const clear = useCallback(() => {
    if (ops.length === 0) return;
    pushNextOps([]);
  }, [ops.length, pushNextOps]);

  const baseUnit = naturalSize
    ? Math.max(
        2,
        Math.min(
          6,
          Math.round(Math.max(naturalSize.width, naturalSize.height) / 480),
        ),
      )
    : 3;
  const sizeScale =
    SIZE_PRESETS.find((preset) => preset.id === sizePreset)?.scale ?? 1.75;

  const computeMosaicBlockColor = useCallback(
    (cellX: number, cellY: number, blockSize: number): string => {
      const imgData = sourceImageDataRef.current;
      if (!imgData) return "rgba(128,128,128,0.92)";

      const startX = Math.max(0, cellX * blockSize);
      const startY = Math.max(0, cellY * blockSize);
      const endX = Math.min(imgData.width, startX + blockSize);
      const endY = Math.min(imgData.height, startY + blockSize);
      if (startX >= endX || startY >= endY) return "rgba(128,128,128,0.92)";

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;
      const data = imgData.data;

      for (let y = startY; y < endY; y += 2) {
        for (let x = startX; x < endX; x += 2) {
          const idx = (y * imgData.width + x) * 4;
          rSum += data[idx];
          gSum += data[idx + 1];
          bSum += data[idx + 2];
          aSum += data[idx + 3];
          count += 1;
        }
      }
      if (count === 0) return "rgba(128,128,128,0.92)";
      const r = Math.round(rSum / count);
      const g = Math.round(gSum / count);
      const b = Math.round(bSum / count);
      const a = Math.max(0.25, aSum / count / 255);
      return `rgba(${r},${g},${b},${a.toFixed(2)})`;
    },
    [],
  );

  const stampMosaicAtPoint = useCallback(
    (op: Extract<AnnotateOp, { kind: "mosaic" }>, pt: Point2D) => {
      const cx = Math.floor(pt.x / op.blockSize);
      const cy = Math.floor(pt.y / op.blockSize);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const bx = cx + dx;
          const by = cy + dy;
          if (bx < 0 || by < 0) continue;
          if (
            naturalSize &&
            (bx * op.blockSize >= naturalSize.width ||
              by * op.blockSize >= naturalSize.height)
          ) {
            continue;
          }
          if (!op.cells.some((c) => c.cx === bx && c.cy === by)) {
            op.cells.push({
              cx: bx,
              cy: by,
              rgba: computeMosaicBlockColor(bx, by, op.blockSize),
            });
          }
        }
      }
    },
    [computeMosaicBlockColor, naturalSize],
  );

  const beginStroke = useCallback(
    (pt: Point2D) => {
      if (tool === "rect" || tool === "arrow") {
        activeOpRef.current = {
          color,
          end: pt,
          kind: tool,
          start: pt,
          strokeWidth: Math.max(2, Math.round(baseUnit * sizeScale)),
        };
      } else if (tool === "highlight") {
        activeOpRef.current = {
          color,
          kind: "highlight",
          points: [pt],
          strokeWidth: Math.max(8, Math.round(baseUnit * 3.4 * sizeScale)),
        };
      } else {
        const blockSize = Math.max(8, Math.round(baseUnit * 2.5 * sizeScale));
        const mosaicOp: Extract<AnnotateOp, { kind: "mosaic" }> = {
          blockSize,
          cells: [],
          kind: "mosaic",
        };
        stampMosaicAtPoint(mosaicOp, pt);
        activeOpRef.current = mosaicOp;
      }
      redrawOverlay();
    },
    [baseUnit, color, redrawOverlay, sizeScale, stampMosaicAtPoint, tool],
  );

  const extendStroke = useCallback(
    (pt: Point2D) => {
      const cur = activeOpRef.current;
      if (!cur) return;
      if (cur.kind === "rect" || cur.kind === "arrow") {
        cur.end = pt;
      } else if (cur.kind === "highlight") {
        const last = cur.points[cur.points.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
          cur.points.push(pt);
        }
      } else if (cur.kind === "mosaic") {
        stampMosaicAtPoint(cur, pt);
      }
      redrawOverlay();
    },
    [redrawOverlay, stampMosaicAtPoint],
  );

  const commitStroke = useCallback(() => {
    const cur = activeOpRef.current;
    if (!cur) return;
    activeOpRef.current = null;

    if (cur.kind === "rect" || cur.kind === "arrow") {
      if (Math.hypot(cur.end.x - cur.start.x, cur.end.y - cur.start.y) < 3) {
        redrawOverlay();
        return;
      }
    } else if (cur.kind === "mosaic" && cur.cells.length === 0) {
      redrawOverlay();
      return;
    }

    pushNextOps([...ops, cur]);
  }, [ops, pushNextOps, redrawOverlay]);

  const exportAnnotated = useCallback(
    async (mode: ImageCropMode) => {
      if (!itemId || !imageSrc || !naturalSize || busy) return;

      setBusy(true);
      try {
        const loaded = await loadUntaintedImageBitmap(imageSrc, imgRef.current);
        try {
          const canvas = document.createElement("canvas");
          canvas.width = naturalSize.width;
          canvas.height = naturalSize.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            throw new Error("2D canvas context unavailable");
          }

          ctx.drawImage(
            loaded.source,
            0,
            0,
            naturalSize.width,
            naturalSize.height,
          );
          for (const op of ops) {
            drawAnnotateOp(ctx, op);
          }

          const pngDataUrl = canvas.toDataURL("image/png");
          const result = await saveAnnotatedClipboardImage(
            itemId,
            pngDataUrl,
            mode,
          );

          if (mode === "copy") {
            getMessageApi().success(t("clipboard:imageViewer.annotateCopied"));
          } else if (mode === "saveAsNew") {
            getMessageApi().success(
              t("clipboard:imageViewer.annotateSavedNew"),
            );
            onSavedNew();
          } else if (result.path) {
            getMessageApi().success(
              t("clipboard:imageViewer.annotateExported"),
            );
          }
          onDone();
        } finally {
          loaded.close?.();
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, imageSrc, imgRef, itemId, naturalSize, onDone, onSavedNew, ops, t],
  );

  return {
    beginStroke,
    busy,
    canRedo,
    canUndo,
    canvasRef,
    clear,
    color,
    commitStroke,
    exportAnnotated,
    extendStroke,
    hasOps,
    redo,
    setColor,
    setSizePreset,
    setTool,
    sizePreset,
    tool,
    undo,
  };
}

export type ImageAnnotatorController = ReturnType<typeof useImageAnnotator>;

interface ImageAnnotatorCanvasProps {
  controller: ImageAnnotatorController;
  naturalSize: Size2D;
  rotation: number;
  scale: number;
  wrapperRef: RefObject<HTMLDivElement | null>;
}

/**
 * 覆盖在图片自然尺寸容器上的透明标注画布，自动把屏幕指针位置逆变到自然像素坐标。
 */
export const ImageAnnotatorCanvas: FC<ImageAnnotatorCanvasProps> = (props) => {
  const { controller, naturalSize, rotation, scale, wrapperRef } = props;
  const activePointerIdRef = useRef<number | null>(null);

  const toNaturalPoint = (clientX: number, clientY: number): Point2D => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return { x: 0, y: 0 };

    const rect = wrapper.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = (clientX - cx) / Math.max(0.01, scale);
    const dy = (clientY - cy) / Math.max(0.01, scale);
    const rad = (-rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const ux = dx * cos - dy * sin;
    const uy = dx * sin + dy * cos;

    return {
      x: Math.min(naturalSize.width, Math.max(0, naturalSize.width / 2 + ux)),
      y: Math.min(naturalSize.height, Math.max(0, naturalSize.height / 2 + uy)),
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointerIdRef.current = event.pointerId;
    controller.beginStroke(toNaturalPoint(event.clientX, event.clientY));
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;

    event.stopPropagation();
    controller.extendStroke(toNaturalPoint(event.clientX, event.clientY));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;

    activePointerIdRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    controller.commitStroke();
  };

  return (
    <canvas
      className="absolute inset-0 size-full cursor-crosshair touch-none"
      height={naturalSize.height}
      onPointerCancel={handlePointerUp}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      ref={controller.canvasRef}
      width={naturalSize.width}
    />
  );
};

interface ImageAnnotatorToolbarProps {
  controller: ImageAnnotatorController;
  onCancel: () => void;
}

/**
 * 悬浮在主画布顶部的轻标注工具栏：工具切换、色板、线宽、撤销重做及保存/导出动作。
 */
export const ImageAnnotatorToolbar: FC<ImageAnnotatorToolbarProps> = (
  props,
) => {
  const { controller, onCancel } = props;
  const { t } = useTranslation(["clipboard", "common"]);

  const toolButtons: ReadonlyArray<{
    icon: string;
    id: AnnotateTool;
    labelKey: string;
  }> = [
    {
      icon: "i-lucide:square",
      id: "rect",
      labelKey: "clipboard:imageViewer.annotateTools.rect",
    },
    {
      icon: "i-lucide:arrow-up-right",
      id: "arrow",
      labelKey: "clipboard:imageViewer.annotateTools.arrow",
    },
    {
      icon: "i-lucide:highlighter",
      id: "highlight",
      labelKey: "clipboard:imageViewer.annotateTools.highlight",
    },
    {
      icon: "i-lucide:grid-3x3",
      id: "mosaic",
      labelKey: "clipboard:imageViewer.annotateTools.mosaic",
    },
  ];

  return (
    <div
      className="absolute top-3 left-1/2 z-20 flex max-w-[95vw] -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-2 border border-ant-border-secondary bg-ant-elevated/95 px-2.5 py-1.5 shadow-lg backdrop-blur"
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      {toolButtons.map((btn) => {
        return (
          <Tooltip key={btn.id} title={t(btn.labelKey)}>
            <CustomIconButton
              aria-label={t(btn.labelKey)}
              disabled={controller.busy}
              icon={
                <i aria-hidden="true" className={cn(btn.icon, "text-sm!")} />
              }
              onClick={() => {
                controller.setTool(btn.id);
              }}
              size="small"
              type={controller.tool === btn.id ? "primary" : "text"}
            />
          </Tooltip>
        );
      })}

      <span className="h-4 w-px bg-ant-split" />

      {controller.tool !== "mosaic" ? (
        <div className="flex items-center gap-1">
          {ANNOTATE_COLORS.map((swatch) => {
            const active = controller.color === swatch;
            return (
              <button
                aria-label={swatch}
                className={cn(
                  "size-4 cursor-pointer rounded-full border transition-transform",
                  active
                    ? "scale-110 border-ant-primary ring-2 ring-ant-primary/40"
                    : "border-ant-border-secondary hover:scale-105",
                )}
                key={swatch}
                onClick={() => {
                  controller.setColor(swatch);
                }}
                style={{ backgroundColor: swatch }}
                type="button"
              />
            );
          })}
        </div>
      ) : null}

      <div className="flex items-center gap-0.5">
        {SIZE_PRESETS.map((preset) => {
          const active = controller.sizePreset === preset.id;
          return (
            <button
              className={cn(
                "cursor-pointer rounded-1 border px-1.5 py-0.5 text-[11px] uppercase leading-none",
                active
                  ? "border-ant-primary bg-ant-primary text-white"
                  : "border-ant-border-secondary bg-ant-fill-quaternary text-ant-secondary hover:text-ant-text",
              )}
              key={preset.id}
              onClick={() => {
                controller.setSizePreset(preset.id);
              }}
              type="button"
            >
              {preset.id}
            </button>
          );
        })}
      </div>

      <span className="h-4 w-px bg-ant-split" />

      <Tooltip title={t("clipboard:imageViewer.annotateUndo")}>
        <CustomIconButton
          aria-label={t("clipboard:imageViewer.annotateUndo")}
          disabled={!controller.canUndo || controller.busy}
          icon={<i aria-hidden="true" className="i-lucide:undo-2 text-sm!" />}
          onClick={controller.undo}
          size="small"
          type="text"
        />
      </Tooltip>
      <Tooltip title={t("clipboard:imageViewer.annotateRedo")}>
        <CustomIconButton
          aria-label={t("clipboard:imageViewer.annotateRedo")}
          disabled={!controller.canRedo || controller.busy}
          icon={<i aria-hidden="true" className="i-lucide:redo-2 text-sm!" />}
          onClick={controller.redo}
          size="small"
          type="text"
        />
      </Tooltip>
      <Tooltip title={t("clipboard:imageViewer.annotateClear")}>
        <CustomIconButton
          aria-label={t("clipboard:imageViewer.annotateClear")}
          disabled={!controller.hasOps || controller.busy}
          icon={<i aria-hidden="true" className="i-lucide:eraser text-sm!" />}
          onClick={controller.clear}
          size="small"
          type="text"
        />
      </Tooltip>

      <span className="h-4 w-px bg-ant-split" />

      <Button
        disabled={!controller.hasOps}
        loading={controller.busy}
        onClick={() => {
          void controller.exportAnnotated("copy");
        }}
        size="small"
        type="primary"
      >
        {t("clipboard:imageViewer.annotateCopy")}
      </Button>
      <Button
        disabled={!controller.hasOps || controller.busy}
        onClick={() => {
          void controller.exportAnnotated("saveAsNew");
        }}
        size="small"
      >
        {t("clipboard:imageViewer.annotateSaveNew")}
      </Button>
      <Button
        disabled={!controller.hasOps || controller.busy}
        onClick={() => {
          void controller.exportAnnotated("exportFile");
        }}
        size="small"
      >
        {t("clipboard:imageViewer.annotateExport")}
      </Button>
      <Button disabled={controller.busy} onClick={onCancel} size="small">
        {t("clipboard:imageViewer.annotateDone")}
      </Button>
    </div>
  );
};

function drawAnnotateOp(ctx: CanvasRenderingContext2D, op: AnnotateOp) {
  ctx.save();
  if (op.kind === "mosaic") {
    for (const cell of op.cells) {
      ctx.fillStyle = cell.rgba;
      ctx.fillRect(
        cell.cx * op.blockSize,
        cell.cy * op.blockSize,
        op.blockSize,
        op.blockSize,
      );
    }
    ctx.restore();
    return;
  }

  if (op.kind === "highlight") {
    if (op.points.length === 0) {
      ctx.restore();
      return;
    }
    ctx.globalAlpha = 0.42;
    ctx.strokeStyle = op.color;
    ctx.lineWidth = op.strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(op.points[0].x, op.points[0].y);
    if (op.points.length === 1) {
      ctx.lineTo(op.points[0].x + 0.1, op.points[0].y + 0.1);
    } else {
      for (let i = 1; i < op.points.length; i += 1) {
        ctx.lineTo(op.points[i].x, op.points[i].y);
      }
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (op.kind === "rect") {
    const x = Math.min(op.start.x, op.end.x);
    const y = Math.min(op.start.y, op.end.y);
    const w = Math.abs(op.end.x - op.start.x);
    const h = Math.abs(op.end.y - op.start.y);
    ctx.strokeStyle = op.color;
    ctx.lineWidth = op.strokeWidth;
    ctx.lineJoin = "round";
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
    return;
  }

  // Arrow
  const { start, end, strokeWidth, color } = op;
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const headLen = Math.max(12, strokeWidth * 3.8);
  const shaftEndX = end.x - Math.cos(angle) * (headLen * 0.55);
  const shaftEndY = end.y - Math.sin(angle) * (headLen * 0.55);

  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(
    end.x - headLen * Math.cos(angle - Math.PI / 6),
    end.y - headLen * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    end.x - headLen * Math.cos(angle + Math.PI / 6),
    end.y - headLen * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
