import { useId, useRef, useState } from "react";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { DialogFrame } from "../../ui/DialogParts";
import { MoreIcon } from "../../ui/icons";
import { Menu } from "../menu/Menu";
import { Switch } from "../ui/Switch";

export interface MoreSwitch {
  readonly label: string;
  readonly checked: boolean;
  onChange(checked: boolean): void;
}

export interface MoreAction {
  readonly label: string;
  onSelect(): void;
}

const MENU_TEXT_INSET = "pl-[calc(var(--ctrl-pad-x)+var(--s4)+var(--ctrl-gap))] pr-[var(--ctrl-pad-x)]";

export function MoreMenu({ label, switches = [], actions }: { label: string; switches?: readonly MoreSwitch[]; actions: readonly MoreAction[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const phone = useMediaQuery(PHONE_QUERY);
  const close = () => setOpen(false);
  const toggles = switches.map((entry) => (
    <Switch key={entry.label} className={`min-h-[var(--ctrl-row)] phone:min-h-11 ${phone ? "px-[var(--ctrl-pad-x)]" : MENU_TEXT_INSET}`} label={entry.label} checked={entry.checked} onChange={entry.onChange} />
  ));
  const buttons = actions.map((action) => (
    <button key={action.label} type="button" className="ui-menu-item min-h-11" onClick={() => { close(); action.onSelect(); }}>
      {action.label}
    </button>
  ));
  return (
    <>
      <button ref={trigger} type="button" className="icon-btn flex-none phone:!h-11 phone:!w-11" aria-label={label} aria-haspopup={phone ? "dialog" : "menu"} aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        <MoreIcon />
      </button>
      {open && !phone && (
        <Menu label={label} root={trigger} onClose={close} header={toggles} items={actions.map((action) => ({ kind: "action", label: action.label, onSelect: action.onSelect }))} />
      )}
      {open && phone && (
        <DialogFrame labelledBy={titleId} size="compact" solid width="w-full" onClose={close}>
          <div className="ui-dialog-head">
            <h2 id={titleId}>{label}</h2>
          </div>
          <div className="flex flex-col gap-1 px-[var(--ui-dlg-pad)] pb-[var(--ui-dlg-pad)]">
            {toggles}
            {buttons}
          </div>
        </DialogFrame>
      )}
    </>
  );
}
