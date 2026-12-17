import { useRef, useState } from "react";
import { CogIcon } from "../../ui/icons";
import { LadderSpacingField } from "../order/LadderSpacingField";
import type { OrderSettings } from "../../layout/windows/orderSettings";
import { Popover } from "../../ui/Popover";
import { PopGroup, PopSwitchRow, PopoverFrame } from "../overlay/PopoverFrame";
import { TradeHighlightField } from "../trades/TradeHighlightField";
import { setLadderRate } from "../workspace/canvasCommands";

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
        className="od-gear bk-gear"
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
          anchor={opener}
          releasesClick={(target) => opener.current?.contains(target) === true}
          onClose={() => setOpen(false)}
          role="dialog"
          aria-label="10호가 설정"
          className="od-settings-pop"
          data-testid="book-settings"
        >
          <PopoverFrame head={{ title: "10호가 설정", aside: "호가주문창에도 적용" }}>
            <PopGroup label="호가">
              <LadderSpacingField
                value={settings.ladderDensity}
                onChange={(ladderDensity) => onChange({ ...settings, ladderDensity })}
              />
              <PopSwitchRow label="등락률 표시" checked={settings.rate} onChange={setLadderRate} />
              <PopSwitchRow label="구분선" checked={settings.divider} onChange={(divider) => onChange({ ...settings, divider })} />
              <PopSwitchRow
                label="호가 사이 빈 가격 건너뛰기"
                description="매도·매수 10단씩 채웁니다"
                checked={settings.skipSpreadGap}
                onChange={(skipSpreadGap) => onChange({ ...settings, skipSpreadGap })}
              />
            </PopGroup>
            <TradeHighlightField groupLabel="큰 체결" />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
