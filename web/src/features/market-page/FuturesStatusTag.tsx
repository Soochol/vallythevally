import { useFuturesBoundarySeconds } from "../../api/serverClock";
import { useServerCalendarStore, useServerModeStore } from "../../api/serverMode";
import { useMarketIntraday } from "../../session/marketOverview";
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

export function useFuturesIntraday(enabled: boolean, trackStatus = enabled) {
  const intradayOn = useOverviewOn("intradayFlow");
  const intraday = useMarketIntraday("kospi", { enabled: enabled && intradayOn }).data;
  const closedDays = useServerCalendarStore((state) => state.closedDays);
  const openOverrides = useServerCalendarStore((state) => state.openOverrides);
  const marketClosedToday = useServerModeStore((state) => state.marketClosedToday);
  const snapshotDay = intraday?.snapshotDay;
  const nowSec = useFuturesBoundarySeconds(trackStatus);
  const autoSession = resolveActiveFuturesSession(intraday);
  const dayStatus: FuturesFlowStatus =
    autoSession.kind === "night" ? "confirmed" : futuresFlowStatusAt(nowSec, snapshotDay);
  const nightStatus: "night" | "nightClosed" =
    intraday?.futuresNight === undefined
      ? "nightClosed"
      : autoSession.kind === "day"
        ? "nightClosed"
        : futuresNightStatusAt(nowSec, intraday.futuresNight);
  const waitingForNight = isWaitingForNightAt(nowSec, intraday, autoSession, {
    closedDays,
    openOverrides,
    marketClosedToday,
  });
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

export function FuturesStatusTag({ status }: { status: FuturesDisplayStatus }) {
  return (
    <span className="mk-futures-tag" data-futures-status={status}>
      {FUTURES_DISPLAY_STATUS_LABEL[status]}
    </span>
  );
}
