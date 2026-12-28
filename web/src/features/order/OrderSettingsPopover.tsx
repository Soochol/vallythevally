import { useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Venue } from "../../api/generated/Venue";
import { hapticsSupported, isHapticsEnabled, setHapticsEnabled, subscribeHaptics } from "../../lib/haptics";
import { CogIcon } from "../../ui/icons";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropChoice, DropDivider, DropPills, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { TradeHighlightField, TradeSoundNotice, TradeSoundPreviewButton, TradeSoundToggle } from "../trades/TradeHighlightField";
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
        <SettingsDrop anchor={opener} label="호가주문 설정" testId="order-settings" onClose={() => setOpen(false)}>
          {account !== undefined && canPick(account.choice.accounts) && (
            <>
              <DropRow label="계좌" name="주문 계좌">
                <AccountOptions choice={account.choice} onPicked={(accountRef) => { if (accountRef !== null) account.onPick(accountRef); }} />
              </DropRow>
              <DropDivider />
            </>
          )}
          <DropRow label="경로" note={mock && <p className="drop-note od-route-note" data-testid="order-route-note">{MOCK_KRX_ONLY_TEXT}</p>}>
            <DropChoice
              label="주문 경로"
              options={ORDER_ROUTES.filter((route) => routes.includes(route.value)).map((route) => ({ ...route, disabled: mock && MOCK_DISABLED_ROUTES.includes(route.value) }))}
              value={venue}
              onChange={(next) => onChange({ ...settings, venue: next })}
            />
          </DropRow>
          <DropRow label="금액(만)" name="금액 프리셋 (만원)">
            <div className="od-settings-presets">
              {Array.from({ length: AMOUNT_PRESET_COUNT }, (_, index) => (
                <PresetInput key={index} settings={settings} index={index} label={`금액 프리셋 ${index + 1}`} onChange={onChange} />
              ))}
            </div>
          </DropRow>
          <DropDivider />
          <LadderSettingsGroup settings={settings} withAverageDot onChange={onChange} />
          <TradeHighlightField />
          <DropDivider />
          <DropRow label="주문" name="주문창">
            <DropPills>
              <PopToggle label={KEEP_LAST_ENTRY_LABEL} checked={settings.keepLastEntry} onChange={(keepLastEntry) => onChange({ ...settings, keepLastEntry })} />
              <PopToggle label="계좌번호 가리기" checked={settings.maskAccount} onChange={(maskAccount) => onChange({ ...settings, maskAccount })} />
            </DropPills>
          </DropRow>
          <DropRow label="소리" name="소리" note={<TradeSoundNotice />}>
            <DropPills>
              <PopToggle
                label={ORDER_SOUND_LABEL}
                checked={settings.sound}
                onChange={(sound) => {
                  onChange({ ...settings, sound });
                  if (sound) primeOrderSound();
                }}
              />
              <TradeSoundToggle />
              <TradeSoundPreviewButton />
            </DropPills>
          </DropRow>
          {hapticsSupported() && (
            <DropRow label="진동" name={HAPTICS_LABEL}>
              <DropPills>
                <PopToggle label={HAPTICS_LABEL} meta="이 기기에만 적용" checked={haptics} onChange={setHapticsEnabled} />
              </DropPills>
            </DropRow>
          )}
        </SettingsDrop>
      )}
    </div>
  );
}
