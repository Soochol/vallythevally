import { lazy, Suspense, useEffect, useRef } from "react";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { unseenCount } from "../alert-center/receivedAlerts";
import { useReceivedAlerts } from "../alert-center/useReceivedAlerts";
import { formatBadgeCount } from "../community/badgeCount";
import { loadScreenPart, ScreenPartBoundary } from "../shell/screenPart";
import { AccountAvatar } from "./AccountAvatar";
import type { AccountMenuView } from "./accountMenuView";
import { useAccountMenuView } from "./useAccountMenuView";
import "./account-menu.css";

const LazyMePopover = lazy(() => loadScreenPart(() => import("./MePopover")).then((module) => ({ default: module.MePopover })));

function MeButton({ view, disabled }: { readonly view: AccountMenuView; readonly disabled: boolean }) {
  const unseen = unseenCount(useReceivedAlerts().items);
  const open = useAlertCenterStore((s) => s.open) && !disabled;
  const toggle = useAlertCenterStore((s) => s.toggle);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => () => useAlertCenterStore.getState().close(), []);
  useEffect(() => {
    if (disabled) useAlertCenterStore.getState().close();
  }, [disabled]);
  const label = unseen > 0 ? `${view.trigger.label}, 안 본 알림 ${unseen}개` : view.trigger.label;
  return (
    <div className="acct-menu-anchor">
      <button
        ref={trigger}
        type="button"
        className="acct-trigger"
        data-testid="account-menu-button"
        data-local={view.head.local ? "" : undefined}
        disabled={disabled}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <AccountAvatar mark={view.trigger.mark} dot={view.trigger.dot} size={28} />
        {unseen > 0 && <span className="acct-count num" aria-hidden="true">{formatBadgeCount(unseen)}</span>}
      </button>
      {open && (
        <ScreenPartBoundary>
          <Suspense fallback={null}>
            <LazyMePopover anchor={trigger} view={view} />
          </Suspense>
        </ScreenPartBoundary>
      )}
    </div>
  );
}

export function AccountMenuButton({ disabled = false }: { disabled?: boolean } = {}) {
  const view = useAccountMenuView();
  return view === null ? null : <MeButton view={view} disabled={disabled} />;
}
