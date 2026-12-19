import { useMemo } from "react";
import type { Market } from "../../api/generated/Market";
import { useMarketFlow, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { intradayFigures, NO_FIGURES, periodFigures, type FlowFigures } from "./flowFigures";
import type { FlowPeriod } from "./flowPeriod";

export function useFlowFigures(market: Market, period: FlowPeriod, enabled: boolean): FlowFigures | null {
  const today = period === "today";
  const intradayOn = useOverviewOn("intradayFlow");
  const flowOn = useOverviewOn("flow");
  const intraday = useMarketIntraday(market, { enabled: enabled && intradayOn && today });
  const flow = useMarketFlow(market, today ? "20" : period, { enabled: enabled && flowOn && !today });
  const points = intraday.data?.points;
  const investors = flow.data?.investors;
  const program = flow.data?.program;
  return useMemo(() => {
    if (today) return points === undefined ? null : intradayFigures(points, market);
    if (investors === undefined || investors.status !== "ok") return investors === undefined ? null : NO_FIGURES;
    return periodFigures(investors.value, program?.status === "ok" ? program.value : null);
  }, [today, points, investors, program, market]);
}
