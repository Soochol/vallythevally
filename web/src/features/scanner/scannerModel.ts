import type { Ranking } from "../../api/generated/Ranking";
import type { RankingFigures } from "../../api/generated/RankingFigures";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { Venue } from "../../api/generated/Venue";
import { formatDecimal, formatEokAmount, formatPercent, formatPrice, formatVolume } from "../../lib/format";
import { withSign } from "../market-window/format";

export type ScannerSignal = "VOL" | "GAIN" | "PROG";
export type SignalFilter = "ALL" | ScannerSignal;
export type ScannerSortKey = "strength" | "rate" | "scale";
export type SortDirection = "desc" | "asc";

export interface ScannerFilterOption {
  readonly id: SignalFilter;
  readonly label: string;
}

export const SCANNER_FILTERS: readonly ScannerFilterOption[] = [
  { id: "ALL", label: "전체" },
  { id: "VOL", label: "거래급증" },
  { id: "GAIN", label: "상승률" },
  { id: "PROG", label: "프로그램" },
];

export interface ScannerScale {
  readonly label: "거래량" | "거래대금" | "순매수";
  readonly text: string;
  readonly value: number;
}

export interface ScannerEvent {
  readonly code: string;
  readonly name: string;
  readonly listed: boolean;
  readonly price: number | null;
  readonly changeRate: number | null;
  readonly scale: ScannerScale;
  readonly signal: ScannerSignal;
  readonly signalLabel: string;
  readonly detail: string;
  readonly strength: number | null;
}

const DEFAULT_EXCLUDES = { etfEtn: false, preferred: false } as const;

export function scannerRankings(venue: Venue): Readonly<Record<ScannerSignal, Ranking>> {
  return {
    VOL: {
      kind: "volumeSurge",
      market: "all",
      venue,
      baseline: "previousDay",
      sort: "surgeRate",
      excludes: DEFAULT_EXCLUDES,
      excludeManaged: false,
    },
    GAIN: {
      kind: "gainers",
      market: "all",
      venue,
      includeLimit: true,
      minTradeAmount: "any",
      excludes: DEFAULT_EXCLUDES,
      excludeManaged: false,
    },
    PROG: {
      kind: "program",
      market: "kospi",
      venue,
      direction: "netBuy",
      excludes: DEFAULT_EXCLUDES,
    },
  };
}

export function formatScannerScale(figures: RankingFigures): ScannerScale | null {
  switch (figures.kind) {
    case "tradeAmount":
      return {
        label: "거래대금",
        text: formatEokAmount(figures.tradeAmount),
        value: figures.tradeAmount,
      };
    case "netAmounts":
      return {
        label: "순매수",
        text: formatEokAmount(figures.net, { signed: true }),
        value: figures.net,
      };
    case "volumeSurge":
    case "movers":
    case "turnover":
    case "tradeVolume":
    case "creditRatio":
      return {
        label: "거래량",
        text: formatVolume(figures.volume),
        value: figures.volume,
      };
    default:
      return null;
  }
}

export function classifyRow(row: RankingRow): ScannerEvent | null {
  const { figures } = row;
  if (figures.kind === "volumeSurge") {
    return {
      code: row.code,
      name: row.name,
      listed: row.listed,
      price: row.price,
      changeRate: row.changeRate,
      scale: formatScannerScale(figures)!,
      signal: "VOL",
      signalLabel: "거래급증",
      detail: `급증률 ${formatDecimal(figures.surgeRate)}%`,
      strength: figures.surgeRate,
    };
  }
  if (figures.kind === "movers") {
    return {
      code: row.code,
      name: row.name,
      listed: row.listed,
      price: row.price,
      changeRate: row.changeRate,
      scale: formatScannerScale(figures)!,
      signal: "GAIN",
      signalLabel: "상승률",
      detail: `전일대비 ${withSign(figures.priceChange, formatPrice(Math.abs(figures.priceChange), false))}`,
      strength: row.changeRate,
    };
  }
  if (figures.kind === "netAmounts") {
    return {
      code: row.code,
      name: row.name,
      listed: row.listed,
      price: row.price,
      changeRate: row.changeRate,
      scale: formatScannerScale(figures)!,
      signal: "PROG",
      signalLabel: "프로그램",
      detail: `순매수 ${formatEokAmount(figures.net, { signed: true })}`,
      strength: figures.net,
    };
  }
  return null;
}

export function mergeScannerEvents(batches: readonly (readonly RankingRow[])[]): ScannerEvent[] {
  const seen = new Set<string>();
  const events: ScannerEvent[] = [];
  for (const rows of batches) {
    for (const row of rows) {
      if (seen.has(row.code)) continue;
      const event = classifyRow(row);
      if (event === null) continue;
      seen.add(row.code);
      events.push(event);
    }
  }
  return events;
}

function compareNullable(a: number | null, b: number | null, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === "desc" ? b - a : a - b;
}

export function sortScannerEvents(
  events: readonly ScannerEvent[],
  sort: ScannerSortKey,
  direction: SortDirection = "desc",
): ScannerEvent[] {
  return [...events].sort((a, b) => {
    if (sort === "rate") return compareNullable(a.changeRate, b.changeRate, direction);
    if (sort === "scale") return compareNullable(a.scale.value, b.scale.value, direction);
    return compareNullable(a.strength, b.strength, direction);
  });
}

export function formatScannerPrice(price: number | null): string {
  return price === null ? "—" : formatPrice(price, false);
}

export function formatScannerRate(changeRate: number | null): string {
  return changeRate === null ? "—" : formatPercent(changeRate);
}
