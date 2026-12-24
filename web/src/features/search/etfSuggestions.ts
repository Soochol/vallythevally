import { useQuery } from "@tanstack/react-query";
import { etfFundsQuery } from "../../api/etf";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { useSymbolInfosQuery } from "../../api/queries";

const SUGGESTED_ETF_COUNT = 20;

export function largestEtfCodes(funds: readonly EtfFundSummary[]): readonly string[] {
  return [...funds]
    .sort((a, b) => (b.latestAumWon ?? 0) - (a.latestAumWon ?? 0))
    .slice(0, SUGGESTED_ETF_COUNT)
    .map(({ code }) => code);
}

export function useEtfSuggestions(enabled: boolean) {
  const funds = useQuery({ ...etfFundsQuery, enabled });
  const infos = useSymbolInfosQuery(enabled && funds.data ? largestEtfCodes(funds.data.funds) : [], { enabled });
  return { infos: infos.data, isPending: enabled && (funds.isPending || infos.isPending) };
}
