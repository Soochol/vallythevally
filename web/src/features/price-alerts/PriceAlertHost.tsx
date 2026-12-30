import { useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { soundAlert } from "../../stores/alertSound";
import { armOnLeave, claimRing, isUnseen, markAlertsSeen, type RungAlert, usePriceAlertsStore } from "../../stores/priceAlerts";
import { marketSocket } from "../../stores/realtime";
import { useVenue } from "../../stores/ui";
import { useSendSymbol } from "../pages/sendSymbol";
import { rungTitle } from "./alertText";
import { announce, tabHidden, useAlertClips, watchUnseenTitle } from "./announce";
import { showBrowserNotice } from "./browserNotice";
import { type AlertWatcher, createAlertWatcher } from "./watcher";

const HIDDEN_TAB_WAIT_MS = 400;

async function claimAfterVisibleTabs(...claim: Parameters<typeof claimRing>): Promise<RungAlert | null> {
  if (tabHidden()) await new Promise((resolve) => setTimeout(resolve, HIDDEN_TAB_WAIT_MS));
  return claimRing(...claim);
}

const stillUnseen = (id: string): boolean => usePriceAlertsStore.getState().alerts.some((alert) => alert.id === id && isUnseen(alert));

export function PriceAlertHost() {
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const venue = useVenue();
  const send = useSendSymbol();
  const sendRef = useRef(send);
  sendRef.current = send;
  const watcher = useRef<AlertWatcher | null>(null);

  useAlertClips();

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
      armOnLeave,
      claim: claimAfterVisibleTabs,
      onRing: (alert, trail) =>
        announce({
          ringings: [{ kind: "price", alert, trail }],
          sound: () => soundAlert(alert, () => stillUnseen(alert.id)),
          title: rungTitle(alert),
          notice: () => showBrowserNotice(alert, () => open(alert)),
        }),
    });
    watcher.current = created;
    created.sync(usePriceAlertsStore.getState().alerts);
    const unwatchTitle = watchUnseenTitle("price");
    return () => {
      unwatchTitle();
      created.dispose();
      watcher.current = null;
    };
  }, [venue]);

  useEffect(() => watcher.current?.sync(alerts), [alerts]);

  return null;
}
