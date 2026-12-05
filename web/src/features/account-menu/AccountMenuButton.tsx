import { type KeyboardEvent, useRef, useState } from "react";
import { Popover } from "../overlay/Popover";
import { AccountAvatar } from "./AccountAvatar";
import { AccountMenuBody } from "./AccountMenu";
import { useAccountMenuView } from "./useAccountMenuView";
import "./account-menu.css";

export function AccountMenuButton() {
  const view = useAccountMenuView();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const escapeFirst = useRef<(() => boolean) | null>(null);
  if (view === null) return null;
  const closeOnTabOut = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !(event.target instanceof Element) || event.target.closest(".acct-name-field, .acct-confirm") !== null) return;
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
        aria-label={view.trigger.label}
        title={view.trigger.label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <AccountAvatar mark={view.trigger.mark} dot={view.trigger.dot} size={28} />
      </button>
      {open && (
        <Popover
          panelRef={panel}
          anchor={trigger}
          focusTarget={trigger}
          role="menu"
          aria-label="계정 메뉴"
          className="acct-pop"
          onKeyDown={closeOnTabOut}
          onClose={(reason) => { if (reason === "escape" && escapeFirst.current?.()) return; setOpen(false); }}
        >
          <AccountMenuBody view={view} panel={panel} escapeRef={escapeFirst} onDone={() => setOpen(false)} />
        </Popover>
      )}
    </div>
  );
}
