import type { BacktestExitReason } from "../../../api/generated/BacktestExitReason";
import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";
import { REASON_LABEL } from "../trades";
import { toward } from "../../../lib/josa";

export type Grouping = "reason" | "date" | "hold";

export const GROUPINGS: ReadonlyArray<{ value: Grouping; label: string }> = [
  { value: "reason", label: "판 이유" },
  { value: "date", label: "산 때" },
  { value: "hold", label: "보유 기간" },
];

export const WALL_CAP = 600;

export interface Candle {
  index: number;
  ret: number;
  mfe: number;
  mae: number;
  bars: number;
  day: number;
}

export interface CandleGroup {
  key: string;
  label: string;
  phrase: string;
  candles: Candle[];
  count: number;
  profit: number;
  wins: number;
  losses: number;
}

export interface Wall {
  groups: CandleGroup[];
  shown: number;
  total: number;
}

const REASON_PHRASE: Record<BacktestExitReason, string> = {
  signal: "매도 신호로 판",
  stop_loss: "손절로 판",
  take_profit: "익절로 판",
  trailing_stop: "트레일링으로 판",
  time_stop: "보유 기간이 차서 판",
  rebalance: "리밸런싱으로 판",
};

const REASON_ORDER = Object.keys(REASON_PHRASE) as BacktestExitReason[];

const HOLD_EDGES = [3, 7, 15, 30, Number.POSITIVE_INFINITY] as const;

function holdLabel(bucket: number, unit: string): string {
  const from = bucket === 0 ? null : HOLD_EDGES[bucket - 1]! + 1;
  const to = HOLD_EDGES[bucket]!;
  if (from === null) return `${to}${unit}까지`;
  return Number.isFinite(to) ? `${from}~${to}${unit}` : `${from}${unit} 넘게`;
}

interface Placement {
  order: number;
  key: string;
  label: string;
  phrase: string;
}

function placementOf(columns: BacktestTradeColumns, index: number, grouping: Grouping, unit: string, labelOf: LabelOf): Placement {
  if (grouping === "reason") {
    const reason = columns.reasons[columns.reason[index]!] ?? "signal";
    const label = reason === "signal" ? labelOf(index) : null;
    if (label !== null) return { order: REASON_ORDER.indexOf(reason), key: `${reason}:${label}`, label, phrase: `${toward(label)} 판` };
    return { order: REASON_ORDER.indexOf(reason), key: reason, label: REASON_LABEL[reason], phrase: REASON_PHRASE[reason] };
  }
  if (grouping === "hold") {
    const bucket = HOLD_EDGES.findIndex((edge) => columns.barsHeld[index]! <= edge);
    const label = holdLabel(bucket, unit);
    return { order: bucket, key: `hold-${bucket}`, label, phrase: `${label} 들고 있던` };
  }
  const day = columns.entryDay[index]!;
  const year = Math.floor(day / 10_000);
  const half = Math.floor(day / 100) % 100 <= 6 ? 0 : 1;
  const label = `${year}년 ${half === 0 ? "상" : "하"}반기`;
  return { order: year * 2 + half, key: `date-${year}-${half}`, label, phrase: `${label}에 산` };
}

export type LabelOf = (index: number) => string | null;

const NO_LABEL: LabelOf = () => null;

export function wallOf(columns: BacktestTradeColumns, grouping: Grouping, unit: string, month: string | null = null, labelOf: LabelOf = NO_LABEL): Wall {
  const all = columns.returnPct.map((_, index) => index).filter((index) => month === null || dayText(columns.entryDay[index]!).startsWith(month));
  const total = all.length;
  const shown = new Set(total > WALL_CAP ? [...all].sort((a, b) => columns.entryDay[b]! - columns.entryDay[a]! || b - a).slice(0, WALL_CAP) : all);
  const groups = new Map<string, CandleGroup & { order: number }>();
  for (const index of all) {
    const { order, key, label, phrase } = placementOf(columns, index, grouping, unit, labelOf);
    let group = groups.get(key);
    if (!group) {
      group = { order, key, label, phrase, candles: [], count: 0, profit: 0, wins: 0, losses: 0 };
      groups.set(key, group);
    }
    const profit = columns.profit[index]!;
    group.count += 1;
    group.profit += profit;
    if (profit > 0) group.wins += 1;
    else if (profit < 0) group.losses += 1;
    if (shown.has(index)) group.candles.push({ index, ret: columns.returnPct[index]!, mfe: columns.mfePct[index]!, mae: columns.maePct[index]!, bars: columns.barsHeld[index]!, day: columns.entryDay[index]! });
  }
  return {
    groups: [...groups.values()].sort((a, b) => a.order - b.order).map(({ order: _, ...group }) => ({ ...group, candles: group.candles.sort((a, b) => b.ret - a.ret) })),
    shown: shown.size,
    total,
  };
}

const counted = (group: CandleGroup) => `${group.phrase} ${group.count.toLocaleString("ko-KR")}건이`;

export function wallTitle(wall: Wall): string {
  if (wall.total === 0) return "아직 판 거래가 없습니다";
  const ranked = [...wall.groups].sort((a, b) => b.profit - a.profit);
  const best = ranked[0]!;
  const worst = ranked.at(-1)!;
  if (ranked.length === 1) return `${counted(best)} ${best.profit > 0 ? "벌었습니다" : best.profit < 0 ? "잃었습니다" : "본전이었습니다"}`;
  if (best.profit <= 0) return `${counted(worst)} 가장 많이 잃었습니다`;
  if (worst.profit >= 0) return `${counted(best)} 가장 많이 벌었습니다`;
  return `${counted(best)} 가장 많이 벌었고, ${counted(worst)} 가장 많이 잃었습니다`;
}

export const candlesOf = (wall: Wall): Candle[] => wall.groups.flatMap((group) => group.candles);

export const dayText = (day: number) => `${Math.floor(day / 10_000)}-${String(Math.floor(day / 100) % 100).padStart(2, "0")}-${String(day % 100).padStart(2, "0")}`;

export interface WallScale {
  top: number;
  bottom: number;
  at: (percent: number) => number;
}

export function wallScale(candles: readonly Candle[]): WallScale {
  let top = 1;
  let bottom = -1;
  for (const candle of candles) {
    top = Math.max(top, candle.ret, candle.mfe);
    bottom = Math.min(bottom, candle.ret, candle.mae);
  }
  return { top, bottom, at: (percent) => (top - percent) / (top - bottom) };
}

export function wallGuides(scale: WallScale): number[] {
  const range = scale.top - scale.bottom;
  const step = range <= 15 ? 5 : range <= 45 ? 10 : range <= 120 ? 20 : Math.ceil(range / 300) * 50;
  const first = Math.ceil(scale.bottom / step);
  return Array.from({ length: Math.floor(scale.top / step) - first + 1 }, (_, at) => (first + at) * step);
}
