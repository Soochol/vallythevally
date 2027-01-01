import { type RefObject, useEffect, useRef, useState } from "react";
import { silenceAlerts } from "../../stores/alertSound";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { Popover } from "../../ui/Popover";
import { MeAlerts } from "../alert-center/MeAlerts";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { clearRinging } from "../price-alerts/ringing";
import { openSystemSettings } from "../system-settings/open";
import { NewBuildCard } from "../whats-new/NewBuildCard";
import type { AccountMenuView } from "./accountMenuView";
import { LogoutConfirm } from "./LogoutConfirm";
import { MeHead } from "./MeHead";
import { MeProblems } from "./MeProblems";
import type { ProfileProblem } from "./profileProblems";

interface Props {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly view: AccountMenuView;
  readonly problems: readonly ProfileProblem[];
}

export function MePopover({ anchor, view, problems }: Props) {
  const close = useAlertCenterStore((s) => s.close);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const logoutBusy = useRef(false);
  const logoutButton = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);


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
          showsQuote={problems.length === 0}
          logoutRef={logoutButton}
          onProfile={() => openSettings(view.canLogout ? "account" : undefined)}
          onSettings={() => openSettings()}
          onLogout={() => setConfirmingLogout(true)}
        />
        {problems.length > 0 && <MeProblems problems={problems} onClose={close} />}
        {!problems.some(({ alert }) => alert.id === "update") && <NewBuildCard />}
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
