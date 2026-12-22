import { layoutTiles, type TileRect } from "./treemap";

export const ZERO_LINE_HEIGHT = 24;

const NARROW_MAP_WIDTH = 700;
const NARROW_BAND_HEIGHT = 74;
const BANDS_PER_WIDE_MAP = 5;
const WIDE_BAND_MIN_HEIGHT = 96;
const WIDE_BAND_MAX_HEIGHT = 150;
const THIN_BAND_MAX_HEIGHT = 44;
const THIN_BAND_RATIO = 0.6;
const MIN_SIDE_SHARE = 0.09;
const TWO_BANDS_MIN_THEMES = 9;
const TWO_BANDS_MIN_HEIGHT = 150;
const TALL_TILE_PENALTY = 1.25;
const BAND_COUNT_PENALTY = 0.6;

export interface RatedTile {
  readonly key: string;
  readonly weight: number;
  readonly rate: number | null;
}

export interface RateBand {
  readonly y: number;
  readonly topRate: number | null;
  readonly touchesZeroLine: boolean;
}

export interface ZeroLine {
  readonly y: number;
  readonly h: number;
}

export interface WaterlineLayout {
  readonly rects: TileRect[];
  readonly bands: RateBand[];
  readonly zeroLine: ZeroLine | null;
}

interface SideLayout {
  readonly rects: TileRect[];
  readonly bands: RateBand[];
}

const EMPTY_SIDE: SideLayout = { rects: [], bands: [] };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const totalWeight = (tiles: readonly RatedTile[]) => tiles.reduce((sum, tile) => sum + tile.weight, 0);

function targetBandHeight(width: number, height: number): number {
  return width < NARROW_MAP_WIDTH ? NARROW_BAND_HEIGHT : clamp(height / BANDS_PER_WIDE_MAP, WIDE_BAND_MIN_HEIGHT, WIDE_BAND_MAX_HEIGHT);
}

function splitByWeight(tiles: readonly RatedTile[], count: number): RatedTile[][] {
  const total = totalWeight(tiles);
  const bands: RatedTile[][] = [];
  let current: RatedTile[] = [];
  let reached = 0;
  let filled = 0;
  for (const tile of tiles) {
    current.push(tile);
    reached += tile.weight;
    if (reached < (total * (filled + 1)) / count - 1e-9) continue;
    bands.push(current);
    current = [];
    filled = Math.max(filled + 1, Math.floor((reached / total) * count + 1e-6));
  }
  if (current.length > 0) bands.push(current);
  return bands;
}

function mergeThinBands(bands: readonly RatedTile[][], height: number, minHeight: number): RatedTile[][] {
  const total = bands.reduce((sum, band) => sum + totalWeight(band), 0);
  const merged = bands.map((band) => [...band]);
  for (let index = merged.length - 1; index >= 0 && merged.length > 1; index -= 1) {
    if ((height * totalWeight(merged[index]!)) / total >= minHeight) continue;
    const [thin] = merged.splice(index, 1);
    if (index > 0) merged[index - 1]!.push(...thin!);
    else merged[0]!.unshift(...thin!);
  }
  return merged;
}

function placeBands(bands: readonly RatedTile[][], width: number, height: number): SideLayout {
  const total = bands.reduce((sum, band) => sum + totalWeight(band), 0);
  const rects: TileRect[] = [];
  const marks: RateBand[] = [];
  let y = 0;
  bands.forEach((band, index) => {
    const bandHeight = (height * totalWeight(band)) / total;
    const mirrored = index % 2 === 1;
    marks.push({ y, topRate: band[0]!.rate, touchesZeroLine: false });
    for (const rect of layoutTiles([...band].sort((a, b) => b.weight - a.weight), width, bandHeight)) {
      rects.push({ ...rect, x: mirrored ? width - rect.x - rect.w : rect.x, y: y + rect.y });
    }
    y += bandHeight;
  });
  return { rects, bands: marks };
}

function stretchCost(rects: readonly TileRect[], width: number, height: number): number {
  return rects.reduce((cost, rect) => {
    const ratio = rect.w > rect.h ? rect.w / Math.max(rect.h, 1) : (TALL_TILE_PENALTY * rect.h) / Math.max(rect.w, 1);
    return cost + (ratio * rect.w * rect.h) / (width * height);
  }, 0);
}

function layoutSide(tiles: readonly RatedTile[], width: number, height: number, bandHeight: number): SideLayout {
  if (tiles.length === 0) return EMPTY_SIDE;
  const fewest = tiles.length >= TWO_BANDS_MIN_THEMES && height > TWO_BANDS_MIN_HEIGHT ? 2 : 1;
  const wanted = clamp(Math.max(Math.round(height / bandHeight), fewest), 1, tiles.length);
  const minHeight = Math.min(THIN_BAND_MAX_HEIGHT, bandHeight * THIN_BAND_RATIO);
  let best = EMPTY_SIDE;
  let bestCost = Infinity;
  for (let count = Math.max(1, wanted - 1); count <= Math.min(wanted + 1, tiles.length); count += 1) {
    const placed = placeBands(mergeThinBands(splitByWeight(tiles, count), height, minHeight), width, height);
    const cost = stretchCost(placed.rects, width, height) + Math.abs(count - wanted) * BAND_COUNT_PENALTY;
    if (cost >= bestCost) continue;
    best = placed;
    bestCost = cost;
  }
  return best;
}

function belowZeroLine({ rects, bands }: SideLayout, offset: number): SideLayout {
  return {
    rects: rects.map((rect) => ({ ...rect, y: rect.y + offset })),
    bands: bands.map((band, index) => ({ ...band, y: band.y + offset, touchesZeroLine: index === 0 })),
  };
}

const heldRate = (tile: RatedTile) => tile.rate ?? 0;

export function layoutWaterline(tiles: readonly RatedTile[], width: number, height: number): WaterlineLayout {
  if (tiles.length === 0 || width <= 0 || height <= 0) return { rects: [], bands: [], zeroLine: null };
  const byRate = [...tiles].sort((a, b) => heldRate(b) - heldRate(a) || Number(a.rate === null) - Number(b.rate === null));
  const above = byRate.filter((tile) => heldRate(tile) >= 0);
  const below = byRate.filter((tile) => heldRate(tile) < 0);
  const movedBothWays = below.length > 0 && above.some((tile) => heldRate(tile) > 0);
  const bandHeight = targetBandHeight(width, height);
  if (!movedBothWays || height <= ZERO_LINE_HEIGHT) {
    return { ...layoutSide(byRate, width, height, bandHeight), zeroLine: null };
  }
  const free = height - ZERO_LINE_HEIGHT;
  const aboveHeight = free * clamp(totalWeight(above) / totalWeight(byRate), MIN_SIDE_SHARE, 1 - MIN_SIDE_SHARE);
  const upper = layoutSide(above, width, aboveHeight, bandHeight);
  const lower = belowZeroLine(layoutSide(below, width, free - aboveHeight, bandHeight), aboveHeight + ZERO_LINE_HEIGHT);
  return {
    rects: [...upper.rects, ...lower.rects],
    bands: [...upper.bands, ...lower.bands],
    zeroLine: { y: aboveHeight, h: ZERO_LINE_HEIGHT },
  };
}
