import type { Market } from "../api/generated/Market";
import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { SymbolKind } from "../api/generated/SymbolKind";

export const isIndexCode = (code: SymbolCode) => code.startsWith("IDX:");
export const STOCK_CODE_PATTERN = /^[0-9A-Z]{6}$/;
export const isStockCode = (value: unknown): value is SymbolCode => typeof value === "string" && STOCK_CODE_PATTERN.test(value);

export const MARKET_LABEL: Record<Market, string> = { kospi: "코스피", kosdaq: "코스닥" };
export const KIND_LABEL: Record<SymbolKind, string> = {
  index: "지수",
  common: "주식",
  preferred: "우선주",
  etf: "ETF",
  reit: "리츠",
  etn: "ETN",
  infrastructure: "인프라",
  mutualFund: "뮤추얼펀드",
};

export const isEtfOrEtn = (kind: SymbolKind): boolean => kind === "etf" || kind === "etn";

/** 이름 옆에 붙는 보조 글자: 주식은 코드, 지수는 `지수`. */
export function symbolSub(code: SymbolCode, info: SymbolInfo | undefined): string {
  return info?.kind === "index" || isIndexCode(code) ? KIND_LABEL.index : code;
}

export const PERIODS = ["1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m", "D", "W", "M", "Q", "Y"] as const satisfies readonly Period[];
// 계약에 봉 주기가 늘면 여기서 타입 오류가 난다.
const _allPeriodsListed: Exclude<Period, (typeof PERIODS)[number]> extends never ? true : never = true;
void _allPeriodsListed;
export const isPeriod = (p: string): p is Period => (PERIODS as readonly string[]).includes(p);

export type MinutePeriod = Extract<Period, `${number}m`>;
export type CalendarPeriod = Exclude<Period, MinutePeriod>;
export const isMinutePeriod = (p: string): p is MinutePeriod => isPeriod(p) && p.endsWith("m");
export const MINUTE_PERIODS: readonly MinutePeriod[] = PERIODS.filter(isMinutePeriod);
export const CALENDAR_PERIODS: readonly CalendarPeriod[] = PERIODS.filter((p): p is CalendarPeriod => !isMinutePeriod(p));

export const MINUTE_PERIOD_MINUTES: Readonly<Record<MinutePeriod, number>> = {
  "1m": 1,
  "3m": 3,
  "5m": 5,
  "10m": 10,
  "15m": 15,
  "30m": 30,
  "60m": 60,
  "120m": 120,
  "240m": 240,
};

export const minutePeriodMinutes = (period: Period): number | null =>
  isMinutePeriod(period) ? MINUTE_PERIOD_MINUTES[period] : null;

export const PERIOD_LABEL: Record<Period, string> = {
  "1m": "1분",
  "3m": "3분",
  "5m": "5분",
  "10m": "10분",
  "15m": "15분",
  "30m": "30분",
  "60m": "60분",
  "120m": "120분",
  "240m": "240분",
  D: "일",
  W: "주",
  M: "월",
  Q: "분기",
  Y: "년",
};

export const periodBarLabel = (period: Period): string => (period === "Y" ? "연봉" : `${PERIOD_LABEL[period]}봉`);
