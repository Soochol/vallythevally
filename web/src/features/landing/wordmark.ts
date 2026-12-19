import { clamp01 } from "./particleTypes";

export interface WordmarkRaster {
  readonly width: number;
  readonly height: number;
  readonly totalWidth: number;
  readonly tWidth: number;
  readonly iWidth: number;
  readonly points: number[];
}

function distanceToSegment(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x0, py - y0);
  const t = clamp01(((px - x0) * dx + (py - y0) * dy) / lenSq);
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

function insideGlyphK(px: number, py: number, x0: number, kWidth: number, fontSize: number): boolean {
  const stemLeft = x0 + kWidth * 0.14;
  const stemRight = x0 + kWidth * 0.4;
  if (px >= stemLeft && px <= stemRight && py >= fontSize * 0.22 && py <= fontSize) return true;
  const radius = Math.max(2, fontSize * 0.09);
  if (distanceToSegment(px, py, x0 + kWidth * 0.36, fontSize * 0.72, x0 + kWidth * 0.88, fontSize * 0.44) <= radius) {
    return true;
  }
  return distanceToSegment(px, py, x0 + kWidth * 0.44, fontSize * 0.64, x0 + kWidth * 0.9, fontSize) <= radius;
}

function sampleMaskPoints(
  width: number,
  height: number,
  targetPointCount: number,
  isInside: (x: number, y: number) => boolean,
): number[] {
  let area = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (isInside(x, y)) area += 4;
    }
  }
  if (area <= 0) return [];
  const gs = Math.max(2.4, Math.sqrt(area / Math.max(1, targetPointCount)));
  const points: number[] = [];
  for (let y = gs / 2; y < height; y += gs) {
    for (let x = gs / 2; x < width; x += gs) {
      if (isInside(x, y)) points.push(x, y);
    }
  }
  return points;
}

function rasterizeWordmarkFallback(fontSize: number, targetPointCount: number): WordmarkRaster {
  const tWidth = fontSize * 0.42;
  const iWidth = fontSize * 0.26;
  const kWidth = fontSize * 0.56;
  const totalWidth = Math.max(8, Math.ceil(tWidth + iWidth + kWidth * 2));
  const width = totalWidth + 8;
  const height = Math.max(8, Math.ceil(fontSize * 1.3));
  const tX = 4;
  const iX = tX + tWidth;
  const k1X = iX + iWidth;
  const k2X = k1X + kWidth;

  const points = sampleMaskPoints(width, height, targetPointCount, (px, py) => {
    if (
      (px >= tX + tWidth * 0.34 && px <= tX + tWidth * 0.66 && py >= fontSize * 0.24 && py <= fontSize)
      || (px >= tX + tWidth * 0.08 && px <= tX + tWidth * 0.92 && py >= fontSize * 0.42 && py <= fontSize * 0.56)
    ) {
      return true;
    }
    if (px >= iX + iWidth * 0.24 && px <= iX + iWidth * 0.76 && py >= fontSize * 0.42 && py <= fontSize) {
      return true;
    }
    if (insideGlyphK(px, py, k1X, kWidth, fontSize)) return true;
    return insideGlyphK(px, py, k2X, kWidth, fontSize);
  });

  return { width, height, totalWidth, tWidth, iWidth, points };
}

export function rasterizeWordmark(fontSize: number, targetPointCount: number): WordmarkRaster {
  if (typeof document === "undefined") return rasterizeWordmarkFallback(fontSize, targetPointCount);
  const offscreen = document.createElement("canvas");
  const ctx = offscreen.getContext("2d", { willReadFrequently: true });
  if (!ctx) return rasterizeWordmarkFallback(fontSize, targetPointCount);

  const word = "t\u0131kk";
  const font = `800 ${fontSize}px "Pretendard Variable", Pretendard, "Noto Sans CJK KR", "Apple SD Gothic Neo", system-ui, sans-serif`;
  ctx.font = font;
  const totalWidth = Math.ceil(ctx.measureText(word).width);
  if (totalWidth <= 0) return rasterizeWordmarkFallback(fontSize, targetPointCount);

  const tWidth = ctx.measureText("t").width;
  const iWidth = ctx.measureText("\u0131").width;
  offscreen.width = totalWidth + 8;
  offscreen.height = Math.max(8, Math.ceil(fontSize * 1.3));
  ctx.font = font;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(word, 4, fontSize);

  const data = ctx.getImageData(0, 0, offscreen.width, offscreen.height).data;
  const points = sampleMaskPoints(
    offscreen.width,
    offscreen.height,
    targetPointCount,
    (x, y) => (data[(Math.floor(y) * offscreen.width + Math.floor(x)) * 4 + 3] ?? 0) > 128,
  );
  if (points.length === 0) return rasterizeWordmarkFallback(fontSize, targetPointCount);
  return { width: offscreen.width, height: offscreen.height, totalWidth, tWidth, iWidth, points };
}
