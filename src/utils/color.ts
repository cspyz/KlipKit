export interface ParsedCssColorFormats {
  hex: string;
  rgb: string;
  hsl: string;
}

const clampChannel = (value: number) => {
  return Math.max(0, Math.min(255, Math.round(value)));
};

const clampAlpha = (value: number) => {
  return Math.max(0, Math.min(1, value));
};

const toHexByte = (value: number) => {
  return clampChannel(value).toString(16).padStart(2, "0").toUpperCase();
};

const rgbaToHsl = (r: number, g: number, b: number, a: number) => {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  const hDeg = Math.round(h * 360);
  const sPct = Math.round(s * 100);
  const lPct = Math.round(l * 100);

  if (a < 0.999) {
    return `hsla(${hDeg}, ${sPct}%, ${lPct}%, ${Number(a.toFixed(2))})`;
  }
  return `hsl(${hDeg}, ${sPct}%, ${lPct}%)`;
};

const formatFromRgba = (
  r: number,
  g: number,
  b: number,
  a: number,
): ParsedCssColorFormats => {
  const rc = clampChannel(r);
  const gc = clampChannel(g);
  const bc = clampChannel(b);
  const ac = clampAlpha(a);

  const hex =
    ac < 0.999
      ? `#${toHexByte(rc)}${toHexByte(gc)}${toHexByte(bc)}${toHexByte(ac * 255)}`
      : `#${toHexByte(rc)}${toHexByte(gc)}${toHexByte(bc)}`;
  const rgb =
    ac < 0.999
      ? `rgba(${rc}, ${gc}, ${bc}, ${Number(ac.toFixed(2))})`
      : `rgb(${rc}, ${gc}, ${bc})`;
  const hsl = rgbaToHsl(rc, gc, bc, ac);

  return { hex, hsl, rgb };
};

const parseHexColor = (trimmed: string): ParsedCssColorFormats | null => {
  const hexBody = trimmed.slice(1);
  if (!/^[0-9a-f]+$/i.test(hexBody)) return null;

  if (hexBody.length === 3 || hexBody.length === 4) {
    const r = Number.parseInt(hexBody[0] + hexBody[0], 16);
    const g = Number.parseInt(hexBody[1] + hexBody[1], 16);
    const b = Number.parseInt(hexBody[2] + hexBody[2], 16);
    const a =
      hexBody.length === 4
        ? Number.parseInt(hexBody[3] + hexBody[3], 16) / 255
        : 1;
    return formatFromRgba(r, g, b, a);
  }

  if (hexBody.length === 6 || hexBody.length === 8) {
    const r = Number.parseInt(hexBody.slice(0, 2), 16);
    const g = Number.parseInt(hexBody.slice(2, 4), 16);
    const b = Number.parseInt(hexBody.slice(4, 6), 16);
    const a =
      hexBody.length === 8 ? Number.parseInt(hexBody.slice(6, 8), 16) / 255 : 1;
    return formatFromRgba(r, g, b, a);
  }

  return null;
};

const parseAlphaToken = (token?: string): number | null => {
  if (!token) return 1;
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    const num = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(num) ? clampAlpha(num / 100) : null;
  }
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) ? clampAlpha(num) : null;
};

const parseRgbFunction = (trimmed: string): ParsedCssColorFormats | null => {
  const match = trimmed.match(/^rgba?\(\s*(.+?)\s*\)$/i);
  if (!match) return null;

  const body = match[1];
  const [colorPart, slashAlpha] = body.split("/").map((s) => {
    return s.trim();
  });
  const tokens = colorPart.includes(",")
    ? colorPart.split(",").map((s) => {
        return s.trim();
      })
    : colorPart.split(/\s+/);

  if (tokens.length < 3 || tokens.length > 4) return null;

  const channels = tokens.slice(0, 3).map((token) => {
    if (token.endsWith("%")) {
      const pct = Number.parseFloat(token.slice(0, -1));
      return Number.isFinite(pct) ? (pct / 100) * 255 : Number.NaN;
    }
    return Number.parseFloat(token);
  });

  if (
    channels.some((c) => {
      return !Number.isFinite(c);
    })
  ) {
    return null;
  }

  const alpha = parseAlphaToken(slashAlpha ?? tokens[3]);
  if (alpha === null) return null;

  return formatFromRgba(channels[0], channels[1], channels[2], alpha);
};

const hueToRgb = (p: number, q: number, t: number) => {
  let wrapped = t;
  if (wrapped < 0) wrapped += 1;
  if (wrapped > 1) wrapped -= 1;
  if (wrapped < 1 / 6) return p + (q - p) * 6 * wrapped;
  if (wrapped < 1 / 2) return q;
  if (wrapped < 2 / 3) return p + (q - p) * (2 / 3 - wrapped) * 6;
  return p;
};

const parseHslFunction = (trimmed: string): ParsedCssColorFormats | null => {
  const match = trimmed.match(/^hsla?\(\s*(.+?)\s*\)$/i);
  if (!match) return null;

  const body = match[1];
  const [colorPart, slashAlpha] = body.split("/").map((s) => {
    return s.trim();
  });
  const tokens = colorPart.includes(",")
    ? colorPart.split(",").map((s) => {
        return s.trim();
      })
    : colorPart.split(/\s+/);

  if (tokens.length < 3 || tokens.length > 4) return null;

  const rawH = tokens[0].replace(/deg$/i, "");
  const h = Number.parseFloat(rawH);
  const s = Number.parseFloat(tokens[1].replace(/%$/, "")) / 100;
  const l = Number.parseFloat(tokens[2].replace(/%$/, "")) / 100;
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l)) {
    return null;
  }

  const alpha = parseAlphaToken(slashAlpha ?? tokens[3]);
  if (alpha === null) return null;

  const hNorm = (((h % 360) + 360) % 360) / 360;
  const sClamped = Math.max(0, Math.min(1, s));
  const lClamped = Math.max(0, Math.min(1, l));

  if (sClamped === 0) {
    const gray = lClamped * 255;
    return formatFromRgba(gray, gray, gray, alpha);
  }

  const q =
    lClamped < 0.5
      ? lClamped * (1 + sClamped)
      : lClamped + sClamped - lClamped * sClamped;
  const p = 2 * lClamped - q;
  const r = hueToRgb(p, q, hNorm + 1 / 3) * 255;
  const g = hueToRgb(p, q, hNorm) * 255;
  const b = hueToRgb(p, q, hNorm - 1 / 3) * 255;

  return formatFromRgba(r, g, b, alpha);
};

/**
 * 将 #HEX / rgb() / hsl() 颜色字符串解析为标准 HEX、RGB、HSL 三种复制格式。
 */
export function parseCssColorToFormats(
  raw: string,
): ParsedCssColorFormats | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("#")) {
    return parseHexColor(trimmed);
  }
  if (/^rgba?\(/i.test(trimmed)) {
    return parseRgbFunction(trimmed);
  }
  if (/^hsla?\(/i.test(trimmed)) {
    return parseHslFunction(trimmed);
  }
  return null;
}
