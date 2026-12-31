import type { EtfRiver } from "../../../api/generated/EtfRiver";
import { dayText, plainWon } from "./etfText";
import { type FlowScope, fundInScope, isRestTheme, themeOfFund } from "./fundThemes";
import { isBusy, timesText, type UsualFlows } from "./usualFlow";

export type RiverSide = "in" | "out";
export type RiverColumn = 0 | 1 | 2 | 3;

export type RiverTarget =
  | { readonly kind: "theme"; readonly theme: string }
  | { readonly kind: "fund"; readonly code: string }
  | { readonly kind: "stock"; readonly code: string };

export interface RiverNode {
  readonly id: string;
  readonly key: string;
  readonly side: RiverSide;
  readonly column: RiverColumn;
  readonly name: string;
  readonly won: number;
  readonly rest: boolean;
  readonly target: RiverTarget | null;
  readonly tradedShare: number | null;
}

export interface RiverLink {
  readonly id: string;
  readonly side: RiverSide;
  readonly column: 0 | 1 | 2;
  readonly from: string;
  readonly to: string;
  readonly won: number;
}

export interface RiverBranch {
  readonly side: RiverSide;
  readonly won: number;
  readonly nodes: readonly RiverNode[];
  readonly links: readonly RiverLink[];
}

export interface FlowFund {
  readonly code: string;
  readonly name: string;
  readonly theme: string;
  readonly domestic: boolean;
  readonly dailyWon: readonly number[];
  readonly holdings: EtfRiver["funds"][number]["holdings"];
}

export interface FlowSpan {
  readonly from: number;
  readonly to: number;
}

export const SIDE_NAME: Readonly<Record<RiverSide, string>> = { in: "들어온 돈", out: "나간 돈" };

export const SMALLEST_FLOW_WON = 5e6;
const FULL_WEIGHT_BPS = 10_000;
const FEWEST_NODES = 4;
const MOST_THEMES = 9;
const MOST_FUNDS = 12;
const MOST_STOCKS = 13;
const REST_KEY = "rest";

export interface NodeSeed {
  readonly key: string;
  readonly name: string;
  readonly won: number;
  readonly target: RiverTarget | null;
}

interface FundFlow {
  readonly fund: FlowFund;
  readonly won: number;
  readonly leaves: readonly NodeSeed[];
}

export const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

export function flowFunds(river: EtfRiver, scope: FlowScope, theme: string | null): FlowFund[] {
  return river.funds
    .map((fund) => ({ code: fund.code, name: fund.name, theme: themeOfFund(fund.name, fund.inCatalog), domestic: fund.inCatalog, dailyWon: fund.dailyWon, holdings: fund.holdings }))
    .filter((fund) => fundInScope(fund.theme, fund.domestic, scope) && (theme === null || fund.theme === theme));
}

export const netWon = (fund: FlowFund, { from, to }: FlowSpan): number => sum(fund.dailyWon.slice(from, to + 1));

export function leavesOf(fund: FlowFund, won: number, stocks: EtfRiver["stocks"]): NodeSeed[] {
  const fullWeight = Math.max(FULL_WEIGHT_BPS, sum(fund.holdings.map((holding) => holding.weightBps)));
  const leaves = fund.holdings.map(({ stock, weightBps }): NodeSeed => {
    const { code, name } = stocks[stock]!;
    return { key: code, name, won: (won * weightBps) / fullWeight, target: { kind: "stock", code } };
  });
  const left = won - sum(leaves.map((leaf) => leaf.won));
  if (left <= 1) return leaves;
  return [...leaves, fund.domestic ? { key: REST_KEY, name: "", won: left, target: null } : { key: fund.theme, name: fund.theme, won: left, target: null }];
}

function addUp(seeds: readonly NodeSeed[]): NodeSeed[] {
  const totals = new Map<string, NodeSeed>();
  for (const seed of seeds) totals.set(seed.key, { ...seed, won: seed.won + (totals.get(seed.key)?.won ?? 0) });
  return [...totals.values()];
}

function keptKeys(seeds: readonly NodeSeed[], room: number): Set<string> {
  const ranked = seeds.filter((seed) => seed.key !== REST_KEY).toSorted((a, b) => b.won - a.won);
  return new Set((ranked.length > room ? ranked.slice(0, room - 1) : ranked).map((seed) => seed.key));
}

function branchOf(side: RiverSide, flows: readonly FundFlow[], share: number): RiverBranch {
  const roomFor = (most: number) => Math.max(FEWEST_NODES, Math.min(most, Math.round(FEWEST_NODES + most * share)));
  const nodes = new Map<string, RiverNode>();
  const links = new Map<string, RiverLink>();
  const pour = (column: RiverColumn, seed: NodeSeed): string => {
    const id = `${side}:${column}:${seed.key}`;
    nodes.set(id, { id, key: seed.key, side, column, name: seed.name, won: seed.won + (nodes.get(id)?.won ?? 0), rest: seed.key === REST_KEY, target: seed.target, tradedShare: null });
    return id;
  };
  const join = (column: 0 | 1 | 2, from: string, to: string, won: number) => {
    const id = `${from}|${to}`;
    links.set(id, { id, side, column, from, to, won: won + (links.get(id)?.won ?? 0) });
  };
  const themes = addUp(flows.map(({ fund, won }) => ({ key: fund.theme, name: fund.theme, won, target: { kind: "theme", theme: fund.theme } })));
  const funds = flows.map(({ fund, won }): NodeSeed => ({ key: fund.code, name: fund.name, won, target: fund.domestic ? { kind: "fund", code: fund.code } : null }));
  const keptThemes = keptKeys(themes, roomFor(MOST_THEMES));
  const keptFunds = keptKeys(funds, roomFor(MOST_FUNDS));
  const keptStocks = keptKeys(addUp(flows.flatMap((flow) => flow.leaves)), roomFor(MOST_STOCKS));
  const rest = (name: string, won: number): NodeSeed => ({ key: REST_KEY, name, won, target: null });

  for (const { fund, won, leaves } of flows) {
    const total = pour(0, { key: "all", name: SIDE_NAME[side], won, target: null });
    const theme = pour(1, keptThemes.has(fund.theme) ? { key: fund.theme, name: fund.theme, won, target: { kind: "theme", theme: fund.theme } } : rest(`그 밖의 ${themes.length - keptThemes.size}개 묶음`, won));
    const node = pour(2, keptFunds.has(fund.code) ? { key: fund.code, name: fund.name, won, target: fund.domestic ? { kind: "fund", code: fund.code } : null } : rest(`그 밖의 ETF ${funds.length - keptFunds.size}개`, won));
    join(0, total, theme, won);
    join(1, theme, node, won);
    for (const leaf of leaves) join(2, node, pour(3, keptStocks.has(leaf.key) ? leaf : rest("그 밖의 종목", leaf.won)), leaf.won);
  }
  return { side, won: sum(flows.map((flow) => flow.won)), nodes: [...nodes.values()], links: [...links.values()] };
}

export function moneyRiver(funds: readonly FlowFund[], stocks: EtfRiver["stocks"], span: FlowSpan): RiverBranch[] {
  const usualTraded = new Map(stocks.map((stock) => [stock.code, stock.usualTradedWon]));
  const spanDays = span.to - span.from + 1;
  const withTradedShare = (node: RiverNode): RiverNode => {
    const traded = node.target?.kind === "stock" ? usualTraded.get(node.target.code) : null;
    return traded == null ? node : { ...node, tradedShare: node.won / spanDays / traded };
  };
  const flows = funds.map((fund) => ({ fund, net: netWon(fund, span) })).filter(({ net }) => Math.abs(net) >= SMALLEST_FLOW_WON);
  const sideOf = (side: RiverSide) => flows.filter(({ net }) => net > 0 === (side === "in")).map(({ fund, net }): FundFlow => ({ fund, won: Math.abs(net), leaves: leavesOf(fund, Math.abs(net), stocks) }));
  const all = sum(flows.map(({ net }) => Math.abs(net)));
  return (["in", "out"] as const)
    .map((side) => ({ side, flows: sideOf(side) }))
    .filter((branch) => branch.flows.length > 0)
    .map((branch) => branchOf(branch.side, branch.flows, sum(branch.flows.map((flow) => flow.won)) / all))
    .map((branch) => ({ ...branch, nodes: branch.nodes.map(withTradedShare) }));
}

const spanName = (span: FlowSpan, dates: readonly string[]): string => (span.from === span.to ? `${dayText(dates[span.to]!)}에는` : `${dayText(dates[span.from]!)}부터 ${dayText(dates[span.to]!)}까지`);

export function busiestSentence(branches: readonly RiverBranch[], usual: UsualFlows, themeOpen: boolean, spanDays: number): string | null {
  if (usual.size === 0) return null;
  const nodes = branches.flatMap((branch) => branch.nodes).filter((node) => node.column === (themeOpen ? 2 : 1) && !node.rest);
  const busiest = nodes.filter((node) => isBusy(usual.get(node.id))).toSorted((a, b) => b.won - usual.get(b.id)!.won - (a.won - usual.get(a.id)!.won))[0];
  if (busiest === undefined) return `평소의 두 배를 넘은 ${themeOpen ? "ETF는" : "묶음은"} 없습니다.`;
  return `평소보다 가장 많이 늘어난 곳은 ${busiest.name}입니다. ${SIDE_NAME[busiest.side]}이 평소 ${spanDays}일의 ${timesText(usual.get(busiest.id)!.times)}입니다.`;
}

export function riverHeadline(funds: readonly FlowFund[], span: FlowSpan, dates: readonly string[], theme: string | null): string | null {
  const nets = new Map<string, number>();
  for (const fund of funds) {
    const name = theme === null ? fund.theme : fund.name;
    if (!isRestTheme(name)) nets.set(name, netWon(fund, span) + (nets.get(name) ?? 0));
  }
  const ranked = [...nets].toSorted((a, b) => b[1] - a[1]);
  const most = ranked[0];
  const least = ranked.at(-1);
  const cameIn = most !== undefined && most[1] >= SMALLEST_FLOW_WON ? `${most[0]}에 가장 많은 ${plainWon(most[1])}이 들어왔` : null;
  const wentOut = least !== undefined && least[1] <= -SMALLEST_FLOW_WON ? `${least[0]}에서 가장 많은 ${plainWon(least[1])}이 나갔습니다` : null;
  if (cameIn === null && wentOut === null) return null;
  const days = spanName(span, dates);
  const when = theme === null ? `${days} 들고 난 돈을 합치면` : days;
  if (cameIn === null) return `${when} ${wentOut}`;
  return wentOut === null ? `${when} ${cameIn}습니다` : `${when} ${cameIn}고, ${wentOut}`;
}

export interface DayFlow {
  readonly date: string;
  readonly inWon: number;
  readonly outWon: number;
}

export const dayFlows = (funds: readonly FlowFund[], dates: readonly string[], shown: number): DayFlow[] =>
  dates.map((date, day) => {
    const wons = funds.map((fund) => fund.dailyWon[day] ?? 0);
    return { date, inWon: sum(wons.filter((won) => won > 0)), outWon: Math.abs(sum(wons.filter((won) => won < 0))) };
  }).slice(-shown);
