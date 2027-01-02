import { type FlowFund, type FlowSpan, netWon, type RiverBranch, type RiverNode, type RiverSide, SMALLEST_FLOW_WON, sum } from "./moneyRiver";

export interface FundShare {
  readonly code: string;
  readonly name: string;
  readonly won: number;
  readonly domestic: boolean;
}

export interface NarrowRow {
  readonly node: RiverNode;
  readonly band: number;
  readonly bandTop: number;
  readonly stubTop: number;
}

export interface NarrowBranch {
  readonly side: RiverSide;
  readonly won: number;
  readonly height: number;
  readonly stub: number;
  readonly stubTop: number;
  readonly rows: readonly NarrowRow[];
}

export const ROW_LABEL = 24;
export const ROW_GAP = 16;
export const FUND_ROW = 36;
const LARGEST_TOTAL = 110;
const THINNEST_BAND = 2;

export function fundsOfTheme(funds: readonly FlowFund[], theme: string, side: RiverSide, span: FlowSpan): FundShare[] {
  return funds
    .filter((fund) => fund.theme === theme)
    .map((fund) => ({ fund, net: netWon(fund, span) }))
    .filter(({ net }) => Math.abs(net) >= SMALLEST_FLOW_WON && net > 0 === (side === "in"))
    .toSorted((a, b) => Math.abs(b.net) - Math.abs(a.net))
    .map(({ fund, net }) => ({ code: fund.code, name: fund.name, won: Math.abs(net), domestic: fund.domestic }));
}

export function narrowBranches(branches: readonly RiverBranch[], openedId: string | null, openedFunds: number): NarrowBranch[] {
  const scale = LARGEST_TOTAL / Math.max(1, ...branches.map((branch) => branch.won));
  return branches.map(({ side, won, nodes }) => {
    const themes = nodes.filter((node) => node.column === 1).toSorted((a, b) => Number(a.rest) - Number(b.rest) || b.won - a.won);
    let top = 0;
    let poured = 0;
    const placed = themes.map((node) => {
      const thickness = node.won * scale;
      const row = { node, band: Math.max(THINNEST_BAND, thickness), bandTop: top + ROW_LABEL, stubTop: poured };
      top += ROW_LABEL + row.band + ROW_GAP + (node.id === openedId ? openedFunds * FUND_ROW : 0);
      poured += thickness;
      return row;
    });
    const stub = sum(themes.map((node) => node.won)) * scale;
    const stubTop = Math.max(0, (top - stub) / 2);
    return { side, won, height: top, stub, stubTop, rows: placed.map((row) => ({ ...row, stubTop: row.stubTop + stubTop })) };
  });
}
