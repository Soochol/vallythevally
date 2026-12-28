import { type RefObject, useEffect, useRef, useState } from "react";
import { silenceAlerts } from "../../stores/alertSound";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { Popover } from "../../ui/Popover";
import { MeAlerts } from "../alert-center/MeAlerts";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { clearRinging } from "../price-alerts/ringing";
import { openSystemSettings } from "../system-settings/open";
import type { AccountMenuView } from "./accountMenuView";
import { LogoutConfirm } from "./LogoutConfirm";
import { MeHead } from "./MeHead";

interface Props {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly view: AccountMenuView;
}

function QuoteProblem({ quote, onFix }: { readonly quote: AccountMenuView["key"]; readonly onFix: () => void }) {
  return (
    <section aria-label="시세 연결" className="me-quote" data-tone={quote.tone}>
      <p>
        <b>{quote.title}</b>
        {quote.detail !== null && <span>{quote.detail}</span>}
      </p>
      {quote.action !== null && (
        <button type="button" className="btn-primary btn-sm" onClick={onFix}>
          {quote.action === "register" ? "키 등록 시작" : "고치기"}
        </button>
      )}
    </section>
  );
}

export function MePopover({ anchor, view }: Props) {
  const close = useAlertCenterStore((s) => s.close);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const logoutBusy = useRef(false);
  const logoutButton = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);
  const quoteNeedsNotice = view.key.action !== null || view.key.tone === "amber" || view.key.tone === "red";

  useEffect(() => {
    silenceAlerts();
    clearRinging();
  }, []);

  useEffect(() => {
    if (confirmingLogout || !focusBack.current) return;
    focusBack.current = false;
    logoutButton.current?.focus({ preventScroll: true });
  }, [confirmingLogout]);

  const cancelLogout = () => {
    if (logoutBusy.current) return;
    focusBack.current = true;
    setConfirmingLogout(false);
  };

  const openSettings = (target?: Parameters<typeof openSystemSettings>[0]) => {
    close();
    openSystemSettings(target);
  };

  return (
    <Popover anchor={anchor} focusTarget={anchor} role="dialog" aria-label="알림과 계정" className="me-pop" data-drop="" onClose={close}>
      <PopoverFrame>
        <MeHead
          view={view}
          showsQuote={!quoteNeedsNotice}
          logoutRef={logoutButton}
          onProfile={() => openSettings(view.canLogout ? "account" : undefined)}
          onSettings={() => openSettings()}
          onLogout={() => setConfirmingLogout(true)}
        />
        {quoteNeedsNotice && <QuoteProblem quote={view.key} onFix={() => openSettings("kiwoom")} />}
        <MeAlerts />
      </PopoverFrame>
      {confirmingLogout && (
        <LogoutConfirm
          storage={view.key.storage}
          onCancel={cancelLogout}
          onDone={close}
          onBusyChange={(busy) => { logoutBusy.current = busy; }}
        />
      )}
    </Popover>
  );
}
