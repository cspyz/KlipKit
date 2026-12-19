import type { ImageExportFormat } from "@/types/clipboard";

export type LoadedBitmap = {
  close?: () => void;
  height: number;
  source: CanvasImageSource;
  width: number;
};

/**
 * 尽量走 fetch + Blob + createImageBitmap 加载无污染位图；
 * 若当前环境不支持 fetch 自定义协议则退回 DOM <img> 元素（调用方随后再兜底）。
 */
export async function loadUntaintedImageBitmap(
  imageSrc: string,
  imgElement?: HTMLImageElement | null,
): Promise<LoadedBitmap> {
  try {
    const response = await fetch(imageSrc);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    return {
      close: () => {
        bitmap.close();
      },
      height: bitmap.height,
      source: bitmap,
      width: bitmap.width,
    };
  } catch {
    if (
      imgElement?.complete &&
      imgElement.naturalWidth > 0 &&
      imgElement.naturalHeight > 0
    ) {
      return {
        height: imgElement.naturalHeight,
        source: imgElement,
        width: imgElement.naturalWidth,
      };
    }
    throw new Error("failed to decode image source");
  }
}

/**
 * 按当前预览旋转角度及目标格式（JPG / WebP）与质量渲染并导出 base64 Data URL。
 * JPG 格式不承载透明通道，预先填充白色背景以免透明像素发黑。
 */
export async function encodeImageToDataUrl(
  imageSrc: string,
  format: Exclude<ImageExportFormat, "png">,
  quality: number,
  rotation: number,
  imgElement?: HTMLImageElement | null,
): Promise<string> {
  const loaded = await loadUntaintedImageBitmap(imageSrc, imgElement);
  try {
    const normalizedRot = ((rotation % 360) + 360) % 360;
    const swapped = normalizedRot === 90 || normalizedRot === 270;
    const targetW = swapped ? loaded.height : loaded.width;
    const targetH = swapped ? loaded.width : loaded.height;

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }

    if (format === "jpg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
    }

    ctx.save();
    ctx.translate(targetW / 2, targetH / 2);
    ctx.rotate((normalizedRot * Math.PI) / 180);
    ctx.drawImage(
      loaded.source,
      -loaded.width / 2,
      -loaded.height / 2,
      loaded.width,
      loaded.height,
    );
    ctx.restore();

    const mime = format === "jpg" ? "image/jpeg" : "image/webp";
    const clampedQuality = Math.min(1, Math.max(0.1, quality / 100));
    return canvas.toDataURL(mime, clampedQuality);
  } finally {
    loaded.close?.();
  }
}
