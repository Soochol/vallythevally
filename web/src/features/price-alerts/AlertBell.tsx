import { isUnseenRing, useEtfAlertsStore } from "../../stores/etfAlerts";
import { isUnseen, usePriceAlertsStore } from "../../stores/priceAlerts";
import { useCommPanelStore } from "../../stores/commPanel";
import { useIsVisitor } from "../../stores/persist";
import { BellIcon } from "../../ui/icons";
import { formatBadgeCount } from "../community/badgeCount";

export function useUnseenAlertCount(): number {
  const price = usePriceAlertsStore((s) => s.alerts.filter(isUnseen).length);
  const etf = useEtfAlertsStore((s) => s.rings.filter(isUnseenRing).length);
  return price + etf;
}

export function AlertBell() {
  const unseen = useUnseenAlertCount();
  const visitor = useIsVisitor();
  const openTab = useCommPanelStore((s) => s.openTab);
  if (unseen === 0 || visitor) return null;
  return (
    <button type="button" className="topbar-alert-bell num" aria-label={`안 본 알림 ${unseen}개`} onClick={() => openTab("alerts")}>
      <BellIcon size={14} />
      {formatBadgeCount(unseen)}
    </button>
  );
}
