import { useFuturesBoundarySeconds } from "../../api/serverClock";
import { useMarketIntraday } from "../../session/marketOverview";
import { useTradingCalendar } from "../../stores/tradingCalendar";
import { useOverviewOn } from "../status/marketFeed";
import {
  FUTURES_DISPLAY_STATUS_LABEL,
  futuresFlowStatusAt,
  futuresNightStatusAt,
  isWaitingForNightAt,
  resolveActiveFuturesSession,
  type FuturesDisplayStatus,
  type FuturesFlowStatus,
} from "./futuresModel";
import { effectiveFuturesSession, type TopSelection } from "./topSelection";

export function useFuturesIntraday(enabled: boolean, trackStatus = enabled) {
  const intradayOn = useOverviewOn("intradayFlow");
  const intraday = useMarketIntraday("kospi", { enabled: enabled && intradayOn }).data;
  const calendar = useTradingCalendar();
  const snapshotDay = intraday?.snapshotDay;
  const nowSec = useFuturesBoundarySeconds(trackStatus);
  const autoSession = resolveActiveFuturesSession(intraday);
  const dayStatus: FuturesFlowStatus =
    autoSession.kind === "night" ? "confirmed" : futuresFlowStatusAt(nowSec, snapshotDay);
  const nightStatus: "night" | "nightClosed" =
    intraday?.futuresNight !== undefined && autoSession.kind === "night"
      ? futuresNightStatusAt(nowSec, intraday.futuresNight)
      : "nightClosed";
  const waitingForNight = isWaitingForNightAt(nowSec, intraday, autoSession, calendar);
  return {
    intraday,
    intradayOn,
    nowSec,
    dayStatus,
    nightStatus,
    autoSession,
    waitingForNight,
    snapshotDay,
  };
}

export function useViewedFuturesSession(selection: TopSelection, enabled: boolean, trackStatus = enabled) {
  const futures = useFuturesIntraday(enabled, trackStatus);
  const viewedSession = effectiveFuturesSession(selection.futuresSessionOverride, futures.autoSession);
  return {
    ...futures,
    viewedSession,
    isNightView: viewedSession === "night",
  };
}

export function FuturesStatusTag({ status }: { status: FuturesDisplayStatus }) {
  return (
    <span className="mk-futures-tag" data-futures-status={status}>
      {FUTURES_DISPLAY_STATUS_LABEL[status]}
    </span>
  );
}
