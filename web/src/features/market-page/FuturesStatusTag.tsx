import { useFuturesBoundarySeconds } from "../../api/serverClock";
import { useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { FUTURES_FLOW_STATUS_LABEL, futuresFlowStatusAt, type FuturesFlowStatus } from "./futuresModel";

export function useFuturesIntraday(enabled: boolean, trackStatus = enabled) {
  const intradayOn = useOverviewOn("intradayFlow");
  const intraday = useMarketIntraday("kospi", { enabled: enabled && intradayOn }).data;
  const snapshotDay = intraday?.snapshotDay;
  const nowSec = useFuturesBoundarySeconds(trackStatus && snapshotDay === undefined);
  const status = futuresFlowStatusAt(nowSec, snapshotDay);
  return { intraday, intradayOn, status, snapshotDay };
}

export function FuturesStatusTag({ status }: { status: FuturesFlowStatus }) {
  return (
    <span className="mk-futures-tag" data-futures-status={status}>
      {FUTURES_FLOW_STATUS_LABEL[status]}
    </span>
  );
}
