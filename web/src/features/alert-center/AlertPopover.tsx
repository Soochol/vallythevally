import { type RefObject, useEffect } from "react";
import { silenceAlerts } from "../../stores/alertSound";
import { type AlertCenterTab, useAlertCenterStore } from "../../stores/alertCenter";
import { isWaiting, usePriceAlertsStore } from "../../stores/priceAlerts";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { useQuotesOf } from "../price-alerts/currentPrice";
import { clearRinging } from "../price-alerts/ringing";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import { AlertSwitches } from "./AlertSwitches";
import { useReadAlerts } from "./readAlerts";
import { ReceivedList } from "./ReceivedList";
import { useReceivedAlerts } from "./useReceivedAlerts";
import { WaitingList } from "./WaitingList";

const TAB_PREFIX = "alert-center";

export function AlertPopover({ anchor }: { readonly anchor: RefObject<HTMLElement | null> }) {
  const tab = useAlertCenterStore((s) => s.tab);
  const setTab = useAlertCenterStore((s) => s.setTab);
  const close = useAlertCenterStore((s) => s.close);
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const waiting = alerts.filter(isWaiting);
  const received = useReceivedAlerts();
  const { readAll } = useReadAlerts();
  useQuotesOf(alerts.map((alert) => alert.code));
  useEffect(() => {
    silenceAlerts();
    clearRinging();
  }, []);

  return (
    <Popover anchor={anchor} focusTarget={anchor} role="dialog" aria-label="알림" className="al-pop" onClose={close}>
      <PopoverFrame
        head={{
          title: (
            <Tabs
              label="알림 갈래"
              idPrefix={TAB_PREFIX}
              className="al-tabs"
              items={[{ id: "received", label: "받은 알림" }, { id: "waiting", label: `걸어 둔 가격 ${waiting.length}` }]}
              value={tab}
              onChange={(next) => setTab(next as AlertCenterTab)}
            />
          ),
          aside: tab === "received" && (
            <button type="button" className="btn-ghost btn-sm" disabled={!received.items.some((item) => item.unseen)} onClick={readAll}>
              모두 읽음
            </button>
          ),
        }}
        footer={tab === "received" ? <span className="al-hint">알림을 누르면 그곳으로 갑니다</span> : <AlertSwitches />}
      >
        <div role="tabpanel" id={panelDomId(TAB_PREFIX, tab)} aria-labelledby={tabDomId(TAB_PREFIX, tab)}>
          {tab === "received" ? <ReceivedList {...received} /> : <WaitingList alerts={waiting} />}
        </div>
      </PopoverFrame>
    </Popover>
  );
}
