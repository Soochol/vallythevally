import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { AccountAvatar } from "./AccountAvatar";
import { AccountMenuBody } from "./AccountMenu";
import { useAccountMenuView } from "./useAccountMenuView";
import "./account-menu.css";

export function AccountMenuButton({ disabled = false, siteControls = false }: { disabled?: boolean; siteControls?: boolean } = {}) {
  const view = useAccountMenuView();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const unavailable = disabled || view === null;
  useEffect(() => {
    if (unavailable) setOpen(false);
  }, [unavailable]);
  if (view === null) return null;
  const menuOpen = open && !disabled;
  const closeOnTabOut = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !(event.target instanceof Element) || event.target.closest('[role="alertdialog"]') !== null) return;
    setOpen(false);
  };
  return (
    <div className="acct-menu-anchor">
      <button
        ref={trigger}
        type="button"
        className="acct-trigger"
        data-testid="account-menu-button"
        data-local={view.head.local ? "" : undefined}
        disabled={disabled}
        aria-label={view.trigger.label}
        title={view.trigger.label}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => { if (!disabled) setOpen((value) => !value); }}
      >
        <AccountAvatar mark={view.trigger.mark} dot={view.trigger.dot} size={28} />
      </button>
      {menuOpen && (
        <Popover
          panelRef={panel}
          anchor={trigger}
          focusTarget={trigger}
          role="menu"
          aria-label="계정 메뉴"
          className="acct-pop"
          onKeyDown={closeOnTabOut}
          onClose={() => setOpen(false)}
        >
          <PopoverFrame>
            <AccountMenuBody view={view} panel={panel} onDone={() => setOpen(false)} siteControls={siteControls} />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
