import { useEffect, useRef } from "react";
import { soundAlert } from "../../stores/alertSound";
import { type IndicatorRing, markIndicatorRingsSeen, takeUnannouncedRings, useIndicatorAlertsStore, VISIBLE_INDICATOR_ALERTS_LOCK } from "../../stores/indicatorAlerts";
import { useSendSymbol } from "../pages/sendSymbol";
import { announce, tabHidden, useAlertClips, watchUnseenTitle } from "./announce";
import { showNotice } from "./browserNotice";
import { indicatorHeadline, indicatorNoticeBody } from "./indicatorAlertText";

export const QUIET_MS = 2_000;

interface Burst {
  readonly startedAtMs: number;
  readonly rings: IndicatorRing[];
}

function holdWhileVisible(): () => void {
  if (typeof navigator === "undefined" || !navigator.locks) return () => {};
  let release: (() => void) | null = null;
  const follow = () => {
    release?.();
    release = null;
    if (tabHidden()) return;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    void navigator.locks.request(VISIBLE_INDICATOR_ALERTS_LOCK, { mode: "shared" }, () => released);
  };
  follow();
  document.addEventListener("visibilitychange", follow);
  return () => {
    document.removeEventListener("visibilitychange", follow);
    release?.();
  };
}

export function IndicatorAlertHost() {
  const send = useSendSymbol();
  const sendRef = useRef(send);
  sendRef.current = send;
  const burst = useRef<Burst | null>(null);

  useAlertClips();

  useEffect(() => {
    const open = (ring: IndicatorRing) => {
      markIndicatorRingsSeen(new Set([ring.id]));
      sendRef.current({ code: ring.symbol, name: ring.name });
    };
    const ringFresh = () => {
      const rings = takeUnannouncedRings();
      const latest = rings.at(-1);
      if (latest === undefined) return;
      const now = Date.now();
      const quiet = burst.current !== null && now - burst.current.startedAtMs < QUIET_MS;
      const current: Burst = quiet ? burst.current! : { startedAtMs: now, rings: [] };
      burst.current = current;
      current.rings.push(...rings);
      const more = current.rings.length - 1;
      const stillUnseen = () => useIndicatorAlertsStore.getState().rings.some((ring) => !ring.seen && current.rings.some(({ id }) => id === ring.id));
      announce({
        ringings: rings.map((ring) => ({ kind: "indicator", ring })),
        sound: quiet ? null : () => soundAlert(latest, stillUnseen),
        title: indicatorHeadline(latest),
        notice: () => showNotice(indicatorHeadline(latest), { body: indicatorNoticeBody(latest, more), tag: `vally.indicatorAlerts.${current.startedAtMs}` }, () => open(latest)),
      });
    };
    const releaseVisible = holdWhileVisible();
    const unwatchTitle = watchUnseenTitle("indicator");
    const unsubscribe = useIndicatorAlertsStore.subscribe(ringFresh);
    ringFresh();
    return () => {
      unsubscribe();
      unwatchTitle();
      releaseVisible();
    };
  }, []);

  return null;
}
