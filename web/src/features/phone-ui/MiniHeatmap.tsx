import { type MouseEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { appliedThemeKey, subscribeTheme } from "../../persist/theme";
import type { MiniMapTile, PhoneDirection } from "./types";

export type MiniHeatmapVariant = "grid" | "strip";

export interface PlacedMiniMapTile {
  readonly tile: MiniMapTile;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const DEFAULT_GAP = 2;

export function tileDirection(tile: MiniMapTile): PhoneDirection {
  if (tile.direction !== undefined) return tile.direction;
  if (tile.changeRate > 0) return "up";
  if (tile.changeRate < 0) return "down";
  return "flat";
}

export function tileIntensity(changeRate: number, maxAbsRate = 5): number {
  if (!Number.isFinite(changeRate) || changeRate === 0) return 0.25;
  const scale = Math.max(0.5, maxAbsRate);
  const ratio = Math.min(1, Math.abs(changeRate) / scale);
  return 0.28 + ratio * 0.64;
}

export function layoutMiniMapTiles(
  tiles: readonly MiniMapTile[],
  width: number,
  height: number,
  variant: MiniHeatmapVariant = "grid",
  gap = DEFAULT_GAP,
): readonly PlacedMiniMapTile[] {
  const usableW = Math.max(0, width);
  const usableH = Math.max(0, height);
  if (tiles.length === 0 || usableW <= 0 || usableH <= 0) return [];

  const positiveWeight = (tile: MiniMapTile): number => (Number.isFinite(tile.weight) && tile.weight > 0 ? tile.weight : 1);

  if (variant === "strip" || tiles.length <= 3) {
    const total = tiles.reduce((sum, tile) => sum + positiveWeight(tile), 0);
    const innerW = Math.max(0, usableW - gap * Math.max(0, tiles.length - 1));
    const placed: PlacedMiniMapTile[] = [];
    let cursor = 0;
    for (let index = 0; index < tiles.length; index++) {
      const tile = tiles[index]!;
      const isLast = index === tiles.length - 1;
      const w = isLast ? Math.max(0, usableW - cursor) : (positiveWeight(tile) / total) * innerW;
      placed.push({ tile, x: cursor, y: 0, w, h: usableH });
      cursor += w + gap;
    }
    return placed;
  }

  const rowCount = tiles.length <= 6 ? 2 : 3;
  const rows: MiniMapTile[][] = Array.from({ length: rowCount }, () => []);
  const sorted = [...tiles].sort((a, b) => positiveWeight(b) - positiveWeight(a));
  const rowTotals = new Array<number>(rowCount).fill(0);
  for (const tile of sorted) {
    let minRow = 0;
    for (let index = 1; index < rowCount; index++) {
      if (rowTotals[index]! < rowTotals[minRow]!) minRow = index;
    }
    rows[minRow]!.push(tile);
    rowTotals[minRow] = rowTotals[minRow]! + positiveWeight(tile);
  }

  const nonEmptyRows = rows.filter((row) => row.length > 0);
  const grandTotal = nonEmptyRows.reduce((sum, row) => sum + row.reduce((acc, tile) => acc + positiveWeight(tile), 0), 0);
  const innerH = Math.max(0, usableH - gap * Math.max(0, nonEmptyRows.length - 1));
  const placed: PlacedMiniMapTile[] = [];
  let cursorY = 0;

  for (let rowIndex = 0; rowIndex < nonEmptyRows.length; rowIndex++) {
    const row = nonEmptyRows[rowIndex]!;
    const rowWeight = row.reduce((acc, tile) => acc + positiveWeight(tile), 0);
    const isLastRow = rowIndex === nonEmptyRows.length - 1;
    const rowH = isLastRow ? Math.max(0, usableH - cursorY) : (rowWeight / grandTotal) * innerH;
    const innerW = Math.max(0, usableW - gap * Math.max(0, row.length - 1));
    let cursorX = 0;
    for (let colIndex = 0; colIndex < row.length; colIndex++) {
      const tile = row[colIndex]!;
      const isLastCol = colIndex === row.length - 1;
      const w = isLastCol ? Math.max(0, usableW - cursorX) : (positiveWeight(tile) / rowWeight) * innerW;
      placed.push({ tile, x: cursorX, y: cursorY, w, h: rowH });
      cursorX += w + gap;
    }
    cursorY += rowH + gap;
  }

  return placed;
}

export function findMiniMapTileAt(
  placed: readonly PlacedMiniMapTile[],
  x: number,
  y: number,
): MiniMapTile | null {
  for (const item of placed) {
    if (x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h) {
      return item.tile;
    }
  }
  return null;
}

interface CanvasThemePalette {
  readonly surface: string;
  readonly tileUp: string;
  readonly tileDown: string;
  readonly flat: string;
  readonly ink: string;
  readonly fontSans: string;
}

function readCanvasPalette(element: HTMLElement): CanvasThemePalette {
  const styles = getComputedStyle(element);
  const token = (name: string): string => styles.getPropertyValue(name).trim();
  return {
    surface: token("--surface") || token("--bg"),
    tileUp: token("--tile-up") || token("--up"),
    tileDown: token("--tile-down") || token("--down"),
    flat: token("--text-2") || token("--text-3"),
    ink: token("--tile-ink-strong") || token("--text"),
    fontSans: token("--font-sans") || "sans-serif",
  };
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let end = text.length - 1;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}${ellipsis}`).width > maxWidth) {
    end -= 1;
  }
  return end > 0 ? `${text.slice(0, end)}${ellipsis}` : "";
}

export interface MiniHeatmapProps {
  readonly tiles: readonly MiniMapTile[];
  readonly variant?: MiniHeatmapVariant;
  readonly width?: number;
  readonly height?: number;
  readonly maxAbsRate?: number;
  readonly label?: string;
  readonly onSelect?: (tile: MiniMapTile) => void;
  readonly className?: string;
}

export function MiniHeatmap({
  tiles,
  variant = "grid",
  width,
  height = variant === "strip" ? 22 : 108,
  maxAbsRate = 5,
  label = "업종 미니 지도",
  onSelect,
  className = "",
}: MiniHeatmapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(360);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => "editorial-dark");

  useEffect(() => {
    if (width !== undefined) return;
    const host = hostRef.current;
    if (!host) return;
    const sync = () => {
      const next = Math.round(host.getBoundingClientRect().width);
      if (next > 0) setMeasuredWidth(next);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => observer.disconnect();
  }, [width]);

  const effectiveWidth = width ?? measuredWidth;

  const placed = useMemo(
    () => layoutMiniMapTiles(tiles, effectiveWidth, height, variant),
    [tiles, effectiveWidth, height, variant],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) ? Math.max(1, window.devicePixelRatio) : 1;
    canvas.width = Math.max(1, Math.round(effectiveWidth * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, effectiveWidth, height);

    const palette = readCanvasPalette(canvas);
    for (const item of placed) {
      const dir = tileDirection(item.tile);
      const alpha = tileIntensity(item.tile.changeRate, maxAbsRate);
      ctx.fillStyle = palette.surface;
      ctx.fillRect(item.x, item.y, item.w, item.h);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = dir === "up" ? palette.tileUp : dir === "down" ? palette.tileDown : palette.flat;
      ctx.fillRect(item.x, item.y, item.w, item.h);
      ctx.restore();

      if (variant === "grid" && item.w >= 46 && item.h >= 34) {
        const padX = 6;
        const maxTextWidth = item.w - padX * 2;
        ctx.fillStyle = palette.ink;
        ctx.textBaseline = "top";
        ctx.font = `600 12px ${palette.fontSans}`;
        const title = truncateText(ctx, item.tile.label, maxTextWidth);
        if (title !== "") ctx.fillText(title, item.x + padX, item.y + 5);

        if (item.tile.sublabel && item.h >= 42) {
          ctx.font = `400 11px ${palette.fontSans}`;
          const sub = truncateText(ctx, item.tile.sublabel, maxTextWidth);
          if (sub !== "") ctx.fillText(sub, item.x + padX, item.y + item.h - 16);
        }
      }
    }
  }, [placed, effectiveWidth, height, maxAbsRate, variant, themeKey]);

  const handleClick = (event: MouseEvent<HTMLCanvasElement>) => {
    if (!onSelect || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const hit = findMiniMapTileAt(placed, event.clientX - rect.left, event.clientY - rect.top);
    if (hit) onSelect(hit);
  };

  return (
    <div
      ref={hostRef}
      style={{ width: width ?? "100%", height }}
      className={className ? `phone-minimap ${className}` : "phone-minimap"}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        data-variant={variant}
        data-tile-count={tiles.length}
        data-interactive={onSelect ? "true" : undefined}
        onClick={onSelect ? handleClick : undefined}
        className="phone-minimap-canvas"
      />
    </div>
  );
}
