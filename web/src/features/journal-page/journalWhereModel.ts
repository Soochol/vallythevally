import {
  clamp,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  MINUS,
  toneClass,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import type { JournalTrade } from "./journalTypes";
import { particle } from "../../lib/josa";

export type WhereTimeTab = "ribbon" | "matrix";
export type WhereStyleTab = "quad" | "strip";
export type WhereHoldTab = "mirror" | "scatter";
export type WhereTone = "up" | "dn" | "";

export const STYLE_QUAD_MIN_TRADES = 8;

export interface WhereSessionDef {
  readonly idx: number;
  readonly startMin: number;
  readonly endMin: number;
  readonly short: string;
  readonly name: string;
  readonly boundaryLabel: string;
}

export interface WhereStyleDef {
  readonly idx: 0 | 1 | 2;
  readonly name: string;
  readonly sub: string;
}

export interface WhereHoldDef {
  readonly idx: number;
  readonly name: string;
  readonly lo: number;
  readonly hi: number;
}

export const WHERE_SESSIONS: readonly WhereSessionDef[] = [
  { idx: 0, startMin: 480, endMin: 540, short: "08–09", name: "장전 NXT", boundaryLabel: "08:00" },
  { idx: 1, startMin: 540, endMin: 570, short: "09–09:30", name: "장초반", boundaryLabel: "09:00" },
  { idx: 2, startMin: 570, endMin: 600, short: "09:30–10", name: "장초반 후", boundaryLabel: "09:30" },
  { idx: 3, startMin: 600, endMin: 690, short: "10–11:30", name: "오전", boundaryLabel: "10:00" },
  { idx: 4, startMin: 690, endMin: 810, short: "11:30–13:30", name: "점심", boundaryLabel: "11:30" },
  { idx: 5, startMin: 810, endMin: 920, short: "13:30–15:20", name: "오후", boundaryLabel: "13:30" },
  { idx: 6, startMin: 920, endMin: 930, short: "15:20–30", name: "동시호가", boundaryLabel: "15:20" },
  { idx: 7, startMin: 940, endMin: 1200, short: "NXT후", name: "NXT 애프터", boundaryLabel: "15:40" },
];

export const WHERE_STYLES: readonly [WhereStyleDef, WhereStyleDef, WhereStyleDef] = [
  { idx: 0, name: "단발", sub: "한 번에 진입" },
  { idx: 1, name: "불타기", sub: "오르면 추가 매수" },
  { idx: 2, name: "물타기", sub: "내리면 추가 매수" },
];

export const WHERE_HOLDS: readonly WhereHoldDef[] = [
  { idx: 0, name: "5분 이하", lo: 1, hi: 5 },
  { idx: 1, name: "30분 이하", lo: 5, hi: 30 },
  { idx: 2, name: "2시간 이하", lo: 30, hi: 120 },
  { idx: 3, name: "당일 2시간+", lo: 120, hi: 380 },
  { idx: 4, name: "스윙 1~3일", lo: 380, hi: 1400 },
  { idx: 5, name: "스윙 4일+", lo: 1400, hi: 2400 },
];

export interface WhereAgg {
  readonly n: number;
  readonly w: number;
  readonly l: number;
  readonly wr: number | null;
  readonly gw: number;
  readonly gl: number;
  readonly net: number;
  readonly aw: number | null;
  readonly al: number | null;
  readonly pf: number | null;
  readonly awr: number | null;
  readonly alr: number | null;
}

export interface WhereConclusionSegment {
  readonly text: string;
  readonly emphasis?: "strong" | "up" | "dn";
}

export interface WhereTooltipRow {
  readonly label: string;
  readonly value: string;
  readonly tone?: WhereTone;
}

export interface WhereTooltipContent {
  readonly title: string;
  readonly rows: readonly WhereTooltipRow[];
  readonly foot?: string;
}

export interface NiceAxis {
  readonly lo: number;
  readonly hi: number;
  readonly ticks: readonly number[];
}

export interface UniformSessionScale {
  readonly bands: readonly (readonly [number, number])[];
  readonly bandWidth: number;
  readonly xOfMinute: (minutes: number, slot: number) => number;
}

export interface HoldScale {
  readonly bands: readonly (readonly [number, number])[];
  readonly bandWidth: number;
  readonly xOfTrade: (trade: JournalTrade) => number;
  readonly xOfMinutes: (minutes: number, includeSwing: boolean) => number;
}

export function resolveDefaultStyleTab(tradeCount: number): WhereStyleTab {
  return tradeCount < STYLE_QUAD_MIN_TRADES ? "strip" : "quad";
}

export function formatWhereWon(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 1) return "0";
  const sign = value > 0 ? "+" : MINUS;
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}억`;
  if (abs >= 1e5) return `${sign}${Math.round(abs / 1e4).toLocaleString("ko-KR")}만`;
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(1)}만`;
  return `${sign}${Math.round(abs).toLocaleString("ko-KR")}원`;
}

export function formatWinRate(wr: number | null): string {
  return wr !== null && Number.isFinite(wr) ? `${Math.round(wr)}%` : "—";
}

export function formatProfitRatio(pf: number | null): string {
  return pf !== null && Number.isFinite(pf) ? `${pf.toFixed(2)}배` : "—";
}

export function formatHoldMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "—";
  if (minutes >= 380) return `${Math.max(1, Math.round(minutes / 390))}일`;
  const rounded = Math.max(1, Math.round(minutes));
  if (rounded >= 60) {
    const h = Math.floor(rounded / 60);
    const m = rounded % 60;
    return m > 0 ? `${h}시간 ${m}분` : `${h}시간`;
  }
  return `${rounded}분`;
}

export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function quantileOf(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = (sorted.length - 1) * clamp(q, 0, 1);
  const idx = Math.floor(pos);
  const next = Math.min(idx + 1, sorted.length - 1);
  return sorted[idx]! + (sorted[next]! - sorted[idx]!) * (pos - idx);
}

export function breakevenRatio(winRatePct: number): number | null {
  if (!Number.isFinite(winRatePct) || winRatePct <= 0) return null;
  return (100 - winRatePct) / winRatePct;
}

export function aggregateWhere(trades: readonly JournalTrade[], afterCost: boolean): WhereAgg {
  let w = 0;
  let l = 0;
  let gw = 0;
  let gl = 0;
  let winRetSum = 0;
  let lossRetSum = 0;

  for (const trade of trades) {
    const pnl = tradePnl(trade, afterCost);
    const ret = tradeRetPct(trade, afterCost);
    if (pnl > 0) {
      w += 1;
      gw += pnl;
      winRetSum += ret;
    } else if (pnl < 0) {
      l += 1;
      gl += pnl;
      lossRetSum += ret;
    }
  }

  const n = trades.length;
  const aw = w > 0 ? gw / w : null;
  const al = l > 0 ? gl / l : null;
  const pf = aw !== null && al !== null && al < 0 ? aw / Math.abs(al) : null;

  return {
    n,
    w,
    l,
    wr: n > 0 ? (w / n) * 100 : null,
    gw,
    gl,
    net: gw + gl,
    aw,
    al,
    pf,
    awr: w > 0 ? winRetSum / w : null,
    alr: l > 0 ? lossRetSum / l : null,
  };
}

export function computeNiceAxis(loInput: number, hiInput: number, targetTicks = 4): NiceAxis {
  const hiSafe = hiInput - loInput < 1e-9 ? loInput + 1 : hiInput;
  const raw = (hiSafe - loInput) / Math.max(1, targetTicks);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const frac = raw / pow;
  const mult = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  const step = mult * pow;
  const lo = Math.floor(loInput / step + 1e-9) * step;
  const hi = Math.ceil(hiSafe / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) {
    ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  }
  return { lo, hi, ticks };
}

export function buildUniformSessionScale(x0: number, x1: number): UniformSessionScale {
  const count = WHERE_SESSIONS.length;
  const bandWidth = (x1 - x0) / count;
  const bands: readonly (readonly [number, number])[] = WHERE_SESSIONS.map((_, idx) => [
    x0 + idx * bandWidth,
    x0 + (idx + 1) * bandWidth,
  ]);
  const xOfMinute = (minutes: number, slot: number): number => {
    const safeSlot = clamp(slot, 0, count - 1);
    const session = WHERE_SESSIONS[safeSlot]!;
    const t = clamp((minutes - session.startMin) / Math.max(1, session.endMin - session.startMin), 0, 1);
    const [start, end] = bands[safeSlot]!;
    return start + t * (end - start);
  };
  return { bands, bandWidth, xOfMinute };
}

export function buildHoldScale(x0: number, x1: number): HoldScale {
  const count = WHERE_HOLDS.length;
  const bandWidth = (x1 - x0) / count;
  const bands: readonly (readonly [number, number])[] = WHERE_HOLDS.map((_, idx) => [
    x0 + idx * bandWidth,
    x0 + (idx + 1) * bandWidth,
  ]);

  const mapInBucket = (minutes: number, bucket: number): number => {
    const safeBucket = clamp(bucket, 0, count - 1);
    const def = WHERE_HOLDS[safeBucket]!;
    const safeMin = Math.max(def.lo, minutes);
    const t = clamp(Math.log(safeMin / def.lo) / Math.log(def.hi / def.lo), 0, 1);
    const [start] = bands[safeBucket]!;
    return start + t * bandWidth;
  };

  const xOfTrade = (trade: JournalTrade): number => mapInBucket(trade.holdMin, trade.holdBucket);

  const xOfMinutes = (minutes: number, includeSwing: boolean): number => {
    const maxBucket = includeSwing ? count - 1 : 3;
    let bucket = maxBucket;
    for (let i = 0; i <= maxBucket; i += 1) {
      if (minutes <= WHERE_HOLDS[i]!.hi) {
        bucket = i;
        break;
      }
    }
    return mapInBucket(minutes, bucket);
  };

  return { bands, bandWidth, xOfTrade, xOfMinutes };
}

export interface BeeswarmPoint<T> {
  readonly x: number;
  readonly dy: number;
  readonly item: T;
}

export function layoutBeeswarm<T>(
  items: readonly { readonly x: number; readonly item: T }[],
  radius: number,
): readonly BeeswarmPoint<T>[] {
  const diameter = radius * 2 + 1.5;
  const minDistSq = diameter * diameter;
  const sorted = items.slice().sort((a, b) => a.x - b.x);
  const placed: BeeswarmPoint<T>[] = [];
  for (const entry of sorted) {
    let chosenDy = 0;
    for (let k = 0; k < 11; k += 1) {
      const dy = (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * diameter;
      const fits = placed.every((prev) => (prev.x - entry.x) ** 2 + (prev.dy - dy) ** 2 >= minDistSq);
      if (fits) {
        chosenDy = dy;
        break;
      }
    }
    placed.push({ x: entry.x, dy: chosenDy, item: entry.item });
  }
  return placed;
}

export function roundedVerticalBarPath(x: number, y0: number, y1: number, width: number, radius = 4): string {
  const dir = Math.sign(y1 - y0) || -1;
  const r = Math.min(radius, Math.abs(y1 - y0), width / 2);
  return `M${x.toFixed(1)},${y0.toFixed(1)}V${(y1 - dir * r).toFixed(1)}Q${x.toFixed(1)},${y1.toFixed(1)} ${(x + r).toFixed(1)},${y1.toFixed(1)}H${(x + width - r).toFixed(1)}Q${(x + width).toFixed(1)},${y1.toFixed(1)} ${(x + width).toFixed(1)},${(y1 - dir * r).toFixed(1)}V${y0.toFixed(1)}Z`;
}

export function buildAggTooltipRows(agg: WhereAgg): readonly WhereTooltipRow[] {
  return [
    { label: "거래", value: `${agg.n}건 (${agg.w}승 ${agg.l}패)` },
    { label: "승률", value: formatWinRate(agg.wr) },
    { label: "평균 수익", value: formatWhereWon(agg.aw), tone: agg.aw !== null ? "up" : "" },
    { label: "평균 손실", value: formatWhereWon(agg.al), tone: agg.al !== null ? "dn" : "" },
    { label: "손익비", value: formatProfitRatio(agg.pf) },
    { label: "순손익", value: formatWhereWon(agg.net), tone: toneClass(agg.net) },
  ];
}

export function buildTradeTooltip(trade: JournalTrade, afterCost: boolean): WhereTooltipContent {
  const pnl = tradePnl(trade, afterCost);
  const ret = tradeRetPct(trade, afterCost);
  const styleDef = WHERE_STYLES[trade.styleIdx];
  const exitPrefix = trade.swing ? `+${trade.holdDays}일 ` : "";
  return {
    title: trade.name,
    rows: [
      { label: "진입 → 청산", value: `${formatMinutes(trade.entryMin)} → ${exitPrefix}${formatMinutes(trade.exitMin)}` },
      { label: "진입 방식", value: `${styleDef.name} · 매수 ${trade.buys.length}회` },
      { label: "보유", value: formatHoldDuration(trade) },
      { label: "수익률", value: formatPct(ret, 2), tone: toneClass(ret) },
      { label: "손익", value: formatWhereWon(pnl), tone: toneClass(pnl) },
    ],
  };
}

export function buildTimeConclusion(
  trades: readonly JournalTrade[],
  afterCost: boolean,
): readonly WhereConclusionSegment[] {
  if (trades.length === 0) return [{ text: "이 기간에 청산된 거래가 없습니다." }];
  const bySlot = WHERE_SESSIONS.map((session) => ({
    session,
    agg: aggregateWhere(
      trades.filter((t) => t.entrySlot === session.idx),
      afterCost,
    ),
  })).filter((item) => item.agg.n > 0);
  if (bySlot.length === 0) return [{ text: "이 기간에 청산된 거래가 없습니다." }];

  const best = bySlot.reduce((acc, cur) => (cur.agg.net > acc.agg.net ? cur : acc));
  const worst = bySlot.reduce((acc, cur) => (cur.agg.net < acc.agg.net ? cur : acc));
  const labelOf = (item: (typeof bySlot)[number]) => `${item.session.name}(${item.session.short})`;

  if (best.agg.net > 0 && worst.agg.net < 0 && best.session.idx !== worst.session.idx) {
    return [
      { text: labelOf(best), emphasis: "strong" },
      { text: " 진입에서 " },
      { text: formatWhereWon(best.agg.net), emphasis: "up" },
      { text: "으로 가장 많이 벌고, " },
      { text: labelOf(worst), emphasis: "strong" },
      { text: " 진입에서 " },
      { text: formatWhereWon(worst.agg.net), emphasis: "dn" },
      { text: "으로 가장 많이 잃었습니다." },
    ];
  }
  if (best.agg.net > 0) {
    return [
      { text: labelOf(best), emphasis: "strong" },
      { text: " 진입에서 " },
      { text: formatWhereWon(best.agg.net), emphasis: "up" },
      { text: "으로 가장 많이 벌었고, 잃은 시간대는 없습니다." },
    ];
  }
  if (worst.agg.net < 0) {
    return [
      { text: labelOf(worst), emphasis: "strong" },
      { text: " 진입에서 " },
      { text: formatWhereWon(worst.agg.net), emphasis: "dn" },
      { text: "을 잃었습니다." },
    ];
  }
  return [{ text: "모든 진입 시간대에서 손익이 0원입니다." }];
}

export function buildStyleConclusion(
  trades: readonly JournalTrade[],
  afterCost: boolean,
): readonly WhereConclusionSegment[] {
  if (trades.length === 0) return [{ text: "이 기간에 청산된 거래가 없습니다." }];
  const byStyle = WHERE_STYLES.map((style) => ({
    style,
    agg: aggregateWhere(
      trades.filter((t) => t.styleIdx === style.idx),
      afterCost,
    ),
  })).filter((item) => item.agg.n > 0);
  if (byStyle.length === 0) return [{ text: "이 기간에 청산된 거래가 없습니다." }];

  const best = byStyle.reduce((acc, cur) => (cur.agg.net > acc.agg.net ? cur : acc));
  const worst = byStyle.reduce((acc, cur) => (cur.agg.net < acc.agg.net ? cur : acc));
  const trap = byStyle.find((item) => item.agg.wr !== null && item.agg.wr >= 60 && item.agg.net < 0 && item.agg.n >= 3);

  if (trap !== undefined) {
    const out: WhereConclusionSegment[] = [
      { text: trap.style.name, emphasis: "strong" },
      { text: `${particle(trap.style.name, "은", "는")} 승률이 ` },
      { text: formatWinRate(trap.agg.wr), emphasis: "strong" },
      { text: "인데 총손익은 " },
      { text: formatWhereWon(trap.agg.net), emphasis: "dn" },
      { text: `입니다. 이길 때는 평균 ${formatWhereWon(trap.agg.aw)}, 질 때는 평균 ${formatWhereWon(trap.agg.al)}.` },
    ];
    if (best.agg.net > 0 && best.style.idx !== trap.style.idx) {
      out.push(
        { text: " 가장 많이 번 방식은 " },
        { text: best.style.name, emphasis: "strong" },
        { text: "(" },
        { text: formatWhereWon(best.agg.net), emphasis: "up" },
        { text: ")입니다." },
      );
    }
    return out;
  }

  if (best.agg.net > 0 && worst.agg.net < 0 && best.style.idx !== worst.style.idx) {
    return [
      { text: best.style.name, emphasis: "strong" },
      { text: "에서 " },
      { text: formatWhereWon(best.agg.net), emphasis: "up" },
      { text: "을 벌고, " },
      { text: worst.style.name, emphasis: "strong" },
      { text: "에서 " },
      { text: formatWhereWon(worst.agg.net), emphasis: "dn" },
      { text: "을 잃었습니다." },
    ];
  }
  if (best.agg.net > 0) {
    return [
      { text: best.style.name, emphasis: "strong" },
      { text: "에서 " },
      { text: formatWhereWon(best.agg.net), emphasis: "up" },
      { text: "을 벌었고, 잃은 방식은 없습니다." },
    ];
  }
  if (worst.agg.net < 0) {
    return [
      { text: worst.style.name, emphasis: "strong" },
      { text: "에서 " },
      { text: formatWhereWon(worst.agg.net), emphasis: "dn" },
      { text: "을 잃었습니다." },
    ];
  }
  return [{ text: "진입 방식별 실현손익이 0원입니다." }];
}

export function buildHoldConclusion(
  trades: readonly JournalTrade[],
  afterCost: boolean,
): readonly WhereConclusionSegment[] {
  if (trades.length === 0) return [{ text: "이 기간에 청산된 거래가 없습니다." }];
  const winHoldMins = trades.filter((t) => tradePnl(t, afterCost) > 0).map((t) => t.holdMin);
  const lossHoldMins = trades.filter((t) => tradePnl(t, afterCost) < 0).map((t) => t.holdMin);
  const mw = medianOf(winHoldMins);
  const ml = medianOf(lossHoldMins);
  const prefix = trades.length < STYLE_QUAD_MIN_TRADES ? "" : "중앙값 기준 ";

  const out: WhereConclusionSegment[] = [];
  if (mw !== null && ml !== null) {
    const ratio = ml / Math.max(1, mw);
    out.push(
      { text: `${prefix}수익 거래는 ` },
      { text: formatHoldMinutes(mw), emphasis: "strong" },
      { text: ", 손실 거래는 " },
      { text: formatHoldMinutes(ml), emphasis: "strong" },
      { text: " 들고 있었습니다." },
    );
    if (ratio >= 1.3) {
      out.push(
        { text: " 손실을 " },
        { text: `${ratio.toFixed(1)}배`, emphasis: "strong" },
        { text: " 오래 보유합니다." },
      );
    } else if (ratio <= 0.77) {
      out.push(
        { text: " 수익을 " },
        { text: `${(1 / ratio).toFixed(1)}배`, emphasis: "strong" },
        { text: " 오래 보유합니다." },
      );
    } else {
      out.push({ text: " 큰 차이는 없습니다." });
    }
  } else if (mw !== null) {
    out.push({ text: "수익 거래만 있어 손실 보유시간과 비교할 수 없습니다." });
  } else if (ml !== null) {
    out.push({ text: "손실 거래만 있어 수익 보유시간과 비교할 수 없습니다." });
  } else {
    out.push({ text: "손익이 0원인 거래만 있어 보유시간 차이를 비교할 수 없습니다." });
  }

  const byBucket = WHERE_HOLDS.map((hold) => ({
    hold,
    agg: aggregateWhere(
      trades.filter((t) => t.holdBucket === hold.idx),
      afterCost,
    ),
  })).filter((item) => item.agg.n > 0);
  if (byBucket.length > 0) {
    const worst = byBucket.reduce((acc, cur) => (cur.agg.net < acc.agg.net ? cur : acc));
    if (worst.agg.net < 0) {
      out.push(
        { text: " 가장 많이 잃은 구간은 " },
        { text: worst.hold.name, emphasis: "strong" },
        { text: "(" },
        { text: formatWhereWon(worst.agg.net), emphasis: "dn" },
        { text: ")입니다." },
      );
    }
  }
  return out;
}
