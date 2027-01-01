import type { Market } from "../../api/generated/Market";
import type { MarketNetLeaders } from "../../api/generated/MarketNetLeaders";
import type { NetLeaderInvestor } from "../../api/generated/NetLeaderInvestor";
import type { NetLeaderPeriod } from "../../api/generated/NetLeaderPeriod";
import type { MarketSession } from "../../lib/marketSession";
import type { PillOption } from "./MarketSection";

export const NET_LEADERS_WAITING_TITLE = "장중 잠정 집계를 기다리는 중입니다";

export const emptyLeadersNote = (amountEok: number | null): string =>
  Math.round(amountEok ?? 0) === 0 ? "종목이 없습니다" : "종목별 자료가 아직 없습니다";

export const NET_LEADER_INVESTORS: readonly PillOption<NetLeaderInvestor>[] = [
  { value: "foreign", label: "외국인" },
  { value: "institution", label: "기관 전체" },
  { value: "financialInvestment", label: "금융투자" },
  { value: "investmentTrust", label: "투신" },
  { value: "privateFund", label: "사모펀드" },
  { value: "pensionFund", label: "연기금등" },
  { value: "insurance", label: "보험" },
  { value: "bank", label: "은행" },
  { value: "otherFinancial", label: "기타금융" },
  { value: "state", label: "국가" },
];

export const NET_LEADER_PERIODS = [
  { value: "1", label: "1일" },
  { value: "3", label: "3일" },
  { value: "5", label: "5일" },
  { value: "10", label: "10일" },
  { value: "20", label: "20일" },
] as const satisfies readonly PillOption<NetLeaderPeriod>[];

export function isNetLeadersWaiting(card: MarketNetLeaders, session: MarketSession): boolean {
  if (card.period !== "1") return false;
  if (session !== "regular" && session !== "closingAuction") return false;
  return (
    card.kospi.netBuy.length === 0 &&
    card.kospi.netSell.length === 0 &&
    card.kosdaq.netBuy.length === 0 &&
    card.kosdaq.netSell.length === 0
  );
}

export const investorLabel = (investor: NetLeaderInvestor): string => NET_LEADER_INVESTORS.find((entry) => entry.value === investor)?.label ?? "";

const SHOWN_ROWS = 5;

export interface LeaderRow {
  readonly code: string;
  readonly name: string;
  readonly netEok: number;
  readonly changeRate: number | null;
}

export interface LeaderSides {
  readonly bought: readonly LeaderRow[];
  readonly sold: readonly LeaderRow[];
}

const strongest = (rows: readonly LeaderRow[]): LeaderRow[] => rows.toSorted((a, b) => Math.abs(b.netEok) - Math.abs(a.netEok)).slice(0, SHOWN_ROWS);

export const leaderSides = (card: MarketNetLeaders, market: Market): LeaderSides => ({
  bought: strongest(card[market].netBuy),
  sold: strongest(card[market].netSell),
});
