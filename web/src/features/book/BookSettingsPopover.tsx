import { useRef, useState } from "react";
import { CogIcon } from "../../ui/icons";
import { LadderSettingsGroup } from "../order/LadderSettingsGroup";
import type { OrderSettings } from "../../layout/windows/orderSettings";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TradeHighlightField } from "../trades/TradeHighlightField";

interface Props {
  readonly settings: OrderSettings;
  readonly onChange: (settings: OrderSettings) => void;
}

export function BookSettingsPopover({ settings, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  return (
    <div className="bk-settings">
      <button
        type="button"
        ref={opener}
        className="od-gear"
        data-testid="book-settings-button"
        aria-label="10호가 설정"
        aria-expanded={open}
        title="10호가 설정"
        onClick={() => setOpen((was) => !was)}
      >
        <CogIcon size={14} />
      </button>
      {open && (
        <Popover
          solid
          settings
          anchor={opener}
          releasesClick={(target) => opener.current?.contains(target) === true}
          onClose={() => setOpen(false)}
          role="dialog"
          aria-label="10호가 설정"
          data-testid="book-settings"
        >
          <PopoverFrame head={{ title: "10호가 설정" }}>
            <LadderSettingsGroup settings={settings} onChange={onChange} />
            <TradeHighlightField />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
