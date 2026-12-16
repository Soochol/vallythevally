import type { BarFillCluster } from "../journal-page/journalChartOverlay";
import { parseTimeToSeconds } from "../../journal/timeOfDay";
import { dayShortLabel, formatMinutes } from "../journal-page/journalEngine";
import type { JournalBar, JournalFill, JournalTf } from "../journal-page/journalTypes";

export interface PickedFillsSheetModel {
  readonly barIdx: number;
  readonly barLabel: string;
  readonly summaryLabel: string;
  readonly buyCount: number;
  readonly sellCount: number;
  readonly fills: readonly JournalFill[];
  readonly totalQty: number;
  readonly totalAmount: number;
  readonly avgPrice: number;
}

export function formatPickedBarLabel(bar: JournalBar | null, fallbackFill: JournalFill, tf: JournalTf): string {
  if (bar !== null) {
    return tf === "D" ? `${dayShortLabel(bar.day)} 봉` : `${formatMinutes(bar.minutes)} 봉`;
  }
  return tf === "D" ? `${dayShortLabel(fallbackFill.day)} 봉` : `${formatMinutes(fallbackFill.minutes)} 봉`;
}

export function buildPickedFillsSheet(
  clusters: readonly BarFillCluster[],
  bar: JournalBar | null,
  tf: JournalTf,
): PickedFillsSheetModel | null {
  if (clusters.length === 0) return null;

  let buyCount = 0;
  let sellCount = 0;
  const allFills: JournalFill[] = [];
  for (const cluster of clusters) {
    if (cluster.side === "buy") buyCount += cluster.count;
    else sellCount += cluster.count;
    for (const fill of cluster.fills) {
      allFills.push(fill);
    }
  }
  if (allFills.length === 0) return null;

  allFills.sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? -1 : 1;
    const secDiff = parseTimeToSeconds(a.timeLabel) - parseTimeToSeconds(b.timeLabel);
    if (secDiff !== 0) return secDiff;
    return a.orderNo.localeCompare(b.orderNo);
  });

  let totalQty = 0;
  let totalAmount = 0;
  for (const fill of allFills) {
    totalQty += fill.qty;
    totalAmount += fill.price * fill.qty;
  }

  const parts: string[] = [];
  if (buyCount > 0) parts.push(`매수 ${buyCount}건`);
  if (sellCount > 0) parts.push(`매도 ${sellCount}건`);

  return {
    barIdx: clusters[0]!.barIdx,
    barLabel: formatPickedBarLabel(bar, allFills[0]!, tf),
    summaryLabel: parts.join(" · "),
    buyCount,
    sellCount,
    fills: allFills,
    totalQty,
    totalAmount,
    avgPrice: totalQty > 0 ? Math.round(totalAmount / totalQty) : allFills[0]!.price,
  };
}

export function isSameJournalFill(a: JournalFill | null, b: JournalFill | null): boolean {
  if (a === null || b === null) return false;
  return (
    a.orderNo === b.orderNo &&
    a.side === b.side &&
    a.day === b.day &&
    a.timeLabel === b.timeLabel &&
    a.price === b.price &&
    a.qty === b.qty
  );
}
