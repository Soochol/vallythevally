import type { Bar } from "../../api/generated/Bar";
import type { FeedBroker } from "../../api/generated/FeedBroker";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import { brokerTracks, foreignSum } from "../brokers/board";
import type { BrokerGrid } from "../brokers/model";
import { buildTransferSteps, computeTransfer } from "../brokers/transfer";
import { ALL_INVESTOR_COLUMNS, type InvestorFieldKey, investorFieldValue } from "../investors/columns";
import { SUBJECT_LABEL, SUBJECTS, type Subject } from "../market-page/cumulativeLines";
import { investorTotals } from "../market-page/investorTotals";
import type { PhoneDirection, PhoneTableSort } from "../phone-ui/types";

export interface InvestorActorColumn {
  readonly key: InvestorFieldKey;
  readonly label: string;
}

export const INVESTOR_ACTOR_COLUMNS: readonly InvestorActorColumn[] = ALL_INVESTOR_COLUMNS.flatMap((col) =>
  col.kind === "investor" && col.investorKey !== undefined
    ? [{ key: col.investorKey, label: col.label }]
    : [],
);

export type InvestorTableColumnKey = "day" | InvestorFieldKey;

export interface InvestorActorBar {
  readonly key: InvestorFieldKey;
  readonly label: string;
  readonly value: number;
  readonly direction: PhoneDirection;
  readonly seriesIndex: number;
}

export function buildTopInvestorBars(
  latestDay: InvestorDay | undefined,
  limit = 7,
): readonly InvestorActorBar[] {
  if (latestDay === undefined) return [];
  const entries = INVESTOR_ACTOR_COLUMNS.map((col, index) => {
    const value = investorFieldValue(latestDay, col.key);
    const direction: PhoneDirection = value > 0 ? "up" : value < 0 ? "down" : "flat";
    return {
      key: col.key,
      label: col.label,
      value,
      direction,
      seriesIndex: (index % 10) + 1,
      order: index,
    };
  });
  entries.sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || a.order - b.order);
  return entries.slice(0, limit).map(({ order: _order, ...bar }) => bar);
}

export function sortInvestorDays(
  rows: readonly InvestorDay[],
  sort: PhoneTableSort<InvestorTableColumnKey> | null,
): readonly InvestorDay[] {
  if (sort === null) return rows;
  const dir = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sort.key === "day") {
      return a.day.localeCompare(b.day) * dir;
    }
    const diff = investorFieldValue(a, sort.key) - investorFieldValue(b, sort.key);
    return diff !== 0 ? diff * dir : b.day.localeCompare(a.day);
  });
}

export interface MarketActorTotal {
  readonly subject: Subject;
  readonly label: string;
  readonly eok: number | null;
  readonly direction: PhoneDirection;
}

export function buildMarketActorTotals(
  flowCard: MarketOverviewFlowCard | undefined,
): readonly MarketActorTotal[] {
  if (flowCard === undefined) return [];
  const investors = flowCard.investors.status === "ok" ? flowCard.investors.value : null;
  const program = flowCard.program.status === "ok" ? flowCard.program.value : null;
  const totals = investorTotals(investors, program);
  return SUBJECTS.map((subject) => {
    const eok = totals[subject];
    const direction: PhoneDirection = eok === null || eok === 0 ? "flat" : eok > 0 ? "up" : "down";
    return {
      subject,
      label: SUBJECT_LABEL[subject],
      eok,
      direction,
    };
  });
}

export interface BrokerMirrorPair {
  readonly rank: number;
  readonly sell: FeedBroker | null;
  readonly buy: FeedBroker | null;
  readonly sellPct: number;
  readonly buyPct: number;
}

export function buildBrokerMirrorRows(
  snapshot: FeedBrokers | null,
  limit = 5,
): readonly BrokerMirrorPair[] {
  if (snapshot === null) return [];
  const sells = snapshot.sells.slice(0, limit);
  const buys = snapshot.buys.slice(0, limit);
  const rowCount = Math.max(sells.length, buys.length);
  if (rowCount === 0) return [];

  let maxQty = 1;
  for (const item of sells) if (item.qty > maxQty) maxQty = item.qty;
  for (const item of buys) if (item.qty > maxQty) maxQty = item.qty;

  const pairs: BrokerMirrorPair[] = [];
  for (let i = 0; i < rowCount; i += 1) {
    const sell = sells[i] ?? null;
    const buy = buys[i] ?? null;
    pairs.push({
      rank: i + 1,
      sell,
      buy,
      sellPct: sell === null ? 0 : Math.round((sell.qty / maxQty) * 100),
      buyPct: buy === null ? 0 : Math.round((buy.qty / maxQty) * 100),
    });
  }
  return pairs;
}

export interface ForeignStreak {
  readonly direction: "buy" | "sell";
  readonly days: number;
}

export function computeForeignConsecutiveDays(rowsDesc: readonly InvestorDay[]): ForeignStreak | null {
  const first = rowsDesc[0];
  if (first === undefined || first.foreign === 0) return null;
  const positive = first.foreign > 0;
  let days = 0;
  for (const row of rowsDesc) {
    if (positive ? row.foreign > 0 : row.foreign < 0) days += 1;
    else break;
  }
  return { direction: positive ? "buy" : "sell", days };
}

export interface BrokerTransferEstimate {
  readonly src: string;
  readonly dst: string;
  readonly qty: number;
}

export function pickPrimaryTransferEstimate(
  snapshots: readonly FeedBrokers[],
  gapBefore: readonly boolean[],
  bars: readonly Bar[],
): BrokerTransferEstimate | null {
  const steps = buildTransferSteps(snapshots, gapBefore, bars);
  const first = steps[0];
  const last = steps.at(-1);
  if (first === undefined || last === undefined) return null;
  const summary = computeTransfer(steps, { from: first.t, to: last.t }, "net");
  const primary = summary.edges.find((edge) => !edge.isOther);
  if (primary === undefined) return null;
  return { src: primary.src, dst: primary.dst, qty: primary.qty };
}

export function computeBrokerForeignNet(grid: BrokerGrid): number | null {
  const tracks = brokerTracks(grid);
  return foreignSum(tracks, null);
}
