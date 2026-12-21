import { useMemo } from "react";
import type { Market } from "../../api/generated/Market";
import { useMarketFlow, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { intradayFigures, NO_FIGURES, periodDetailCoverage, periodFigures, type DetailCoverage, type FlowFigures } from "./flowFigures";
import type { FlowPeriod } from "./flowPeriod";

export interface FlowSummary {
  readonly figures: FlowFigures | null;
  readonly detailCoverage: DetailCoverage | null;
}

export function useFlowFigures(market: Market, period: FlowPeriod, enabled: boolean): FlowSummary {
  const today = period === "today";
  const intradayOn = useOverviewOn("intradayFlow");
  const flowOn = useOverviewOn("flow");
  const intraday = useMarketIntraday(market, { enabled: enabled && intradayOn && today });
  const flow = useMarketFlow(market, today ? "20" : period, { enabled: enabled && flowOn && !today });
  const points = intraday.data?.context.market === market ? intraday.data.points : undefined;
  const periodCard = !today && flow.data?.period === period && flow.data.context.market === market ? flow.data : undefined;
  const investors = periodCard?.investors;
  const program = periodCard?.program;
  return useMemo(() => {
    if (today) return { figures: points === undefined ? null : intradayFigures(points, market), detailCoverage: null };
    if (investors === undefined) return { figures: null, detailCoverage: null };
    if (investors.status !== "ok") return { figures: NO_FIGURES, detailCoverage: null };
    return {
      figures: periodFigures(investors.value, program?.status === "ok" ? program.value : null),
      detailCoverage: periodDetailCoverage(investors.value, period),
    };
  }, [today, period, points, investors, program, market]);
}
