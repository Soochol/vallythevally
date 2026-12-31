import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleLinesPage } from "../../api/generated/WhaleLinesPage";

export interface WhaleLines {
  readonly startMinute: number;
  readonly endMinute: number;
  readonly cellMinutes: number;
  readonly bySymbol: ReadonlyMap<SymbolCode, readonly number[]>;
}

export interface WonPoint {
  readonly x: number;
  readonly won: number;
}

export interface TonePaths {
  readonly stroke: string;
  readonly fill: string;
}

const EDGE = 6;
const BOX = 100;

export const whaleLinesOf = ({ startMinute, endMinute, cellMinutes, lines }: WhaleLinesPage): WhaleLines => ({
  startMinute,
  endMinute,
  cellMinutes,
  bySymbol: new Map(lines.map((line) => [line.symbol, line.netWon])),
});

export function wonPoints(netWon: readonly number[], { startMinute, endMinute, cellMinutes }: Omit<WhaleLines, "bySymbol">, liveWon: number): WonPoint[] {
  const span = endMinute - startMinute;
  if (span <= 0 || netWon.length === 0) return [];
  const last = netWon.length - 1;
  return [
    { x: 0, won: 0 },
    ...netWon.map((won, at) => (at === last ? { x: 1, won: liveWon } : { x: ((at + 1) * cellMinutes) / span, won })),
  ];
}

export function riseOf(points: readonly WonPoint[]): (won: number) => number {
  const high = Math.max(0, ...points.map((point) => point.won));
  const low = Math.min(0, ...points.map((point) => point.won));
  const range = high - low || 1;
  return (won) => EDGE + ((high - won) / range) * (BOX - EDGE * 2);
}

export function splitPoints(points: readonly WonPoint[], x: number): { readonly before: readonly WonPoint[]; readonly since: readonly WonPoint[] } {
  const next = points.findIndex((point) => point.x > x);
  if (x <= 0 || next <= 0) return { before: [], since: points };
  const [from, to] = [points[next - 1]!, points[next]!];
  const cut = { x, won: from.won + ((to.won - from.won) * (x - from.x)) / (to.x - from.x) };
  return { before: [...points.slice(0, next), cut], since: [cut, ...points.slice(next)] };
}

export function tonePaths(points: readonly WonPoint[], rise: (won: number) => number, side: "up" | "down"): TonePaths {
  const direction = side === "up" ? 1 : -1;
  const runs: WonPoint[][] = [];
  let run: WonPoint[] = [];
  const close = () => {
    if (run.length > 1) runs.push(run);
    run = [];
  };
  points.forEach((point, at) => {
    const previous = points[at - 1];
    const inside = point.won * direction > 0;
    if (previous !== undefined && previous.won * point.won < 0) {
      const zero = { x: previous.x + ((point.x - previous.x) * previous.won) / (previous.won - point.won), won: 0 };
      run.push(zero);
      if (!inside) close();
    } else if (previous !== undefined && inside && run.length === 0) {
      run.push(previous);
    }
    if (inside) run.push(point);
    else if (run.length > 0) {
      run.push(point);
      close();
    }
  });
  close();
  const spot = ({ x, won }: WonPoint) => `${(x * BOX).toFixed(2)} ${rise(won).toFixed(2)}`;
  const zero = rise(0).toFixed(2);
  const stroke = runs.map((each) => `M${each.map(spot).join("L")}`);
  return {
    stroke: stroke.join(""),
    fill: runs.map((each, at) => `${stroke[at]}L${(each.at(-1)!.x * BOX).toFixed(2)} ${zero}L${(each[0]!.x * BOX).toFixed(2)} ${zero}Z`).join(""),
  };
}

export function nearestPoint(points: readonly WonPoint[], x: number): WonPoint | null {
  return points.reduce<WonPoint | null>((best, point) => (best === null || Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best), null);
}
