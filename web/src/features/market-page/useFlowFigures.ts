import { useMemo } from "react";
import type { Market } from "../../api/generated/Market";
import { useMarketFlow, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import {
  intradayFigures,
  latestIntradayAt,
  NO_FIGURES,
  periodDetailCoverage,
  periodFigures,
  type DetailCoverage,
  type FlowFigures,
} from "./flowFigures";
import type { FlowPeriod } from "./flowPeriod";

export interface FlowSummary {
  readonly figures: FlowFigures | null;
  readonly detailCoverage: DetailCoverage | null;
  readonly latestAt: number | null;
  readonly receivedDays: number | null;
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
    if (today) {
      return {
        figures: points === undefined ? null : intradayFigures(points, market),
        detailCoverage: null,
        latestAt: points === undefined ? null : latestIntradayAt(points),
        receivedDays: null,
      };
    }
    if (investors === undefined) return { figures: null, detailCoverage: null, latestAt: null, receivedDays: null };
    if (investors.status !== "ok") return { figures: NO_FIGURES, detailCoverage: null, latestAt: null, receivedDays: null };
    return {
      figures: periodFigures(investors.value, program?.status === "ok" ? program.value : null),
      detailCoverage: periodDetailCoverage(investors.value, period),
      latestAt: null,
      receivedDays: investors.value.length,
    };
  }, [today, period, points, investors, program, market]);
}
