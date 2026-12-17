import { useEffect, useRef, useState } from "react";
import { Popover } from "../../ui/Popover";
import { WarningIcon } from "../../ui/icons";
import { ShellAlertPanel } from "./ShellAlertPanel";
import { type ShellAlert, useShellAlerts } from "./shellAlerts";

const alertName = ([first, ...others]: readonly ShellAlert[]): string => (first === undefined ? "" : others.length === 0 ? first.label : `${first.label} 외 ${others.length}건`);

export function ShellAlertButton({ variant }: { readonly variant: "desktop" | "phone" }) {
  const alerts = useShellAlerts();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const first = alerts[0];
  const quiet = first === undefined;
  useEffect(() => {
    if (quiet) setOpen(false);
  }, [quiet]);
  return (
    <span role="status" className={variant === "desktop" ? "shell-alert-slot" : "contents"}>
      {first !== undefined && (
        <button
          ref={anchor}
          type="button"
          data-testid="shell-alert"
          data-alert={first.id}
          data-tone={first.tone}
          className={variant === "desktop" ? "shell-alert" : "phone-shell-icon-btn shell-alert-phone"}
          aria-label={alertName(alerts)}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={alertName(alerts)}
          onClick={() => setOpen((shown) => !shown)}
        >
          <WarningIcon size={variant === "desktop" ? 14 : 20} />
          {variant === "desktop" && <span className="shell-alert-label">{first.label}</span>}
          {variant === "desktop" && alerts.length > 1 && <span className="shell-alert-count num">{alerts.length}</span>}
        </button>
      )}
      {open && first !== undefined && (
        <Popover anchor={anchor} role="dialog" aria-label={alertName(alerts)} placement="bottom" onClose={() => setOpen(false)} className="shell-alert-popover" data-testid="shell-alert-panel">
          <ShellAlertPanel alerts={alerts} onClose={() => setOpen(false)} />
        </Popover>
      )}
    </span>
  );
}
