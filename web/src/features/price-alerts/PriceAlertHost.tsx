import { useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { SOUND_EVENTS } from "../../persist/soundPrefs";
import { silenceAlerts, soundAlert } from "../../stores/alertSound";
import { unseenAlertTitle } from "../../stores/alertTitle";
import { claimRing, isUnseen, markAlertsSeen, type RungAlert, usePriceAlertsStore } from "../../stores/priceAlerts";
import { marketSocket } from "../../stores/realtime";
import { isAlertEvent, preloadChosenClips } from "../../stores/soundClips";
import { useUiStore, useVenue } from "../../stores/ui";
import { useSendSymbol } from "../pages/sendSymbol";
import { rungTitle } from "./alertText";
import { AlertBanner } from "./AlertBanner";
import { showBrowserNotice } from "./browserNotice";
import { pushRinging } from "./ringing";
import { type AlertWatcher, createAlertWatcher } from "./watcher";

const HIDDEN_TAB_WAIT_MS = 400;
const ALERT_EVENTS = SOUND_EVENTS.filter(isAlertEvent);

const tabHidden = (): boolean => document.visibilityState === "hidden";

async function claimAfterVisibleTabs(...claim: Parameters<typeof claimRing>): Promise<RungAlert | null> {
  if (tabHidden()) await new Promise((resolve) => setTimeout(resolve, HIDDEN_TAB_WAIT_MS));
  return claimRing(...claim);
}

const stillUnseen = (id: string): boolean => usePriceAlertsStore.getState().alerts.some((alert) => alert.id === id && isUnseen(alert));

export function PriceAlertHost() {
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const sounds = useUiStore((s) => s.prefs.sounds);
  const venue = useVenue();
  const send = useSendSymbol();
  const sendRef = useRef(send);
  sendRef.current = send;
  const watcher = useRef<AlertWatcher | null>(null);

  useEffect(() => preloadChosenClips(sounds, ALERT_EVENTS), [sounds]);

  useEffect(() => {
    const open = (alert: RungAlert) => {
      markAlertsSeen(new Set([alert.id]));
      sendRef.current({ code: alert.code, name: alert.name });
    };
    const created = createAlertWatcher({
      subscribeTrades: (code: SymbolCode, onTrades) =>
        marketSocket.subscribeFeed({ symbol: code, kind: "trades", venue }, (event) => {
          if (event.type === "feed_trades") onTrades(event.trades);
        }),
      claim: claimAfterVisibleTabs,
      onRing: (alert, trail) => {
        pushRinging({ alert, trail });
        soundAlert(alert, () => stillUnseen(alert.id));
        if (!tabHidden()) return;
        unseenAlertTitle.set(rungTitle(alert));
        showBrowserNotice(alert, () => open(alert));
      },
    });
    watcher.current = created;
    created.sync(usePriceAlertsStore.getState().alerts);
    const onVisible = () => {
      if (!tabHidden()) unseenAlertTitle.set(null);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      unseenAlertTitle.set(null);
      silenceAlerts();
      created.dispose();
      watcher.current = null;
    };
  }, [venue]);

  useEffect(() => watcher.current?.sync(alerts), [alerts]);

  return <AlertBanner />;
}
