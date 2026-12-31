import { MINUS, tradePnl, tradeRetPct } from "./journalEngine";
import type { JournalTrade } from "./journalTypes";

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
