import { useRef, useState } from "react";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import { CALENDAR_PERIODS, MINUTE_PERIODS, MINUTE_RETENTION, PERIOD_NAME } from "../../lib/screener";
import { Select, type SelectOption } from "../menu/Select";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Popover } from "../../ui/Popover";

interface Props {
  label: string;
  meaning: string;
  unit: string;
  value: string;
  error?: string;
  describedBy?: string;
  presets: readonly string[];
  period?: ScreenPeriod;
  periodOptions?: readonly SelectOption<ScreenPeriod>[];
  onChange(value: string, period?: ScreenPeriod): void;
}

export const MINUTE_PERIOD_SELECT_OPTIONS: readonly SelectOption<ScreenPeriod>[] = MINUTE_PERIODS.map(
  (value): SelectOption<ScreenPeriod> => ({
    value,
    label: PERIOD_NAME[value],
    group: "분봉",
    hint: `${MINUTE_RETENTION[value].bars}봉 · ${MINUTE_RETENTION[value].days}일`,
  }),
);

export const PERIOD_SELECT_OPTIONS: readonly SelectOption<ScreenPeriod>[] = [
  ...MINUTE_PERIOD_SELECT_OPTIONS,
  ...CALENDAR_PERIODS.map((value): SelectOption<ScreenPeriod> => ({
    value,
    label: PERIOD_NAME[value],
    group: "일·주·월",
    hint: "전체",
  })),
];

const DISPLAY_NUMBER = /^([+\-−]?)(0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d+))?$/;

export function formatNumberDisplay(raw: string): string {
  const match = DISPLAY_NUMBER.exec(raw.trim());
  if (!match) return raw;
  const [, sign = "", whole = "", fraction] = match;
  const grouped = whole.replaceAll(",", "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}${fraction !== undefined ? `.${fraction}` : ""}`;
}

export function NumberToken({ label, meaning, unit, value, error, describedBy, presets, period, periodOptions = PERIOD_SELECT_OPTIONS, onChange }: Props) {
  const token = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const open = useRef(false);
  const start = () => { open.current = true; setDraft(value); };
  const settle = (next: string | null, refocus: boolean, nextPeriod = period) => {
    if (!open.current) return;
    open.current = false;
    setDraft(null);
    if (next !== null && (next !== value || nextPeriod !== period)) onChange(next, nextPeriod);
    if (refocus) requestAnimationFrame(() => token.current?.focus());
  };
  if (draft === null) {
    return <button ref={token} type="button" aria-label={label} title={meaning} aria-invalid={!!error} aria-describedby={describedBy} className="sentence-token" onClick={start}>{value ? formatNumberDisplay(value) : "값"}</button>;
  }
  return <>
    <input ref={input} autoFocus aria-label={label} title={meaning} aria-invalid={!!error} aria-describedby={describedBy} inputMode="decimal" autoComplete="off" size={Math.max(2, draft.length + 1)} value={draft}
      className="sentence-token sentence-token-input"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => { if (!(e.relatedTarget instanceof Node && pop.current?.contains(e.relatedTarget))) settle(draft, false); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); settle(draft, true); }
      }} />
    <Popover anchor={input} placement="bottom" focus={false} restoreFocus={false} role="dialog" aria-label={`${label} 자주 쓰는 값`} onClose={(reason) => settle(reason === "escape" ? null : draft, reason === "escape")}>
      <PopoverFrame head={{ title: label }} footer={<p className="text-xs text-text-3">Enter 적용 · Esc 취소</p>}>
        <div ref={pop} className="flex flex-col gap-2">
          {period && <Select label="봉 주기" value={period} options={periodOptions} className="ui-field px-2" onChange={(next) => settle(draft, true, next)} />}
          {presets.length > 0 && <div className="flex flex-wrap gap-1">{presets.map((preset) => <button key={preset} type="button" className="btn btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => settle(preset, true)}>{formatNumberDisplay(preset)}{unit}</button>)}</div>}
        </div>
      </PopoverFrame>
    </Popover>
  </>;
}
