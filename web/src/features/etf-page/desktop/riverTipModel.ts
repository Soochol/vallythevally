import type { EtfRiver } from "../../../api/generated/EtfRiver";
import { type FlowFund, type FlowSpan, leavesOf, netWon, type RiverNode, SMALLEST_FLOW_WON, sum } from "./moneyRiver";
import type { RiverLayout } from "./riverLayout";

export interface FlowSource {
  readonly funds: readonly FlowFund[];
  readonly stocks: EtfRiver["stocks"];
  readonly dates: readonly string[];
  readonly span: FlowSpan;
}

export interface NodeDay {
  readonly date: string;
  readonly won: number;
  readonly inSpan: boolean;
}

export interface NodePart {
  readonly id: string;
  readonly name: string;
  readonly won: number;
  readonly rest: boolean;
}

const SHOWN_DAYS = 20;
const NAMED_PARTS = 3;
const SMALLEST_REST_SHARE = 0.002;
const REST_PART_NAME = ["그 밖의 묶음", "그 밖의 ETF", "그 밖의 종목", "그 밖의 ETF"] as const;

function shareIn(node: RiverNode, fund: FlowFund, net: number, stocks: EtfRiver["stocks"]): number {
  if (node.column === 0) return 1;
  if (node.column === 1) return fund.theme === node.key ? 1 : 0;
  if (node.column === 2) return fund.code === node.key ? 1 : 0;
  return sum(leavesOf(fund, Math.abs(net), stocks).filter((leaf) => leaf.key === node.key).map((leaf) => leaf.won)) / Math.abs(net);
}

export function nodeDays(node: RiverNode, { funds, stocks, dates, span }: FlowSource): NodeDay[] {
  if (node.rest) return [];
  const shares = funds
    .map((fund) => ({ fund, net: netWon(fund, span) }))
    .filter(({ net }) => Math.abs(net) >= SMALLEST_FLOW_WON && net > 0 === (node.side === "in"))
    .map(({ fund, net }) => ({ fund, share: shareIn(node, fund, net, stocks) }))
    .filter(({ share }) => share > 0);
  const first = Math.max(0, span.to - SHOWN_DAYS + 1);
  return dates.slice(first, span.to + 1).map((date, index) => {
    const day = first + index;
    return { date, won: sum(shares.map(({ fund, share }) => (fund.dailyWon[day] ?? 0) * share)), inSpan: day >= span.from };
  });
}

export function nodeParts(node: RiverNode, layout: RiverLayout): NodePart[] {
  const [near, far] = node.column === 3 ? (["to", "from"] as const) : (["from", "to"] as const);
  const named = [...layout.links.values()]
    .filter((link) => link[near] === node.id)
    .map((link) => ({ id: link.id, won: link.won, end: layout.nodes.get(link[far])! }))
    .filter(({ end }) => !end.rest)
    .toSorted((a, b) => b.won - a.won)
    .slice(0, NAMED_PARTS)
    .map(({ id, won, end }): NodePart => ({ id, name: end.name, won, rest: false }));
  const left = node.won - sum(named.map((part) => part.won));
  return left > node.won * SMALLEST_REST_SHARE ? [...named, { id: "rest", name: REST_PART_NAME[node.column], won: left, rest: true }] : named;
}
