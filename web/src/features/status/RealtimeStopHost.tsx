import { useEffect, useMemo, useRef } from "react";
import { useSymbolInfos } from "../../api/queries";
import { usePublicMode, useServerCalendarStore } from "../../api/serverMode";
import { isSymbolRegularClosed, tradingHoursForTime } from "../../lib/marketSession";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useMarketDayState, useServerMarketClosed } from "../../stores/marketClosed";
import { useRealtimeStore } from "../../stores/realtime";
import { confirmedStops, type HeldStop, holdStops, nextConfirmAt, NO_STOPS, stoppedNow, type StreamStopCause, useRealtimeStopsStore, WHOLE_LINK } from "../../stores/realtimeStops";
import { useDocumentVisible } from "../workspace/windowVisibility";
import { useServerTime } from "./useServerTime";

const NOTHING_STOPPED: ReadonlyMap<string, StreamStopCause> = new Map();

function useStoppedNow(): ReadonlyMap<string, StreamStopCause> {
  const streams = useRealtimeStopsStore((s) => s.streams);
  const limitedQuotes = useRealtimeStopsStore((s) => s.limitedQuotes);
  const presence = useKeyPresenceStore();
  const publicMode = usePublicMode();
  const linkDown = useRealtimeStore(({ connection }) => connection.socket !== "open" || connection.status.realtime === "reconnecting");
  const neverConnected = useRealtimeStore(({ connection }) => connection.socket === "open" && connection.status.realtime === "notConnected");
  const documentVisible = useDocumentVisible();
  const nowSec = useServerTime("minute");
  const closedToday = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const hours = tradingHoursForTime(nowSec, tradingHours);
  const { openNow } = useMarketDayState(nowSec);
  const watching = documentVisible && openNow && !neverConnected;
  const stopped = useMemo(
    () => (watching ? stoppedNow({ streams, limitedQuotes, presence, publicMode, linkDown }) : NOTHING_STOPPED),
    [watching, streams, limitedQuotes, presence, publicMode, linkDown],
  );
  const codes = useMemo(() => [...stopped.keys()].filter((key) => key !== WHOLE_LINK), [stopped]);
  const infos = useSymbolInfos(codes);
  return useMemo(() => {
    const closed = new Set(infos.filter((info) => isSymbolRegularClosed(info, nowSec, closedToday, hours)).map((info) => info.code));
    return closed.size === 0 ? stopped : new Map([...stopped].filter(([key]) => !closed.has(key)));
  }, [stopped, infos, nowSec, closedToday, hours]);
}

export function RealtimeStopHost() {
  const stopped = useStoppedNow();
  const held = useRef<ReadonlyMap<string, HeldStop>>(new Map());
  useEffect(() => {
    held.current = holdStops(held.current, stopped, Date.now());
    let timer: ReturnType<typeof setTimeout> | null = null;
    const confirm = () => {
      const now = Date.now();
      useRealtimeStopsStore.getState().confirm(confirmedStops(held.current, now));
      const next = nextConfirmAt(held.current, now);
      timer = next === null ? null : setTimeout(confirm, next - now);
    };
    confirm();
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [stopped]);
  useEffect(() => () => useRealtimeStopsStore.getState().confirm(NO_STOPS), []);
  return null;
}
