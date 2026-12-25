import type { EtfAccumulationContributor } from "../../../api/generated/EtfAccumulationContributor";
import type { EtfAccumulationRow } from "../../../api/generated/EtfAccumulationRow";
import type { EtfChangeKind } from "../../../api/generated/EtfChangeKind";

export type MoveSide = "bought" | "sold";
export type MoveKind = Exclude<EtfChangeKind, "unchanged">;
export type MoveStrength = 1 | 2 | 3 | 4;

export interface WeightMove {
  readonly kind: MoveKind;
  readonly strength: MoveStrength;
  readonly beforeBps: number;
  readonly afterBps: number;
}

export interface FundMove extends WeightMove {
  readonly fundCode: string;
  readonly fundName: string;
  readonly realChange: number | null;
}

export interface StockMoves {
  readonly code: string;
  readonly name: string;
  readonly bought: readonly FundMove[];
  readonly sold: readonly FundMove[];
}

export interface HoldingMove extends WeightMove {
  readonly code: string;
  readonly name: string;
}

export interface FundActivity {
  readonly code: string;
  readonly name: string;
  readonly bought: number;
  readonly sold: number;
}

export const MOVE_LABEL: Readonly<Record<MoveKind, string>> = {
  added: "새로 담음",
  increased: "더 담음",
  decreased: "일부 덜어냄",
  removed: "모두 덜어냄",
};

const SIDE_OF_KIND: Readonly<Record<MoveKind, MoveSide>> = { added: "bought", increased: "bought", decreased: "sold", removed: "sold" };
const LARGE_CHANGE: Readonly<Record<MoveSide, number>> = { bought: 0.5, sold: 0.3 };
const MEDIUM_CHANGE: Readonly<Record<MoveSide, number>> = { bought: 0.12, sold: 0.1 };

export const sideOf = (kind: MoveKind): MoveSide => SIDE_OF_KIND[kind];

export const netFunds = (stock: StockMoves): number => stock.bought.length - stock.sold.length;

export const weightDelta = (move: WeightMove): number => move.afterBps - move.beforeBps;

export function moveStrength(kind: MoveKind, realChange: number | null): MoveStrength {
  if (kind === "added" || kind === "removed") return 4;
  const size = Math.abs(realChange ?? 0);
  const side = sideOf(kind);
  if (size >= LARGE_CHANGE[side]) return 3;
  return size >= MEDIUM_CHANGE[side] ? 2 : 1;
}

function fundMovesOf(contributors: readonly EtfAccumulationContributor[], side: MoveSide): FundMove[] {
  return contributors
    .flatMap(({ fundCode, fundName, kind, realChange, beforeWeightBps, afterWeightBps }): FundMove[] =>
      kind === "unchanged" || sideOf(kind) !== side
        ? []
        : [{ fundCode, fundName, realChange, kind, strength: moveStrength(kind, realChange), beforeBps: beforeWeightBps ?? 0, afterBps: afterWeightBps ?? 0 }],
    )
    .toSorted((a, b) => b.strength - a.strength || Math.abs(weightDelta(b)) - Math.abs(weightDelta(a)));
}

export function stockMovesOf(buyRows: readonly EtfAccumulationRow[], sellRows: readonly EtfAccumulationRow[]): StockMoves[] {
  const stocks = new Map<string, StockMoves>();
  for (const row of buyRows) stocks.set(row.code, { code: row.code, name: row.name, bought: fundMovesOf(row.contributors, "bought"), sold: [] });
  for (const row of sellRows) {
    stocks.set(row.code, { code: row.code, name: row.name, bought: stocks.get(row.code)?.bought ?? [], sold: fundMovesOf(row.contributors, "sold") });
  }
  return [...stocks.values()].filter((stock) => stock.bought.length + stock.sold.length > 0);
}

export function fundActivityOf(stocks: readonly StockMoves[]): ReadonlyMap<string, FundActivity> {
  const activity = new Map<string, FundActivity>();
  for (const stock of stocks) {
    for (const move of [...stock.bought, ...stock.sold]) {
      const current = activity.get(move.fundCode) ?? { code: move.fundCode, name: move.fundName, bought: 0, sold: 0 };
      const side = sideOf(move.kind);
      activity.set(move.fundCode, { ...current, [side]: current[side] + 1 });
    }
  }
  return activity;
}

export const changedHoldings = (activity: FundActivity | undefined): number => (activity === undefined ? 0 : activity.bought + activity.sold);

export function busiestFunds(activity: ReadonlyMap<string, FundActivity>, limit: number): FundActivity[] {
  return [...activity.values()].toSorted((a, b) => changedHoldings(b) - changedHoldings(a) || a.name.localeCompare(b.name, "ko")).slice(0, limit);
}

export function movesOfFund(stocks: readonly StockMoves[], fundCode: string): Readonly<Record<MoveSide, readonly HoldingMove[]>> {
  const pick = (side: MoveSide): HoldingMove[] =>
    stocks.flatMap((stock) =>
      stock[side]
        .filter((move) => move.fundCode === fundCode)
        .map(({ kind, strength, beforeBps, afterBps }) => ({ code: stock.code, name: stock.name, kind, strength, beforeBps, afterBps })),
    );
  return {
    bought: pick("bought").toSorted((a, b) => weightDelta(b) - weightDelta(a)),
    sold: pick("sold").toSorted((a, b) => weightDelta(a) - weightDelta(b)),
  };
}
