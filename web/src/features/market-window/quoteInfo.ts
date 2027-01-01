import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { SymbolDaySummary } from "../../api/generated/SymbolDaySummary";
import type { ViDirection } from "../../api/generated/ViDirection";
import { direction, formatDecimal, formatPercent, formatPrice, formatVolume } from "../../lib/format";
import type { LadderRow } from "./ladder";

export type InfoKey =
  | "open"
  | "high"
  | "low"
  | "average"
  | "base"
  | "upper"
  | "lower"
  | "cap"
  | "float"
  | "yearRange";

export const DAY_PRICE_KEYS: readonly InfoKey[] = ["open", "high", "low", "average"];
export const LIMIT_PRICE_KEYS: readonly InfoKey[] = ["upper", "lower"];
const FLIP_BUNDLES: readonly (readonly InfoKey[])[] = [DAY_PRICE_KEYS, LIMIT_PRICE_KEYS];

export function toggleInfoKey(flipped: ReadonlySet<InfoKey>, key: InfoKey): ReadonlySet<InfoKey> {
  const next = new Set(flipped);
  const targets = FLIP_BUNDLES.find((bundle) => bundle.includes(key)) ?? [key];
  const remove = flipped.has(key);
  for (const target of targets) {
    if (remove) next.delete(target);
    else next.add(target);
  }
  return next;
}

export interface QuoteInfo {
  readonly label: string;
  readonly value: string;
  readonly tone: "up" | "down" | "warning" | null;
  readonly rate?: string;
}

export interface InfoLine {
  readonly kind: "item";
  readonly key?: InfoKey;
  readonly flipped?: true;
  readonly item: QuoteInfo;
}

export type InfoPage = 0 | 1;
export const INFO_PAGES: readonly InfoPage[] = [0, 1];
export const INFO_PAGE_LABEL: Readonly<Record<InfoPage, string>> = { 0: "시세", 1: "종목" };
export const otherInfoPage = (page: InfoPage): InfoPage => (page === 0 ? 1 : 0);

export type QuoteFundamentals =
  Pick<Fundamentals, "upperLimit" | "lowerLimit" | "marketCap">
  & Partial<Pick<Fundamentals, "listedShares" | "floatingShares" | "floatingRate" | "high52w" | "low52w" | "foreignExhaustionRate" | "creditRate">>;

export interface ViInfo {
  readonly up: number | null;
  readonly down: number | null;
  readonly triggered: { readonly direction: ViDirection; readonly price: number | null } | null;
}

export interface QuoteInfoInput {
  readonly price: number | null;
  readonly previousClose: number | null;
  readonly summary: Pick<SymbolDaySummary, "open" | "high" | "low" | "volume" | "tradeValueWon"> | null;
  readonly fundamentals: QuoteFundamentals | null;
  readonly sameTimeRatio?: number | null;
  readonly vi?: ViInfo | null;
  readonly krxClose?: number | null;
}

const orDash = (value: number | null | undefined, format: (value: number) => string): string => (value == null ? "—" : format(value));
const won = (price: number): string => formatPrice(price, false);
const decimalPercent = (value: number): string => `${formatDecimal(value)}%`;
const plainPercent = (value: number): string => `${value.toLocaleString("ko-KR")}%`;
const shares = (value: number): string => `${formatVolume(value)}주`;
const positiveBase = (value: number | null | undefined): number | null => (value != null && value > 0 ? value : null);
const rateOf = (value: number | null | undefined, ref: number | null): number | null => (value == null || ref === null ? null : ((value - ref) / ref) * 100);
const rateTone = (rate: number | null): "up" | "down" | null => {
  if (rate === null) return null;
  const side = direction(rate);
  return side === "flat" ? null : side;
};

const WON_PER_MAN = 1e4;
const WON_PER_EOK = 1e8;
const WON_PER_JO = 1e12;
const grouped = (value: number): string => Math.floor(value).toLocaleString("ko-KR");

export function formatKoreanWon(amount: number): string {
  if (amount >= WON_PER_JO) {
    const eok = Math.floor((amount % WON_PER_JO) / WON_PER_EOK);
    return eok === 0 ? `${grouped(amount / WON_PER_JO)}조` : `${grouped(amount / WON_PER_JO)}조 ${grouped(eok)}억`;
  }
  if (amount >= WON_PER_EOK) return `${grouped(amount / WON_PER_EOK)}억`;
  if (amount >= WON_PER_MAN) return `${grouped(amount / WON_PER_MAN)}만`;
  return `${grouped(amount)}원`;
}

const itemLine = (value: QuoteInfo, key?: InfoKey, flipped?: boolean): InfoLine => ({
  kind: "item",
  ...(key === undefined ? {} : { key }),
  ...(flipped ? { flipped: true as const } : {}),
  item: value,
});

export function quoteInfoItems(page: InfoPage, { price, previousClose, summary, fundamentals, sameTimeRatio, vi, krxClose }: QuoteInfoInput, flipped?: ReadonlySet<InfoKey>): InfoLine[] {
  const base = positiveBase(previousClose);
  const current = positiveBase(price);
  const isFlipped = (key: InfoKey): boolean => flipped?.has(key) ?? false;
  const against = (value: number | null | undefined): "up" | "down" | null => {
    if (value == null || base === null) return null;
    const side = direction(value - base);
    return side === "flat" ? null : side;
  };
  const priced = (key: InfoKey, label: string, value: number | null | undefined, on?: boolean): InfoLine =>
    itemLine({ label, value: orDash(value, won), tone: against(value) }, key, on);
  const withRate = (line: InfoLine, value: number | null | undefined): InfoLine => {
    const rate = rateOf(value, base);
    return rate === null ? line : { ...line, item: { ...line.item, rate: formatPercent(rate) } };
  };
  const plain = (key: InfoKey | undefined, label: string, value: string, on?: boolean): InfoLine =>
    itemLine({ label, value, tone: null }, key, on);
  const signedRate = (key: InfoKey, label: string, value: number | null | undefined, ref: number | null): InfoLine => {
    const rate = rateOf(value, ref);
    return itemLine({ label, value: orDash(rate, formatPercent), tone: rateTone(rate) }, key, true);
  };
  const priceOrRate = (key: InfoKey, label: string, flippedLabel: string, value: number | null | undefined, ref: number | null): InfoLine =>
    isFlipped(key) ? signedRate(key, flippedLabel, value, ref) : priced(key, label, value);
  if (page === 1) {
    const viLine = (side: ViDirection, label: string, triggeredLabel: string, computed: number | null): InfoLine => {
      const firing = vi?.triggered?.direction === side;
      const value = firing ? (vi.triggered?.price ?? computed) : computed;
      return itemLine({
        label: firing ? triggeredLabel : label,
        value: orDash(value, won),
        tone: value === null ? null : firing ? "warning" : against(value),
      });
    };
    const cap = isFlipped("cap")
      ? plain("cap", "상장주식", orDash(fundamentals?.listedShares, shares), true)
      : plain("cap", "시가총액", orDash(fundamentals?.marketCap, formatKoreanWon));
    return [
      priceOrRate("upper", "상한가", "상한까지", fundamentals?.upperLimit, current),
      priceOrRate("lower", "하한가", "하한까지", fundamentals?.lowerLimit, current),
      viLine("up", "상승VI", "상승VI 발동", vi?.up ?? null),
      viLine("down", "하락VI", "하락VI 발동", vi?.down ?? null),
      cap,
      isFlipped("float")
        ? plain("float", "유통주식", orDash(fundamentals?.floatingShares, shares), true)
        : plain("float", "유통비율", orDash(fundamentals?.floatingRate, plainPercent)),
      isFlipped("yearRange")
        ? priced("yearRange", "52주 최저", fundamentals?.low52w, true)
        : priced("yearRange", "52주 최고", fundamentals?.high52w),
      plain(undefined, "외국인", orDash(fundamentals?.foreignExhaustionRate, decimalPercent)),
      plain(undefined, "신용비율", orDash(fundamentals?.creditRate, decimalPercent)),
    ];
  }
  const average = summary?.tradeValueWon != null && summary.volume != null && summary.volume > 0 ? Math.round(summary.tradeValueWon / summary.volume) : null;
  const dayPrice = (key: InfoKey, label: string, value: number | null | undefined): InfoLine =>
    isFlipped(key) ? signedRate(key, label, value, base) : withRate(priced(key, label, value), value);
  const baseText = orDash(previousClose, won);
  const baseLine = krxClose == null
    ? plain(undefined, "기준가", baseText)
    : isFlipped("base")
      ? plain("base", "기준가", baseText, true)
      : withRate(priced("base", "KRX종가", krxClose), krxClose);
  const listed = positiveBase(fundamentals?.listedShares);
  const turnover = summary?.volume != null && listed !== null ? (summary.volume / listed) * 100 : null;
  return [
    dayPrice("open", "시가", summary?.open),
    dayPrice("high", "고가", summary?.high),
    dayPrice("low", "저가", summary?.low),
    dayPrice("average", "평균가", average),
    baseLine,
    plain(undefined, "거래량", orDash(summary?.volume, formatVolume)),
    plain(undefined, "동시간비", orDash(sameTimeRatio, decimalPercent)),
    plain(undefined, "거래대금", orDash(summary?.tradeValueWon, formatKoreanWon)),
    plain(undefined, "회전율", orDash(turnover, decimalPercent)),
  ];
}

const REPLAY_INFO_LABELS: readonly string[] = ["시가", "고가", "저가", "기준가"];

export interface ReplayInfoInput {
  readonly previousClose: number | null;
  readonly dayPrices: { readonly open: number | null; readonly high: number | null; readonly low: number | null };
}

export function replayInfoItems({ previousClose, dayPrices }: ReplayInfoInput, flipped?: ReadonlySet<InfoKey>): InfoLine[] {
  const summary = { ...dayPrices, volume: null, tradeValueWon: null };
  return quoteInfoItems(0, { price: null, previousClose, summary, fundamentals: null }, flipped).filter(
    (line) => REPLAY_INFO_LABELS.includes(line.item.label),
  );
}

export const INFO_CARD_ROWS = 10;
export function infoCardRows(rows: readonly LadderRow[]): number {
  const crossed = rows.slice(0, INFO_CARD_ROWS).findIndex((row) => row.bid != null);
  return crossed < 0 ? Math.min(INFO_CARD_ROWS, rows.length) : crossed;
}

export function placeInfoItems(rows: readonly LadderRow[], body: readonly InfoLine[]): readonly InfoLine[] {
  return body.slice(0, Math.max(0, infoCardRows(rows) - 1));
}
