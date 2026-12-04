import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import { ACCUMULATION_SURGE_THRESHOLD, isMaInverseAligned, maAlignedCount } from "./etfModel";
import type { RadarLimitOption, RadarScaleOption, RadarZoomPreset } from "./etfUrlState";

export type RadarLaneMode = "side" | "only" | "none";
export type RadarTone = "added" | "aligned" | "removed" | "inverse" | "normal";

export interface RadarBrushDomain {
  readonly x0: number;
  readonly x1: number;
  readonly c0: number;
  readonly c1: number;
  readonly lane: RadarLaneMode;
}

export interface RadarDomain extends RadarBrushDomain {
  readonly maxM: number;
  readonly clip: boolean;
}

export interface RadarLayoutOptions {
  readonly direction: EtfAccumulationDirection;
  readonly width: number;
  readonly limit: RadarLimitOption;
  readonly scale: RadarScaleOption;
  readonly zoom: RadarZoomPreset;
  readonly brush: RadarBrushDomain | null;
}

export interface RadarRect {
  readonly x1: number;
  readonly x2: number;
  readonly y1: number;
  readonly y2: number;
}

export interface RadarItem {
  readonly row: EtfAccumulationRow;
  readonly count: number;
  readonly mag: number | null;
  readonly rank: number;
  readonly bubble: boolean;
  readonly r: number;
  readonly tx: number;
  readonly ty: number;
  readonly cx: number;
  readonly cy: number;
  readonly top: number;
  readonly bot: number;
  readonly isNull: boolean;
  readonly clipped: boolean;
  readonly tone: RadarTone;
}

export interface RadarLabel {
  readonly code: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly anchor: "start" | "middle" | "end";
  readonly far: boolean;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly box: RadarRect;
}

export interface RadarZone {
  readonly show: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly showLabel: boolean;
}

export interface RadarLayout {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly plotW: number;
  readonly plotH: number;
  readonly divX: number;
  readonly narrow: boolean;
  readonly fullDomain: RadarDomain;
  readonly viewDomain: RadarDomain;
  readonly inViewRows: readonly EtfAccumulationRow[];
  readonly items: readonly RadarItem[];
  readonly bubbles: readonly RadarItem[];
  readonly dots: readonly RadarItem[];
  readonly byCode: ReadonlyMap<string, RadarItem>;
  readonly xTicks: readonly number[];
  readonly yTicks: readonly number[];
  readonly zone: RadarZone;
  readonly xFor: (mag: number) => number;
  readonly yFor: (count: number) => number;
  readonly invX: (px: number) => number;
  readonly invY: (py: number) => number;
  readonly laneX: (code: string) => number;
  readonly isInViewDomain: (row: EtfAccumulationRow) => boolean;
}

interface MutableRadarItem {
  row: EtfAccumulationRow;
  count: number;
  mag: number | null;
  rank: number;
  bubble: boolean;
  r: number;
  tx: number;
  ty: number;
  cx: number;
  cy: number;
  top: number;
  bot: number;
  isNull: boolean;
  clipped: boolean;
  tone: RadarTone;
}

const LOG_GAIN = 9;
const CLIP_CAPS = [0.3, 0.5, 1, 2, 3, 5] as const;
const CANDIDATE_X_TICKS = [0, 0.02, 0.05, 0.08, 0.15, 0.3, 0.5, 1, 2, 3, 5] as const;
const EPS = 1e-9;

export function rowEtfCount(row: EtfAccumulationRow, direction: EtfAccumulationDirection): number {
  return direction === "sell" ? row.sellingEtfCount : row.buyingEtfCount;
}

export function rowEdgeCount(row: EtfAccumulationRow, direction: EtfAccumulationDirection): number {
  return direction === "sell" ? row.removedEtfCount : row.addedEtfCount;
}

export function rowMagnitude(row: EtfAccumulationRow, direction: EtfAccumulationDirection): number | null {
  if (row.medianRealChange === null) return null;
  return direction === "sell" ? Math.abs(row.medianRealChange) : Math.max(0, row.medianRealChange);
}

export function rowRadarTone(row: EtfAccumulationRow, direction: EtfAccumulationDirection): RadarTone {
  if (direction === "sell") {
    if (row.removedEtfCount > 0) return "removed";
    if (isMaInverseAligned(row.ma)) return "inverse";
    return "normal";
  }
  if (row.addedEtfCount > 0) return "added";
  if (maAlignedCount(row.ma) === 3) return "aligned";
  return "normal";
}

function hashCodeUnit(code: string): number {
  let h = 2166136261;
  for (let i = 0; i < code.length; i += 1) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

function estimateLabelWidth(text: string): number {
  let width = 6;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 255 ? 11.6 : 6.9;
  }
  return width;
}

function rectsOverlap(a: RadarRect, b: RadarRect): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

export function computeRadarDomain(
  rows: readonly EtfAccumulationRow[],
  direction: EtfAccumulationDirection,
  zoom: RadarZoomPreset,
  brush: RadarBrushDomain | null,
): RadarDomain {
  let maxC = 4;
  const mags: number[] = [];
  for (const row of rows) {
    const c = rowEtfCount(row, direction);
    if (c > maxC) maxC = c;
    const m = rowMagnitude(row, direction);
    if (m !== null) mags.push(m);
  }
  mags.sort((a, b) => a - b);
  const actualMax = mags.length > 0 ? mags[mags.length - 1]! : 0;
  const unclippedMaxM = Math.max(0.5, Math.ceil(Math.max(0.4, actualMax) * 10) / 10);
  const p96 = mags.length > 0 ? mags[Math.min(mags.length - 1, Math.floor(mags.length * 0.96))]! : 0;
  const cap = CLIP_CAPS.find((value) => value >= p96);
  const clip = cap !== undefined && cap < actualMax - EPS;
  const maxM = clip ? cap : unclippedMaxM;

  let x0 = 0;
  let x1 = maxM;
  let c0 = 0.5;
  let c1 = maxC + 0.5;
  let lane: RadarLaneMode = "side";

  if (brush !== null) {
    x0 = brush.x0;
    x1 = brush.x1;
    c0 = brush.c0;
    c1 = brush.c1;
    lane = brush.lane;
  } else if (zoom === "hi") {
    x0 = ACCUMULATION_SURGE_THRESHOLD;
    c0 = 2.5;
  } else if (zoom === "dense") {
    x1 = ACCUMULATION_SURGE_THRESHOLD;
    c1 = 2.5;
    lane = "none";
  } else if (zoom === "surge") {
    x0 = ACCUMULATION_SURGE_THRESHOLD;
    lane = "none";
  } else if (zoom === "new") {
    lane = "only";
  }

  x1 = Math.min(x1, maxM);
  c1 = Math.min(c1, maxC + 0.5);
  if (x1 <= x0) x1 = x0 + 0.01;
  if (c1 <= c0) c1 = c0 + 1;

  return { x0, x1, c0, c1, lane, maxM, clip };
}

export function isRowInDomain(
  row: EtfAccumulationRow,
  direction: EtfAccumulationDirection,
  domain: RadarDomain,
): boolean {
  const c = rowEtfCount(row, direction);
  if (c <= domain.c0 || c >= domain.c1) return false;
  const m = rowMagnitude(row, direction);
  if (m === null) return domain.lane !== "none";
  if (domain.lane === "only") return false;
  return m >= domain.x0 - EPS && (m < domain.x1 || domain.x1 >= domain.maxM - EPS);
}

export function formatRadarTick(tick: number, direction: EtfAccumulationDirection): string {
  const pct = tick * 100;
  const formatted = pct < 10 && Math.abs(pct - Math.round(pct)) > 1e-6 ? pct.toFixed(1) : String(Math.round(pct));
  if (direction === "sell") return pct === 0 ? "0%" : `-${formatted}%`;
  return `+${formatted}%`;
}

function buildXTicks(domain: RadarDomain, xFor: (mag: number) => number, minGap: number): number[] {
  if (domain.lane === "only") return [];
  const candidates = [...CANDIDATE_X_TICKS, domain.x0, domain.x1]
    .filter((tick) => tick >= domain.x0 - EPS && tick <= domain.x1 + EPS)
    .sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const tick of candidates) {
    if (deduped.length === 0 || Math.abs(tick - deduped[deduped.length - 1]!) > 1e-6) {
      deduped.push(tick);
    }
  }
  const out: number[] = [];
  for (const tick of deduped) {
    if (out.length === 0 || xFor(tick) - xFor(out[out.length - 1]!) >= minGap) {
      out.push(tick);
    } else if (Math.abs(tick - domain.x1) <= 1e-6) {
      out[out.length - 1] = tick;
    }
  }
  return out;
}

function buildYTicks(domain: RadarDomain, yFor: (count: number) => number): number[] {
  const ticks: number[] = [];
  for (let cv = Math.ceil(domain.c0); cv < domain.c1; cv += 1) {
    if (ticks.length === 0 || yFor(ticks[ticks.length - 1]!) - yFor(cv) >= 18) {
      ticks.push(cv);
    }
  }
  return ticks;
}

export function computeRadarLayout(rows: readonly EtfAccumulationRow[], options: RadarLayoutOptions): RadarLayout {
  const { direction, limit, scale, zoom, brush } = options;
  const width = Math.max(300, Math.round(options.width));
  const narrow = width < 500;
  const fullDomain = computeRadarDomain(rows, direction, zoom, brush);
  const inViewRows = rows.filter((row) => isRowInDomain(row, direction, fullDomain));
  const bubbleCap = limit === "50" ? 50 : 20;
  const shownRows = limit === "all" ? inViewRows : inViewRows.slice(0, bubbleCap);

  let viewC0 = fullDomain.c0;
  let viewLane = fullDomain.lane;
  if (limit !== "all" && shownRows.length > 0) {
    let minCount = Infinity;
    let hasNull = false;
    for (const row of shownRows) {
      const c = rowEtfCount(row, direction);
      if (c < minCount) minCount = c;
      if (rowMagnitude(row, direction) === null) hasNull = true;
    }
    viewC0 = Math.max(fullDomain.c0, minCount - 0.5);
    if (viewLane === "side" && !hasNull) viewLane = "none";
  }
  const viewDomain: RadarDomain = {
    ...fullDomain,
    c0: viewC0,
    c1: Math.max(viewC0 + 1, fullDomain.c1),
    lane: viewLane,
  };

  const height = narrow ? 280 : 296;
  const left = narrow ? 34 : 42;
  const right = width - 12;
  const top = 34;
  const bottom = height - 38;
  const plotW = Math.max(120, right - left);
  const plotH = bottom - top;
  const divX = viewDomain.lane === "only" ? left : viewDomain.lane === "none" ? right : left + plotW * (narrow ? 0.8 : 0.86);
  const pad = 10;
  const numSpan = Math.max(60, divX - left - pad * 2);

  const fx = scale === "log" ? (m: number) => Math.log1p(m * LOG_GAIN) : (m: number) => m;
  const ifx = scale === "log" ? (v: number) => Math.expm1(v) / LOG_GAIN : (v: number) => v;
  const fy = scale === "log" ? (v: number) => Math.log(v) : (v: number) => v;
  const ify = scale === "log" ? (v: number) => Math.exp(v) : (v: number) => v;

  const fx0 = fx(viewDomain.x0);
  const fx1 = fx(viewDomain.x1);
  const fxSpan = Math.max(EPS, fx1 - fx0);
  const fy0 = fy(viewDomain.c0);
  const fy1 = fy(viewDomain.c1);
  const fySpan = Math.max(EPS, fy1 - fy0);

  const xFor = (mag: number): number => {
    const clamped = Math.min(viewDomain.x1, Math.max(viewDomain.x0, mag));
    return left + pad + ((fx(clamped) - fx0) / fxSpan) * numSpan;
  };
  const yFor = (count: number): number => bottom - ((fy(count) - fy0) / fySpan) * plotH;
  const invX = (px: number): number => {
    const ratio = Math.min(1, Math.max(0, (px - left - pad) / numSpan));
    return ifx(fx0 + ratio * fxSpan);
  };
  const invY = (py: number): number => {
    const ratio = Math.min(1, Math.max(0, (bottom - py) / plotH));
    return ify(fy0 + ratio * fySpan);
  };
  const laneX = (code: string): number => divX + 12 + hashCodeUnit(code) * Math.max(1, right - divX - 24);

  const baseK = (limit === "20" ? 1 : limit === "50" ? 0.72 : 0.8) * (narrow ? 0.85 : 1);
  const dotR = narrow ? 2.6 : 3.2;

  const rawBubbleRadii = shownRows.slice(0, bubbleCap).map((row) => (5.5 + 3.1 * Math.sqrt(rowEtfCount(row, direction))) * baseK);
  const bubbleAreaSum = rawBubbleRadii.reduce((acc, r) => acc + Math.PI * (r + 1.5) * (r + 1.5), 0);
  const areaBudgetRatio = shownRows.length > 20 && limit === "50" ? 0.22 : 0.36;
  const maxAreaBudget = plotW * plotH * areaBudgetRatio;
  const radiusScale = bubbleAreaSum > maxAreaBudget ? Math.max(0.45, Math.sqrt(maxAreaBudget / bubbleAreaSum)) : 1;

  const items: MutableRadarItem[] = shownRows.map((row, index) => {
    const count = rowEtfCount(row, direction);
    const mag = rowMagnitude(row, direction);
    const bubble = index < bubbleCap;
    const r = bubble ? (5.5 + 3.1 * Math.sqrt(count)) * baseK * radiusScale : dotR;
    const tx = mag === null ? laneX(row.code) : xFor(mag);
    const ty = yFor(count);
    const bandTop = Math.max(top, yFor(count + 0.5));
    const bandBot = Math.min(bottom, yFor(count - 0.5));
    return {
      row,
      count,
      mag,
      rank: index,
      bubble,
      r,
      tx,
      ty,
      cx: tx,
      cy: ty,
      top: bandTop,
      bot: bandBot,
      isNull: mag === null,
      clipped: mag !== null && viewDomain.clip && mag > viewDomain.maxM + EPS,
      tone: rowRadarTone(row, direction),
    };
  });

  const bubbles = items.filter((item) => item.bubble);
  const dots = items.filter((item) => !item.bubble);

  const clampX = (item: MutableRadarItem) => {
    const lo = item.isNull ? divX + item.r + 2 : left + item.r + 2;
    const hi = item.isNull ? right - item.r - 2 : divX - item.r - 2;
    item.cx = hi < lo ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, item.cx));
  };

  for (let iter = 0; iter < 40; iter += 1) {
    for (let a = 0; a < bubbles.length; a += 1) {
      for (let b = a + 1; b < bubbles.length; b += 1) {
        const p = bubbles[a]!;
        const q = bubbles[b]!;
        let dx = q.cx - p.cx;
        const dy = q.cy - p.cy;
        if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) {
          dx = a % 2 === 0 ? 0.5 : -0.5;
        }
        const dist = Math.hypot(dx, dy) || 0.1;
        const minDist = p.r + q.r + 3;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.5;
          const ux = dx / dist;
          const uy = dy / dist;
          p.cx -= ux * push;
          p.cy -= uy * push * 0.8;
          q.cx += ux * push;
          q.cy += uy * push * 0.8;
        }
      }
    }
    const pull = 0.12 * (1 - iter / 44);
    for (const item of bubbles) {
      item.cx += (item.tx - item.cx) * pull;
      item.cy += (item.ty - item.cy) * (pull * 0.85);
      clampX(item);
      const lo = Math.max(top + item.r + 1, item.top - item.r * 0.6);
      const hi = Math.min(bottom - item.r - 1, item.bot + item.r * 0.6);
      item.cy = hi < lo ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, item.cy));
    }
  }

  for (let polish = 0; polish < 120; polish += 1) {
    let anyOverlap = false;
    for (let a = 0; a < bubbles.length; a += 1) {
      for (let b = a + 1; b < bubbles.length; b += 1) {
        const p = bubbles[a]!;
        const q = bubbles[b]!;
        let dx = q.cx - p.cx;
        let dy = q.cy - p.cy;
        let dist = Math.hypot(dx, dy);
        if (dist < 1e-4) {
          const angle = (((a * 7 + b * 13) % 12) * Math.PI) / 6;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }
        const minDist = p.r + q.r + 1.5;
        if (dist < minDist) {
          anyOverlap = true;
          const push = (minDist - dist) * 0.5;
          const ux = dx / dist;
          const uy = dy / dist;
          p.cx -= ux * push;
          p.cy -= uy * push;
          q.cx += ux * push;
          q.cy += uy * push;
        }
      }
    }
    if (!anyOverlap) break;
    const bandSlack = polish < 12 ? 1.0 : polish < 28 ? 2.5 : 99;
    for (const item of bubbles) {
      clampX(item);
      const lo = Math.max(top + item.r + 1, item.top - item.r * bandSlack);
      const hi = Math.min(bottom - item.r - 1, item.bot + item.r * bandSlack);
      item.cy = hi < lo ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, item.cy));
    }
  }

  const isFreeOfPrior = (item: MutableRadarItem, priorCount: number, x: number, y: number): boolean => {
    const loX = item.isNull ? divX + item.r + 2 : left + item.r + 2;
    const hiX = item.isNull ? right - item.r - 2 : divX - item.r - 2;
    const loY = top + item.r + 1;
    const hiY = bottom - item.r - 1;
    if (x < loX || x > hiX || y < loY || y > hiY) return false;
    for (let i = 0; i < priorCount; i += 1) {
      const other = bubbles[i]!;
      if (Math.hypot(other.cx - x, other.cy - y) < other.r + item.r + 1) return false;
    }
    return true;
  };

  for (let i = 1; i < bubbles.length; i += 1) {
    const item = bubbles[i]!;
    if (isFreeOfPrior(item, i, item.cx, item.cy)) continue;
    let placed = false;
    for (let ring = 1; ring <= 48 && !placed; ring += 1) {
      const radius = ring * 4;
      const steps = 16;
      for (let step = 0; step < steps; step += 1) {
        const angle = (step * 2 * Math.PI) / steps;
        const candX = item.cx + Math.cos(angle) * radius;
        const candY = item.cy + Math.sin(angle) * radius;
        if (isFreeOfPrior(item, i, candX, candY)) {
          item.cx = candX;
          item.cy = candY;
          placed = true;
          break;
        }
      }
    }
  }

  const byBand = new Map<number, MutableRadarItem[]>();
  for (const item of dots) {
    const existing = byBand.get(item.count);
    if (existing !== undefined) existing.push(item);
    else byBand.set(item.count, [item]);
  }
  const dotStep = dotR * 2 + 1.2;
  const maxBubbleR = bubbles.reduce((max, bubble) => Math.max(max, bubble.r), 0);
  const bubbleCell = Math.max(1, maxBubbleR + dotR + 1);
  const bubbleGrid = new Map<number, MutableRadarItem[]>();
  for (const bubble of bubbles) {
    const key = Math.floor(bubble.cx / bubbleCell);
    const bucket = bubbleGrid.get(key);
    if (bucket !== undefined) bucket.push(bubble);
    else bubbleGrid.set(key, [bubble]);
  }
  const hitsBubbleAt = (x: number, y: number): boolean => {
    const key = Math.floor(x / bubbleCell);
    for (let k = key - 1; k <= key + 1; k += 1) {
      const bucket = bubbleGrid.get(k);
      if (bucket === undefined) continue;
      for (const other of bucket) {
        if (Math.hypot(other.cx - x, other.cy - y) < other.r + dotR + 1) return true;
      }
    }
    return false;
  };
  for (const band of byBand.values()) {
    band.sort((a, b) => a.tx - b.tx);
    const placedGrid = new Map<number, MutableRadarItem[]>();
    const hitsDotAt = (x: number, y: number): boolean => {
      const key = Math.floor(x / dotStep);
      for (let k = key - 1; k <= key + 1; k += 1) {
        const bucket = placedGrid.get(k);
        if (bucket === undefined) continue;
        for (const other of bucket) {
          if (Math.abs(other.cx - x) < dotStep && Math.hypot(other.cx - x, other.cy - y) < dotStep) return true;
        }
      }
      return false;
    };
    for (const item of band) {
      clampX(item);
      const half = Math.max(0, (item.bot - item.top) / 2 - dotR - 1);
      const mid = (item.top + item.bot) / 2;
      let bestY = mid;
      let ok = false;
      for (let j = 0; j * dotStep <= half + 0.01 && !ok; j += 1) {
        for (const sign of j === 0 ? [1] : [1, -1]) {
          const y = mid + sign * j * dotStep;
          if (!hitsDotAt(item.cx, y) && !hitsBubbleAt(item.cx, y)) {
            bestY = y;
            ok = true;
            break;
          }
        }
      }
      if (!ok) {
        const minDotX = item.isNull ? divX + dotR + 1 : left + dotR + 1;
        const maxDotX = item.isNull ? right - dotR - 1 : divX - dotR - 1;
        for (const shiftX of [dotStep, -dotStep, 2 * dotStep, -2 * dotStep]) {
          const x = item.cx + shiftX;
          if (x <= minDotX || x >= maxDotX) continue;
          for (let j = 0; j * dotStep <= half + 0.01 && !ok; j += 1) {
            for (const sign of j === 0 ? [1] : [1, -1]) {
              const y = mid + sign * j * dotStep;
              if (!hitsDotAt(x, y) && !hitsBubbleAt(x, y)) {
                bestY = y;
                item.cx = x;
                ok = true;
                break;
              }
            }
          }
          if (ok) break;
        }
      }
      if (!ok) {
        bestY = mid + (hashCodeUnit(item.row.code) * 2 - 1) * half;
      }
      item.cy = bestY;
      const cellKey = Math.floor(item.cx / dotStep);
      const cell = placedGrid.get(cellKey);
      if (cell !== undefined) cell.push(item);
      else placedGrid.set(cellKey, [item]);
    }
  }

  const showZone = viewDomain.lane !== "only" && viewDomain.c1 > 2.5 && viewDomain.x1 > ACCUMULATION_SURGE_THRESHOLD;
  const zoneX = xFor(Math.max(ACCUMULATION_SURGE_THRESHOLD, viewDomain.x0));
  const zoneY2 = Math.min(bottom, yFor(Math.max(2.5, viewDomain.c0)));
  const zoneHeight = Math.max(0, zoneY2 - top);
  const zoneWidth = Math.max(0, right - zoneX);
  const showZoneLabel = showZone && zoneHeight > 24 && zoneWidth > 220;

  const xTicks = buildXTicks(viewDomain, xFor, narrow ? 40 : 48);
  const yTicks = buildYTicks(viewDomain, yFor);
  const byCode = new Map<string, RadarItem>(items.map((item) => [item.row.code, item]));

  const isInViewDomain = (row: EtfAccumulationRow): boolean =>
    isRowInDomain(row, direction, fullDomain) &&
    rowEtfCount(row, direction) > viewDomain.c0 &&
    (rowMagnitude(row, direction) !== null || viewDomain.lane !== "none");

  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    plotW,
    plotH,
    divX,
    narrow,
    fullDomain,
    viewDomain,
    inViewRows,
    items,
    bubbles,
    dots,
    byCode,
    xTicks,
    yTicks,
    zone: {
      show: showZone,
      x: zoneX,
      y: top,
      width: zoneWidth,
      height: zoneHeight,
      showLabel: showZoneLabel,
    },
    xFor,
    yFor,
    invX,
    invY,
    laneX,
    isInViewDomain,
  };
}

export function placeRadarLabels(layout: RadarLayout, selectedCode: string | null): readonly RadarLabel[] {
  const maxLabels = layout.narrow ? 6 : 8;
  const bubbleBoxes = layout.bubbles.map((item) => ({
    code: item.row.code,
    x1: item.cx - item.r - 1,
    x2: item.cx + item.r + 1,
    y1: item.cy - item.r - 1,
    y2: item.cy + item.r + 1,
  }));
  const placedBoxes: RadarRect[] = [{ x1: 0, x2: 140, y1: 0, y2: 24 }];
  if (layout.zone.showLabel) {
    placedBoxes.push({ x1: layout.right - 204, x2: layout.right, y1: layout.top, y2: layout.top + 22 });
  }

  const selItem = selectedCode !== null ? layout.byCode.get(selectedCode) ?? null : null;
  const want: RadarItem[] = [];
  if (selItem !== null) {
    want.push(selItem);
    for (const item of layout.bubbles) {
      if (want.length >= maxLabels) break;
      if (item.row.code !== selItem.row.code) want.push(item);
    }
  } else {
    for (const item of layout.bubbles.slice(0, maxLabels)) {
      want.push(item);
    }
  }

  const labels: RadarLabel[] = [];
  for (const item of want) {
    const w = estimateLabelWidth(item.row.name);
    const h = 15;
    const g = item.r + 5;
    const dg = item.r * 0.72 + 4;
    const forced = item.row.code === selectedCode;
    const baseCandidates: readonly [number, number, "start" | "middle" | "end", boolean][] = [
      [0, -g, "middle", false],
      [g, 4, "start", false],
      [-g, 4, "end", false],
      [0, g + 11, "middle", false],
      [dg, -dg, "start", false],
      [-dg, -dg, "end", false],
      [dg, dg + 9, "start", false],
      [-dg, dg + 9, "end", false],
      [0, -g - 16, "middle", true],
      [g + 14, -12, "start", true],
    ];
    const extraSelectedCandidates: readonly [number, number, "start" | "middle" | "end", boolean][] = forced
      ? [
          [-g - 14, -12, "end", true],
          [0, g + 26, "middle", true],
          [0, -g - 32, "middle", true],
          [g + 26, 4, "start", true],
          [-g - 26, 4, "end", true],
          [0, g + 42, "middle", true],
        ]
      : [];
    const candidates = [...baseCandidates, ...extraSelectedCandidates];

    let placed: RadarLabel | null = null;
    for (const [dx, dy, anchor, far] of candidates) {
      const x = item.cx + dx;
      const y = item.cy + dy;
      const x1 = anchor === "middle" ? x - w / 2 : anchor === "start" ? x : x - w;
      const box: RadarRect = { x1, x2: x1 + w, y1: y - h + 3, y2: y + 4 };
      const inside = box.x1 >= layout.left + 2 && box.x2 <= layout.width - 2 && box.y1 >= 2 && box.y2 <= layout.bottom - 1;
      if (!inside) continue;
      const hitsBubble = bubbleBoxes.some((bb) => bb.code !== item.row.code && rectsOverlap(box, bb));
      const hitsLabel = placedBoxes.some((pb) => rectsOverlap(box, pb));
      if (!hitsBubble && !hitsLabel) {
        placedBoxes.push(box);
        placed = {
          code: item.row.code,
          name: item.row.name,
          x,
          y,
          anchor,
          far,
          cx: item.cx,
          cy: item.cy,
          r: item.r,
          box,
        };
        break;
      }
    }

    if (placed === null && forced) {
      const clampedX = Math.min(layout.width - 2 - w / 2, Math.max(layout.left + 2 + w / 2, item.cx));
      const clampedY = Math.min(layout.bottom - 5, Math.max(h + 2, item.cy - g));
      const box: RadarRect = { x1: clampedX - w / 2, x2: clampedX + w / 2, y1: clampedY - h + 3, y2: clampedY + 4 };
      placedBoxes.push(box);
      placed = {
        code: item.row.code,
        name: item.row.name,
        x: clampedX,
        y: clampedY,
        anchor: "middle",
        far: true,
        cx: item.cx,
        cy: item.cy,
        r: item.r,
        box,
      };
    }

    if (placed !== null) labels.push(placed);
  }
  return labels;
}

export function findNearestRadarItem(
  items: readonly RadarItem[],
  x: number,
  y: number,
  maxDistance: number,
): RadarItem | null {
  let best: RadarItem | null = null;
  let bestDist = maxDistance;
  for (const item of items) {
    const dist = Math.hypot(item.cx - x, item.cy - y) - item.r;
    if (dist < bestDist) {
      bestDist = dist;
      best = item;
    }
  }
  return best;
}
