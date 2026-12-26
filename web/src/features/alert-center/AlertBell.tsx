import { lazy, Suspense, useEffect, useRef } from "react";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { useIsVisitor } from "../../stores/persist";
import { BellIcon } from "../../ui/icons";
import { formatBadgeCount } from "../community/badgeCount";
import { loadScreenPart, ScreenPartBoundary } from "../shell/screenPart";
import { unseenCount } from "./receivedAlerts";
import { useReceivedAlerts } from "./useReceivedAlerts";
import "./alertCenter.css";

const LazyAlertPopover = lazy(() => loadScreenPart(() => import("./AlertPopover")).then((module) => ({ default: module.AlertPopover })));

function Bell() {
  const unseen = unseenCount(useReceivedAlerts().items);
  const open = useAlertCenterStore((s) => s.open);
  const toggle = useAlertCenterStore((s) => s.toggle);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => () => useAlertCenterStore.getState().close(), []);
  const label = unseen > 0 ? `알림, 안 본 알림 ${unseen}개` : "알림";
  return (
    <div className="al-bell-anchor">
      <button ref={trigger} type="button" className="al-bell" aria-label={label} title="알림" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
        <BellIcon size={16} />
        {unseen > 0 && <span className="al-bell-count num" aria-hidden="true">{formatBadgeCount(unseen)}</span>}
      </button>
      {open && (
        <ScreenPartBoundary>
          <Suspense fallback={null}>
            <LazyAlertPopover anchor={trigger} />
          </Suspense>
        </ScreenPartBoundary>
      )}
    </div>
  );
}

export function AlertBell() {
  return useIsVisitor() ? null : <Bell />;
}
