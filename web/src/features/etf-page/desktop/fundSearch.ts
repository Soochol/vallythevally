import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import type { FinderSort, FundKind } from "./desktopUrl";
import { changedHoldings, type FundActivity } from "./stockMoves";

export interface FundFigures {
  readonly activity: ReadonlyMap<string, FundActivity>;
  readonly marketCapWon: ReadonlyMap<string, number>;
}

const byName = (a: EtfFundSummary, b: EtfFundSummary): number => a.name.localeCompare(b.name, "ko");

export const ofKind = (funds: readonly EtfFundSummary[], kind: FundKind): EtfFundSummary[] => funds.filter((fund) => kind === "all" || fund.style === kind);

export function searchFunds(funds: readonly EtfFundSummary[], query: string): EtfFundSummary[] {
  const wanted = query.trim().toLowerCase();
  return wanted === "" ? [...funds] : funds.filter((fund) => `${fund.name}\n${fund.issuer}\n${fund.code}`.toLowerCase().includes(wanted));
}

export function sortFoundFunds(funds: readonly EtfFundSummary[], sort: FinderSort, { activity, marketCapWon }: FundFigures): EtfFundSummary[] {
  const valueOf = (fund: EtfFundSummary): number => {
    if (sort === "activity") return changedHoldings(activity.get(fund.code));
    if (sort === "flow_in") return fund.netFlow5dWon ?? 0;
    if (sort === "flow_out") return -(fund.netFlow5dWon ?? 0);
    if (sort === "cap") return marketCapWon.get(fund.code) ?? 0;
    return 0;
  };
  return funds.toSorted((a, b) => valueOf(b) - valueOf(a) || byName(a, b));
}
