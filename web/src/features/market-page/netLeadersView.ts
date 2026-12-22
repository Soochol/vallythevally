import type { MarketNetLeaders } from "../../api/generated/MarketNetLeaders";
import type { RankingInvestor } from "../../api/generated/RankingInvestor";
import type { MarketSession } from "../../lib/marketSession";
import type { PillOption } from "./MarketSection";

export const NET_LEADERS_WAITING_TITLE = "장중 잠정 집계를 기다리는 중입니다";

export const NET_LEADER_INVESTORS: readonly PillOption<RankingInvestor>[] = [
  { value: "foreign", label: "외국인" },
  { value: "institution", label: "기관계" },
  { value: "financialInvestment", label: "금융투자" },
  { value: "investmentTrust", label: "투신" },
  { value: "pensionFund", label: "연기금등" },
  { value: "insurance", label: "보험" },
  { value: "bank", label: "은행" },
  { value: "otherFinancial", label: "기타금융" },
  { value: "state", label: "국가" },
];

export function isNetLeadersWaiting(card: MarketNetLeaders, session: MarketSession): boolean {
  if (session !== "regular" && session !== "closingAuction") return false;
  return (
    card.kospi.netBuy.length === 0 &&
    card.kospi.netSell.length === 0 &&
    card.kosdaq.netBuy.length === 0 &&
    card.kosdaq.netSell.length === 0
  );
}
