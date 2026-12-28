import { rgb as d3Rgb } from "d3-color";

const MAX_CACHE_SIZE = 8192;
const colorCache = new Map<string, [number, number, number, number]>();

function hexVal(c: number): number {
  if (c >= 48 && c <= 57) return c - 48; // 0-9
  if (c >= 65 && c <= 70) return c - 55; // A-F
  if (c >= 97 && c <= 102) return c - 87; // a-f
  return -1;
}

/**
 * Parse a CSS color string (#RGB, #RRGGBB, rgb(...), rgba(...), or named/hsl fallback)
 * into clamped [r, g, b, a] bytes in 0..255. Cached for high hit-rate categorical colorings.
 */
export function parseCssColor(color: string | undefined | null): [number, number, number, number] {
  if (!color) return [0, 0, 0, 0];
  const cached = colorCache.get(color);
  if (cached !== undefined) return cached;

  let rgba: [number, number, number, number] | null = null;
  const len = color.length;

  if (color.charCodeAt(0) === 35) { // '#'
    if (len === 7) {
      const r1 = hexVal(color.charCodeAt(1));
      const r2 = hexVal(color.charCodeAt(2));
      const g1 = hexVal(color.charCodeAt(3));
      const g2 = hexVal(color.charCodeAt(4));
      const b1 = hexVal(color.charCodeAt(5));
      const b2 = hexVal(color.charCodeAt(6));
      if ((r1 | r2 | g1 | g2 | b1 | b2) >= 0) {
        rgba = [(r1 << 4) | r2, (g1 << 4) | g2, (b1 << 4) | b2, 255];
      }
    } else if (len === 4) {
      const r = hexVal(color.charCodeAt(1));
      const g = hexVal(color.charCodeAt(2));
      const b = hexVal(color.charCodeAt(3));
      if ((r | g | b) >= 0) {
        rgba = [(r << 4) | r, (g << 4) | g, (b << 4) | b, 255];
      }
    }
  } else if (
    len > 6 &&
    color.charCodeAt(0) === 114 && // 'r'
    color.charCodeAt(1) === 103 && // 'g'
    color.charCodeAt(2) === 98     // 'b'
  ) {
    const open = color.indexOf("(");
    const close = color.lastIndexOf(")");
    if (open !== -1 && close > open) {
      const parts = color.slice(open + 1, close).split(",");
      if (parts.length === 3 || parts.length === 4) {
        const r = Math.max(0, Math.min(255, Math.round(parseFloat(parts[0]))));
        const g = Math.max(0, Math.min(255, Math.round(parseFloat(parts[1]))));
        const b = Math.max(0, Math.min(255, Math.round(parseFloat(parts[2]))));
        const a = parts.length === 4
          ? Math.max(0, Math.min(255, Math.round(parseFloat(parts[3]) * 255)))
          : 255;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
          rgba = [r, g, b, a];
        }
      }
    }
  }

  if (rgba === null) {
    const parsed = d3Rgb(color);
    if (parsed && !Number.isNaN(parsed.r)) {
      rgba = [
        Math.max(0, Math.min(255, Math.round(parsed.r))),
        Math.max(0, Math.min(255, Math.round(parsed.g))),
        Math.max(0, Math.min(255, Math.round(parsed.b))),
        Math.max(0, Math.min(255, Math.round((parsed.opacity ?? 1) * 255))),
      ];
    } else {
      rgba = [170, 170, 170, 255];
    }
  }

  if (colorCache.size >= MAX_CACHE_SIZE) {
    colorCache.clear();
  }
  colorCache.set(color, rgba);
  return rgba;
}
