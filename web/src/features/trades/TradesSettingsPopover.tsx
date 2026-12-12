import { useRef, useState } from "react";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { TradeHighlightField } from "./TradeHighlightField";

export function TradesSettingsPopover() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  return (
    <div className="tr-settings">
      <button
        type="button"
        ref={opener}
        className="od-gear bk-gear tr-gear"
        data-testid="trades-settings-button"
        aria-label="체결 설정"
        aria-expanded={open}
        title="체결 설정"
        onClick={() => setOpen((was) => !was)}
      >
        <CogIcon size={14} />
      </button>
      {open && (
        <Popover
          solid
          anchor={opener}
          releasesClick={(target) => opener.current?.contains(target) === true}
          onClose={() => setOpen(false)}
          role="dialog"
          aria-label="체결 설정"
          className="od-settings-pop"
          data-testid="trades-settings"
        >
          <TradeHighlightField standalone />
        </Popover>
      )}
    </div>
  );
}
