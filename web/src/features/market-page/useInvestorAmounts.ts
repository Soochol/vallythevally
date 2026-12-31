import { useMemo } from "react";
import type { Market } from "../../api/generated/Market";
import type { NetLeaderInvestor } from "../../api/generated/NetLeaderInvestor";
import type { NetLeaderPeriod } from "../../api/generated/NetLeaderPeriod";
import { useMarketFlow } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { type FlowFigures, periodFigures } from "./flowFigures";
import { useFlowFigures } from "./useFlowFigures";

export type AmountOf = (investor: NetLeaderInvestor) => number | null;

function useRecentFigures(market: Market, period: NetLeaderPeriod, enabled: boolean): FlowFigures | null {
  const flowOn = useOverviewOn("flow");
  const oneDay = period === "1";
  const today = useFlowFigures(market, "today", enabled && oneDay).figures;
  const flow = useMarketFlow(market, "20", { enabled: enabled && flowOn && !oneDay });
  const investors = flow.data?.context.market === market ? flow.data.investors : undefined;
  const recent = useMemo(() => {
    const days = Number(period);
    return investors?.status !== "ok" || investors.value.length < days ? null : periodFigures(investors.value.slice(-days), null);
  }, [investors, period]);
  return oneDay ? today : recent;
}

export function useInvestorAmounts(period: NetLeaderPeriod, enabled: boolean): Readonly<Record<Market, AmountOf>> & { readonly both: AmountOf } {
  const kospiFigures = useRecentFigures("kospi", period, enabled);
  const kosdaqFigures = useRecentFigures("kosdaq", period, enabled);
  const kospi: AmountOf = (investor) => kospiFigures?.[investor] ?? null;
  const kosdaq: AmountOf = (investor) => kosdaqFigures?.[investor] ?? null;
  const both: AmountOf = (investor) => {
    const [first, second] = [kospi(investor), kosdaq(investor)];
    return first === null || second === null ? null : first + second;
  };
  return { kospi, kosdaq, both };
}
