import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import type { FinderSort, FundKind } from "./desktopUrl";
import { changedHoldings, type FundActivity } from "./stockMoves";

export type MissingFigures = { readonly state: "pending" } | { readonly state: "failed"; readonly retry: () => void } | { readonly state: "too-few-days" };
export type Figures<T> = MissingFigures | { readonly state: "ready"; readonly byFund: ReadonlyMap<string, T> };

export interface FundFigures {
  readonly activity: Figures<FundActivity>;
  readonly activityDays: number;
  readonly marketCapWon: Figures<number>;
}

export const MISSING_TEXT: Readonly<Record<MissingFigures["state"], string>> = { pending: "불러오는 중", failed: "받지 못함", "too-few-days": "자료 없음" };

const byName = (a: EtfFundSummary, b: EtfFundSummary): number => a.name.localeCompare(b.name, "ko");

export const ofKind = (funds: readonly EtfFundSummary[], kind: FundKind): EtfFundSummary[] => funds.filter((fund) => kind === "all" || fund.style === kind);

export function searchFunds(funds: readonly EtfFundSummary[], query: string): EtfFundSummary[] {
  const wanted = query.trim().toLowerCase();
  return wanted === "" ? [...funds] : funds.filter((fund) => `${fund.name}\n${fund.issuer}\n${fund.code}`.toLowerCase().includes(wanted));
}

export function sortFoundFunds(funds: readonly EtfFundSummary[], sort: FinderSort, { activity, marketCapWon }: FundFigures): EtfFundSummary[] {
  const valueOf = (fund: EtfFundSummary): number | null => {
    if (sort === "activity") return activity.state === "ready" ? changedHoldings(activity.byFund.get(fund.code)) : null;
    if (sort === "flow_in") return fund.netFlow5dWon;
    if (sort === "flow_out") return fund.netFlow5dWon === null ? null : -fund.netFlow5dWon;
    if (sort === "cap") return marketCapWon.state === "ready" ? (marketCapWon.byFund.get(fund.code) ?? null) : null;
    return null;
  };
  const largestFirst = (a: number | null, b: number | null): number => {
    if (a === null || b === null) return Number(a === null) - Number(b === null);
    return b - a;
  };
  const pickersFirst = (a: EtfFundSummary, b: EtfFundSummary): number => (sort === "activity" ? Number(b.picksStocks) - Number(a.picksStocks) : 0);
  return funds.toSorted((a, b) => pickersFirst(a, b) || largestFirst(valueOf(a), valueOf(b)) || byName(a, b));
}
