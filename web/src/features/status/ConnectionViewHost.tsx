import { useLayoutEffect } from "react";
import { useKiwoomLinkStore, useSourceBroker } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { useBrowserOffline, useConnectionMoments, useSecondsSince } from "../session-moments/useConnectionMoments";
import { type ConnectionView, connectionView } from "./connectionView";
import { sameConnectionView, useConnectionViewStore } from "./connectionViewStore";
import { countsDownSeconds } from "./linkAction";
import { useMarketClosedToday } from "./marketClosed";
import { useServerTime } from "./useServerTime";

function useComputedConnectionView(): ConnectionView {
  const connection = useRealtimeStore((s) => s.connection);
  const link = useKiwoomLinkStore((s) => s.status);
  const offline = useBrowserOffline();
  const serverDownSeconds = useSecondsSince(connection.socket !== "open");
  const now = useServerTime(countsDownSeconds(link) ? "second" : "minute");
  const marketClosedToday = useMarketClosedToday(now);
  const base = connectionView(connection, now, link, useSourceBroker(), { offline, serverDownSeconds, marketClosedToday });
  return useConnectionMoments(base);
}

export function ConnectionViewHost() {
  const view = useComputedConnectionView();
  useLayoutEffect(() => {
    if (!sameConnectionView(useConnectionViewStore.getState().view, view)) useConnectionViewStore.setState({ view });
  }, [view]);
  return null;
}
