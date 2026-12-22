import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { commonHoldings, uniqueHoldings } from "../etfModel";
import { asObject } from "./etfText";
import type { HoldingMove, MoveSide } from "./stockMoves";

const RATE_COVERAGE_FOR_HEADLINE = 0.7;
const SINGLE_STOCK_SHARE = 0.8;
const MIN_CHANGE_FOR_SHARE = 0.3;
const PULL_ROWS = 12;
const MIN_PULL_ROWS_PER_SIDE = 6;
const COMPARED_HOLDINGS = 12;

export interface Pull {
  readonly code: string;
  readonly name: string;
  readonly points: number;
}

export interface FundDay {
  readonly pulls: readonly Pull[];
  readonly totalPoints: number;
  readonly coverage: number;
}

export function fundDayOf(holdings: readonly EtfHolding[], rates: ReadonlyMap<string, number>): FundDay {
  const totalBps = holdings.reduce((sum, holding) => sum + holding.weightBps, 0);
  let coveredBps = 0;
  const pulls = holdings.flatMap((holding): Pull[] => {
    const rate = rates.get(holding.code);
    if (rate === undefined) return [];
    coveredBps += holding.weightBps;
    return [{ code: holding.code, name: holding.name, points: (holding.weightBps / 10_000) * rate }];
  });
  return {
    pulls: pulls.toSorted((a, b) => b.points - a.points),
    totalPoints: pulls.reduce((sum, pull) => sum + pull.points, 0),
    coverage: totalBps === 0 ? 0 : coveredBps / totalBps,
  };
}

export function fundDayHeadline(holdings: readonly EtfHolding[], day: FundDay, dayName: string): string {
  const largest = holdings.toSorted((a, b) => b.weightBps - a.weightBps)[0];
  if (largest === undefined) return "담은 종목 자료가 없습니다";
  const fell = day.totalPoints < 0;
  const leader = fell ? day.pulls.at(-1) : day.pulls[0];
  const total = Math.abs(day.totalPoints).toFixed(1);
  if (day.coverage < RATE_COVERAGE_FOR_HEADLINE || leader === undefined || Number(total) === 0) {
    return `${holdings.length}종목을 담고 있고, 가장 큰 종목은 ${largest.name}입니다`;
  }
  const share = Math.abs(leader.points);
  const change = `${dayName} 구성 종목으로 셈하면 ${total}% ${fell ? "내렸고" : "올랐고"}`;
  return share < Math.abs(day.totalPoints) * SINGLE_STOCK_SHARE && Math.abs(day.totalPoints) >= MIN_CHANGE_FOR_SHARE
    ? `${change}, 그중 ${share.toFixed(1)}%p가 ${leader.name}에서 나왔습니다`
    : `${change}, 가장 크게 ${fell ? "끌어내린" : "끌어올린"} 종목은 ${leader.name}입니다`;
}

export interface PullRows {
  readonly raised: readonly Pull[];
  readonly lowered: readonly Pull[];
  readonly largest: number;
}

export function pullRowsOf(day: FundDay): PullRows {
  const raised = day.pulls.filter((pull) => pull.points > 0);
  const lowered = day.pulls.filter((pull) => pull.points < 0).toReversed();
  const room = (other: number) => (other === 0 ? PULL_ROWS : Math.max(MIN_PULL_ROWS_PER_SIDE, PULL_ROWS - other));
  return {
    raised: raised.slice(0, room(lowered.length)),
    lowered: lowered.slice(0, room(raised.length)),
    largest: Math.max(0, ...day.pulls.map((pull) => Math.abs(pull.points))),
  };
}

export function fundMovesHeadline(moves: Readonly<Record<MoveSide, readonly HoldingMove[]>>, days: number): string {
  const [bought] = moves.bought;
  const [sold] = moves.sold;
  if (bought !== undefined && sold !== undefined) return `${asObject(bought.name)} 가장 많이 담고, ${asObject(sold.name)} 가장 많이 덜어냈습니다`;
  if (bought !== undefined) return `${asObject(bought.name)} 가장 많이 담았습니다`;
  if (sold !== undefined) return `${asObject(sold.name)} 가장 많이 덜어냈습니다`;
  return `최근 ${days}일 동안 비중을 바꾼 종목이 없습니다`;
}

export interface ComparedHolding {
  readonly code: string;
  readonly name: string;
  readonly ownBps: number;
  readonly otherBps: number;
}

export function comparedHoldings(own: readonly EtfHolding[], other: readonly EtfHolding[]): ComparedHolding[] {
  const { onlyA, onlyB } = uniqueHoldings(own, other);
  return [
    ...commonHoldings(own, other).map(({ code, name, weightABps, weightBBps }) => ({ code, name, ownBps: weightABps, otherBps: weightBBps })),
    ...onlyA.map(({ code, name, weightBps }) => ({ code, name, ownBps: weightBps, otherBps: 0 })),
    ...onlyB.map(({ code, name, weightBps }) => ({ code, name, ownBps: 0, otherBps: weightBps })),
  ]
    .toSorted((a, b) => b.ownBps + b.otherBps - a.ownBps - a.otherBps)
    .slice(0, COMPARED_HOLDINGS);
}
