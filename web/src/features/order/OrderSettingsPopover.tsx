import { useRef, useState, useSyncExternalStore } from "react";
import type { Venue } from "../../api/generated/Venue";
import { hapticsSupported, isHapticsEnabled, setHapticsEnabled, subscribeHaptics } from "../../lib/haptics";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopGroup, PopRow, PopSwitchRow, PopoverFrame } from "../overlay/PopoverFrame";
import { TradeHighlightField } from "../trades/TradeHighlightField";
import { setLadderRate } from "../workspace/canvasCommands";
import { Segmented } from "../market-window/parts";
import { LadderSpacingField } from "./LadderSpacingField";
import { AMOUNT_PRESET_COUNT, INCLUDE_MARGIN_IN_BUY_RATIO_LABEL, KEEP_LAST_ENTRY_LABEL, ORDER_ROUTES, ORDER_SOUND_LABEL, type OrderSettings, routeLabel, withAmountPreset } from "../../layout/windows/orderSettings";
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
  readonly holding: boolean;
  readonly onChange: (settings: OrderSettings) => void;
}

type FlagKey = "keepLastEntry" | "includeMarginInBuyRatio" | "averageDot" | "divider" | "rate" | "skipSpreadGap" | "maskAccount" | "sound";

interface FlagSpec {
  readonly key: FlagKey;
  readonly label: string;
  readonly title?: string;
  readonly description?: string;
}

const ORDER_FLAGS: readonly FlagSpec[] = [
  { key: "keepLastEntry", label: KEEP_LAST_ENTRY_LABEL, title: "마지막으로 선택한 수량을 그 창의 그 종목마다 기억해 다시 열 때 그 값으로 시작합니다" },
  { key: "includeMarginInBuyRatio", label: INCLUDE_MARGIN_IN_BUY_RATIO_LABEL, title: "끄면 현금 비율 매수의 전량·비율 단추가 미수 없는 금액까지만 계산합니다" },
];

const LADDER_FLAGS: readonly FlagSpec[] = [
  { key: "rate", label: "등락률 표시", title: "10호가창에도 적용" },
  { key: "divider", label: "구분선", title: "10호가창에도 적용" },
  { key: "skipSpreadGap", label: "호가 사이 빈 가격 건너뛰기", description: "매도·매수 10단씩 채웁니다", title: "호가 사이에 빈 가격이 있으면 건너뛰어 매도 10단·매수 10단을 채웁니다. 10호가창에도 적용" },
  { key: "averageDot", label: "평단가 점" },
  { key: "maskAccount", label: "계좌번호 가리기" },
];

const SOUND_FLAG: FlagSpec = { key: "sound", label: ORDER_SOUND_LABEL, title: "매수 주문 접수, 매도 주문 접수, 주문 체결 시 소리로 알립니다" };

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

export function OrderSettingsPopover({ settings, venue, routes, mock, nxtNotTraded, holding, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const haptics = useSyncExternalStore(subscribeHaptics, isHapticsEnabled);

  const flagRow = ({ key, label, title, description }: FlagSpec) => (
    <PopSwitchRow
      key={key}
      label={label}
      title={title}
      description={key === "averageDot" && !holding ? "보유 종목일 때 보입니다" : description}
      checked={settings[key]}
      onChange={(checked) => {
        if (key === "rate") {
          setLadderRate(checked);
          return;
        }
        onChange({ ...settings, [key]: checked });
        if (key === "sound" && checked) primeOrderSound();
      }}
    />
  );

  return (
    <div className="od-settings">
      <button type="button" ref={opener} className="od-gear" data-testid="order-settings-button" aria-label={`호가주문 설정 · 주문 경로 ${routeLabel(venue)}`} aria-expanded={open} data-warn={nxtNotTraded ? "" : undefined} title={nxtNotTraded ? REJECT_TEXT.nxt_unavailable : undefined} onClick={() => setOpen((was) => !was)}>
        <span className="od-gear-route">{routeLabel(venue)}</span>
        <CogIcon size={14} />
      </button>
      {open && (
        <Popover solid anchor={opener} releasesClick={(target) => opener.current?.contains(target) === true} onClose={() => setOpen(false)} role="dialog" aria-label="호가주문 설정" className="od-settings-pop" data-testid="order-settings">
          <PopoverFrame head={{ title: "호가주문 설정", aside: "모든 호가주문창" }}>
            <PopGroup label="주문">
              <PopRow label="주문 경로" className="od-route-row">
                <Segmented label="주문 경로" options={ORDER_ROUTES.filter((route) => routes.includes(route.value))} value={venue} disabled={mock ? MOCK_DISABLED_ROUTES : undefined} onChange={(next) => onChange({ ...settings, venue: next })} />
              </PopRow>
              {mock && <p className="od-route-note" data-testid="order-route-note">{MOCK_KRX_ONLY_TEXT}</p>}
              {ORDER_FLAGS.map(flagRow)}
            </PopGroup>
            <PopGroup label="금액 프리셋 (만원)">
              <div className="od-settings-presets">
                {Array.from({ length: AMOUNT_PRESET_COUNT }, (_, index) => (
                  <PresetInput key={index} settings={settings} index={index} label={`금액 프리셋 ${index + 1}`} onChange={onChange} />
                ))}
              </div>
            </PopGroup>
            <PopGroup label="호가 · 10호가창에도 적용">
              <LadderSpacingField
                value={settings.ladderDensity}
                title="10호가창에도 적용"
                onChange={(ladderDensity) => onChange({ ...settings, ladderDensity })}
              />
              {LADDER_FLAGS.map(flagRow)}
            </PopGroup>
            <PopGroup label="알림">
              {flagRow(SOUND_FLAG)}
              {hapticsSupported() && (
                <PopSwitchRow label={HAPTICS_LABEL} description="이 기기에만 적용" title="접수·체결·거절을 폰 진동으로 알립니다. 이 기기에만 적용" checked={haptics} onChange={setHapticsEnabled} />
              )}
            </PopGroup>
            <TradeHighlightField groupLabel="큰 체결 · 10호가창에도 적용" />
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
