import type { FlowFund, FlowSpan, RiverSide } from "./moneyRiver";

export interface UsualFlow {
  readonly won: number;
  readonly times: number;
  readonly streakDays: number;
}

export type UsualFlows = ReadonlyMap<string, UsualFlow>;

const COMPARED_SPANS = 60;
const FEWEST_SPANS = 15;
const BUSY_TIMES = 2;
const MOST_TIMES = 10;
const FEWEST_STREAK_DAYS = 3;

export const isBusy = (usual: UsualFlow | undefined): usual is UsualFlow => usual !== undefined && usual.times >= BUSY_TIMES;

export const timesText = (times: number): string => (times >= MOST_TIMES ? `${MOST_TIMES}배 이상` : `${times.toFixed(1)}배`);

export const streakText = ({ streakDays }: UsualFlow, side: RiverSide): string | null => (streakDays < FEWEST_STREAK_DAYS ? null : `${streakDays}일째 ${side === "in" ? "들어오는" : "나가는"} 중`);

function middleOf(values: readonly number[]): number {
  const ordered = values.toSorted((a, b) => a - b);
  const half = ordered.length >> 1;
  return ordered.length % 2 === 1 ? ordered[half]! : (ordered[half - 1]! + ordered[half]!) / 2;
}

function streakOf(daily: readonly number[], to: number, side: RiverSide): number {
  let days = 0;
  while (to - days >= 0 && (side === "in" ? daily[to - days]! > 0 : daily[to - days]! < 0)) days += 1;
  return days;
}

export function usualFlows(funds: readonly FlowFund[], { from, to }: FlowSpan): UsualFlows {
  const length = to - from + 1;
  const lastEnd = from - 1;
  const firstEnd = Math.max(length - 1, lastEnd - COMPARED_SPANS + 1);
  const spans = lastEnd - firstEnd + 1;
  if (spans < FEWEST_SPANS) return new Map();
  const now = new Map<string, number>();
  const past = new Map<string, number[]>();
  const daily = new Map<string, number[]>();
  for (const fund of funds) {
    const keys = [`1:${fund.theme}`, `2:${fund.code}`];
    const totals = [0];
    for (const won of fund.dailyWon) totals.push(totals.at(-1)! + won);
    const netUntil = (end: number) => totals[end + 1]! - totals[end + 1 - length]!;
    for (const key of keys) {
      const days = daily.get(key) ?? fund.dailyWon.map(() => 0);
      fund.dailyWon.forEach((won, day) => {
        days[day]! += won;
      });
      daily.set(key, days);
    }
    const sideOf = (net: number): RiverSide => (net > 0 ? "in" : "out");
    const net = netUntil(to);
    for (const key of keys) {
      const id = `${sideOf(net)}:${key}`;
      now.set(id, Math.abs(net) + (now.get(id) ?? 0));
    }
    for (let end = firstEnd; end <= lastEnd; end += 1) {
      const before = netUntil(end);
      if (before === 0) continue;
      for (const key of keys) {
        const id = `${sideOf(before)}:${key}`;
        const wons = past.get(id) ?? Array<number>(spans).fill(0);
        wons[end - firstEnd]! += Math.abs(before);
        past.set(id, wons);
      }
    }
  }
  return new Map(
    [...now].map(([id, current]): [string, UsualFlow] => {
      const [side] = id.split(":", 1) as [RiverSide];
      const key = id.slice(side.length + 1);
      const cameIn = past.get(`in:${key}`);
      const wentOut = past.get(`out:${key}`);
      const won = middleOf(Array.from({ length: spans }, (_, at) => Math.max(cameIn?.[at] ?? 0, wentOut?.[at] ?? 0)));
      return [id, { won, times: won === 0 ? Infinity : current / won, streakDays: streakOf(daily.get(key)!, to, side) }];
    }),
  );
}
