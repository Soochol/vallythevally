import { useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Venue } from "../../api/generated/Venue";
import { hapticsSupported, isHapticsEnabled, setHapticsEnabled, subscribeHaptics } from "../../lib/haptics";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopGroup, PopSwitchRow, PopToggle, PopToggles, PopoverFrame } from "../overlay/PopoverFrame";
import { TradeHighlightField, TradeSoundNotice, TradeSoundPreviewButton, TradeSoundToggle } from "../trades/TradeHighlightField";
import { Segmented } from "../market-window/parts";
import { AccountOptions } from "./AccountPicker";
import { canPick, type OrderAccountChoice } from "./orderAccount";
import { LadderSettingsGroup } from "./LadderSettingsGroup";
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
  readonly account?: { readonly choice: OrderAccountChoice; readonly onPick: (accountRef: string) => void };
  readonly onChange: (settings: OrderSettings) => void;
}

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
      value={draft ?? settings.amountPresets[index]!.toLocaleString("ko-KR")}
      onFocus={(e) => {
        const input = e.currentTarget;
        flushSync(() => setDraft(saved));
        input.select();
      }}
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

export function OrderSettingsPopover({ settings, venue, routes, mock, nxtNotTraded, account, onChange }: Props) {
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
        <Popover solid settings anchor={opener} releasesClick={(target) => opener.current?.contains(target) === true} onClose={() => setOpen(false)} role="dialog" aria-label="호가주문 설정" data-testid="order-settings">
          <PopoverFrame head={{ title: "호가주문 설정" }}>
            {account !== undefined && canPick(account.choice.accounts) && (
              <PopGroup label="주문 계좌">
                <AccountOptions choice={account.choice} onPicked={(accountRef) => { if (accountRef !== null) account.onPick(accountRef); }} />
              </PopGroup>
            )}
            <PopGroup label="주문 경로">
              <Segmented label="주문 경로" className="pop-seg-full" options={ORDER_ROUTES.filter((route) => routes.includes(route.value))} value={venue} disabled={mock ? MOCK_DISABLED_ROUTES : undefined} onChange={(next) => onChange({ ...settings, venue: next })} />
              {mock && <p className="od-route-note" data-testid="order-route-note">{MOCK_KRX_ONLY_TEXT}</p>}
            </PopGroup>
            <PopGroup label="금액 프리셋 (만원)">
              <div className="od-settings-presets">
                {Array.from({ length: AMOUNT_PRESET_COUNT }, (_, index) => (
                  <PresetInput key={index} settings={settings} index={index} label={`금액 프리셋 ${index + 1}`} onChange={onChange} />
                ))}
              </div>
            </PopGroup>
            <LadderSettingsGroup settings={settings} withAverageDot onChange={onChange} />
            <TradeHighlightField sound={false} />
            <PopGroup label="주문창">
              <PopToggles>
                <PopToggle label={KEEP_LAST_ENTRY_LABEL} checked={settings.keepLastEntry} onChange={(keepLastEntry) => onChange({ ...settings, keepLastEntry })} />
                <PopToggle label="계좌번호 가리기" checked={settings.maskAccount} onChange={(maskAccount) => onChange({ ...settings, maskAccount })} />
              </PopToggles>
            </PopGroup>
            <PopGroup label="소리" aside={<TradeSoundPreviewButton />}>
              <PopToggles>
                <PopToggle
                  label={ORDER_SOUND_LABEL}
                  checked={settings.sound}
                  onChange={(sound) => {
                    onChange({ ...settings, sound });
                    if (sound) primeOrderSound();
                  }}
                />
                <TradeSoundToggle />
              </PopToggles>
              <TradeSoundNotice />
              {hapticsSupported() && (
                <PopSwitchRow label={HAPTICS_LABEL} description="이 기기에만 적용" checked={haptics} onChange={setHapticsEnabled} />
              )}
            </PopGroup>
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
