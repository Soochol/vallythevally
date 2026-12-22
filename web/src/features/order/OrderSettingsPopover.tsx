import { useRef, useState, useSyncExternalStore } from "react";
import type { Venue } from "../../api/generated/Venue";
import { hapticsSupported, isHapticsEnabled, setHapticsEnabled, subscribeHaptics } from "../../lib/haptics";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopGroup, PopRow, PopSwitchRow, PopoverFrame } from "../overlay/PopoverFrame";
import { TradeHighlightField } from "../trades/TradeHighlightField";
import { setLadderRate, setLadderSpacing } from "../workspace/canvasCommands";
import { Segmented } from "../market-window/parts";
import { LadderSpacingField } from "./LadderSpacingField";
import { AMOUNT_PRESET_COUNT, KEEP_LAST_ENTRY_LABEL, ORDER_ROUTES, ORDER_SOUND_LABEL, type OrderSettings, routeLabel, withAmountPreset } from "../../layout/windows/orderSettings";
import { primeOrderSound } from "../../stores/orderSound";
import { MOCK_KRX_ONLY_TEXT, REJECT_TEXT } from "./statusText";

const HAPTICS_LABEL = "주문 진동";

const MOCK_DISABLED_ROUTES: readonly Venue[] = ["combined", "nxt"];

interface Props {
  readonly settings: OrderSettings;
  readonly venue: Venue;
  readonly routes: readonly Venue[];
  readonly mock: boolean;
  readonly nxtNotTraded: boolean;
  readonly onChange: (settings: OrderSettings) => void;
}

type LadderFlagKey = "averageDot" | "divider" | "skipSpreadGap" | "maskAccount";

const LADDER_FLAGS: readonly { readonly key: LadderFlagKey; readonly label: string }[] = [
  { key: "divider", label: "구분선" },
  { key: "skipSpreadGap", label: "호가 사이 빈 가격 건너뛰기" },
  { key: "averageDot", label: "평단가 점" },
  { key: "maskAccount", label: "계좌번호 가리기" },
];

interface PresetInputProps {
  readonly settings: OrderSettings;
  readonly index: number;
  readonly label: string;
  readonly onChange: (settings: OrderSettings) => void;
}

function PresetInput({ settings, index, label, onChange }: PresetInputProps) {
  const saved = String(settings.amountPresets[index]);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      value={draft ?? saved}
      onChange={(e) => {
        const text = e.target.value.replace(/[^0-9]/g, "");
        setDraft(text);
        const next = withAmountPreset(settings, index, text);
        if (next !== settings) onChange(next);
      }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function OrderSettingsPopover({ settings, venue, routes, mock, nxtNotTraded, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const haptics = useSyncExternalStore(subscribeHaptics, isHapticsEnabled);

  const buttonLabel = `호가주문 설정 · 주문 경로 ${routeLabel(venue)}`;
  return (
    <div className="od-settings">
      <button type="button" ref={opener} className="od-gear" data-testid="order-settings-button" aria-label={buttonLabel} aria-expanded={open} data-warn={nxtNotTraded ? "" : undefined} title={nxtNotTraded ? REJECT_TEXT.nxt_unavailable : buttonLabel} onClick={() => setOpen((was) => !was)}>
        <CogIcon size={14} />
      </button>
      {open && (
        <Popover solid settings anchor={opener} releasesClick={(target) => opener.current?.contains(target) === true} onClose={() => setOpen(false)} role="dialog" aria-label="호가주문 설정" className="od-settings-pop" data-testid="order-settings">
          <PopoverFrame head={{ title: "호가주문 설정" }}>
            <PopGroup label="주문">
              <PopRow label="주문 경로" className="od-route-row">
                <Segmented label="주문 경로" options={ORDER_ROUTES.filter((route) => routes.includes(route.value))} value={venue} disabled={mock ? MOCK_DISABLED_ROUTES : undefined} onChange={(next) => onChange({ ...settings, venue: next })} />
              </PopRow>
              {mock && <p className="od-route-note" data-testid="order-route-note">{MOCK_KRX_ONLY_TEXT}</p>}
              <PopSwitchRow label={KEEP_LAST_ENTRY_LABEL} checked={settings.keepLastEntry} onChange={(checked) => onChange({ ...settings, keepLastEntry: checked })} />
            </PopGroup>
            <PopGroup label="금액 프리셋 (만원)">
              <div className="od-settings-presets">
                {Array.from({ length: AMOUNT_PRESET_COUNT }, (_, index) => (
                  <PresetInput key={index} settings={settings} index={index} label={`금액 프리셋 ${index + 1}`} onChange={onChange} />
                ))}
              </div>
            </PopGroup>
            <PopGroup label="호가">
              <LadderSpacingField
                value={settings.ladderDensity}
                onChange={setLadderSpacing}
              />
              <PopSwitchRow label="등락률 표시" checked={settings.rate} onChange={setLadderRate} />
              {LADDER_FLAGS.map(({ key, label }) => (
                <PopSwitchRow key={key} label={label} checked={settings[key]} onChange={(checked) => onChange({ ...settings, [key]: checked })} />
              ))}
            </PopGroup>
            <PopGroup label="알림">
              <PopSwitchRow
                label={ORDER_SOUND_LABEL}
                checked={settings.sound}
                onChange={(checked) => {
                  onChange({ ...settings, sound: checked });
                  if (checked) primeOrderSound();
                }}
              />
              {hapticsSupported() && (
                <PopSwitchRow label={HAPTICS_LABEL} description="이 기기에만 적용" checked={haptics} onChange={setHapticsEnabled} />
              )}
            </PopGroup>
            <TradeHighlightField groupLabel="큰 체결" />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
