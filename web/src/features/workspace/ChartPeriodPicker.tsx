import { type KeyboardEvent, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import type { WindowId } from "../../layout/kinds";
import { keyTitle, matchHotkey, periodActionId, shortcutOf } from "../../lib/hotkeys";
import { isMinutePeriod, MINUTE_PERIODS, PERIOD_LABEL, PERIODS } from "../../lib/symbol";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useCell, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys, useUiStore } from "../../stores/ui";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { menuIndex } from "../../ui/position";
import { PopGroup, PopItem, PopoverFrame } from "../overlay/PopoverFrame";
import { marketFeatureOn } from "../status/marketFeed";
import { Kbd } from "../ui/Kbd";
import type { PeriodDisplay } from "./chartHeadLayout";

export const NO_MINUTE_BARS_NOTE = "이 시세 공급원은 분봉을 주지 않습니다";

const CALENDAR_PERIODS = PERIODS.filter((p) => !isMinutePeriod(p));
const LINEAR_NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

function moveLinearMenuFocus(event: KeyboardEvent<HTMLDivElement>): boolean {
  if (!LINEAR_NAV_KEYS.has(event.key)) return false;
  event.preventDefault();
  event.stopPropagation();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")];
  const index = buttons.findIndex((b) => b === document.activeElement);
  const mappedKey = event.key === "ArrowRight" ? "ArrowDown" : event.key === "ArrowLeft" ? "ArrowUp" : event.key;
  buttons[menuIndex(buttons.map((b) => b.textContent ?? ""), index, mappedKey)]?.focus();
  return true;
}

function moveGridMenuFocus(event: KeyboardEvent<HTMLDivElement>): boolean {
  if (!LINEAR_NAV_KEYS.has(event.key)) return false;
  event.preventDefault();
  event.stopPropagation();
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".period-all-row")]
    .map((row) => [...row.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")])
    .filter((row) => row.length > 0);
  const flat = rows.flat();
  if (flat.length === 0) return true;
  if (event.key === "Home") {
    flat[0]?.focus();
    return true;
  }
  if (event.key === "End") {
    flat[flat.length - 1]?.focus();
    return true;
  }
  const active = document.activeElement;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const rowIdx = rows.findIndex((row) => row.some((b) => b === active));
    if (rowIdx === -1) {
      flat[0]?.focus();
      return true;
    }
    const colIdx = rows[rowIdx]!.findIndex((b) => b === active);
    const nextRow = rows[(rowIdx + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]!;
    nextRow[Math.min(colIdx, nextRow.length - 1)]?.focus();
    return true;
  }
  const index = flat.findIndex((b) => b === active);
  const delta = event.key === "ArrowRight" ? 1 : -1;
  flat[(index + delta + flat.length) % flat.length]?.focus();
  return true;
}

function usePeriodMenu(onChange: (value: Period) => void) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const keys = useActionKeys();
  const offered = marketFeatureOn(useMarketSource(), "minuteBars");
  const choose = (period: Period) => {
    if (isMinutePeriod(period) && !offered) return;
    onChange(period);
    setOpen(false);
  };
  return { open, setOpen, trigger, keys, offered, choose };
}

function MinuteMenu({ cellId, value, onChange }: { cellId: WindowId; value: Period; onChange(value: Period): void }) {
  const { open, setOpen, trigger, keys, offered, choose } = usePeriodMenu(onChange);
  const lastMinute = useUiStore((s) => s.prefs.lastMinute);
  const minute = isMinutePeriod(value);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="ui-seg-item chart-period-minute"
        aria-disabled={offered ? undefined : true}
        title={offered ? undefined : NO_MINUTE_BARS_NOTE}
        aria-label="분봉"
        data-value={minute ? value : ""}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={minute}
        onClick={() => {
          useSelectionStore.getState().setActiveCell(cellId);
          if (minute || !offered) setOpen((now) => !now);
          else onChange(lastMinute);
        }}
      >
        <span>{PERIOD_LABEL[minute ? value : lastMinute]}</span>
        <ChevronIcon size={10} />
      </button>
      {open && (
        <Popover
          anchor={trigger}
          onClose={() => setOpen(false)}
          role="menu"
          aria-label="분봉"
          className="minute-menu"
          data-chart-period-cell={cellId}
          onKeyDown={(e) => {
            if (moveLinearMenuFocus(e)) return;
            const action = matchHotkey(e, "desktop", keys);
            if (action?.kind === "period" && isMinutePeriod(action.period)) {
              e.preventDefault();
              e.stopPropagation();
              choose(action.period);
            }
          }}
        >
          <PopoverFrame head={{ title: "분봉" }}>
            {!offered && <p role="note" className="period-menu-note">{NO_MINUTE_BARS_NOTE}</p>}
            {MINUTE_PERIODS.map((p) => (
              <PopItem
                key={p}
                data-option-value={p}
                selected={value === p}
                aria-disabled={offered ? undefined : true}
                aria-keyshortcuts={shortcutOf(keys, periodActionId(p))}
                meta={shortcutOf(keys, periodActionId(p)) ? <Kbd aria-hidden="true">{shortcutOf(keys, periodActionId(p))}</Kbd> : undefined}
                onClick={() => choose(p)}
              >
                {PERIOD_LABEL[p]}
              </PopItem>
            ))}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

function CompactPeriodMenu({ cellId, value, onChange }: { cellId: WindowId; value: Period; onChange(value: Period): void }) {
  const { open, setOpen, trigger, keys, offered, choose } = usePeriodMenu(onChange);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="ui-seg-item chart-period-compact"
        aria-pressed={true}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`봉 주기 ${PERIOD_LABEL[value]}`}
        data-value={value}
        onClick={() => {
          useSelectionStore.getState().setActiveCell(cellId);
          setOpen((now) => !now);
        }}
      >
        {PERIOD_LABEL[value]}
        <ChevronIcon size={10} />
      </button>
      {open && (
        <Popover
          anchor={trigger}
          onClose={() => setOpen(false)}
          role="menu"
          aria-label="봉 주기"
          className="period-all-menu"
          data-chart-period-cell={cellId}
          onKeyDown={(e) => {
            if (moveGridMenuFocus(e)) return;
            const action = matchHotkey(e, "desktop", keys);
            if (action?.kind === "period") {
              e.preventDefault();
              e.stopPropagation();
              choose(action.period);
            }
          }}
        >
          <PopoverFrame head={{ title: "봉 주기" }}>
            {!offered && <p role="note" className="period-menu-note">{NO_MINUTE_BARS_NOTE}</p>}
            <PopGroup label="분">
              <div className="period-all-row">
                {MINUTE_PERIODS.map((p) => (
                  <PopItem
                    key={p}
                    className="period-all-item"
                    data-option-value={p}
                    selected={value === p}
                    aria-disabled={offered ? undefined : true}
                    aria-keyshortcuts={shortcutOf(keys, periodActionId(p))}
                    onClick={() => choose(p)}
                  >
                    {PERIOD_LABEL[p]}
                  </PopItem>
                ))}
              </div>
            </PopGroup>
            <PopGroup label="일~년">
              <div className="period-all-row">
                {CALENDAR_PERIODS.map((p) => (
                  <PopItem
                    key={p}
                    className="period-all-item"
                    data-option-value={p}
                    selected={value === p}
                    aria-keyshortcuts={shortcutOf(keys, periodActionId(p))}
                    onClick={() => choose(p)}
                  >
                    {PERIOD_LABEL[p]}
                  </PopItem>
                ))}
              </div>
            </PopGroup>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

export function ChartPeriodPicker({ cellId, display }: { cellId: WindowId; display: PeriodDisplay }) {
  const cell = useCell(cellId);
  const keys = useActionKeys();
  const changePeriod = (period: Period) => {
    useSelectionStore.getState().setActiveCell(cellId);
    useLayoutStore.getState().setPeriod(cellId, period);
  };
  return (
    <div
      role="group"
      aria-label="봉 주기"
      className="ui-seg chart-period-seg phone:hidden"
      data-chart-period-cell={cellId}
      data-compact={display === "compact" ? "" : undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {display === "compact" ? (
        <CompactPeriodMenu cellId={cellId} value={cell.period} onChange={changePeriod} />
      ) : (
        <>
          <MinuteMenu cellId={cellId} value={cell.period} onChange={changePeriod} />
          {CALENDAR_PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              className={p === "Q" ? "ui-seg-item chart-period-wide" : "ui-seg-item"}
              aria-pressed={cell.period === p}
              title={keyTitle(PERIOD_LABEL[p], keys, periodActionId(p))}
              onClick={() => changePeriod(p)}
            >
              {PERIOD_LABEL[p]}
            </button>
          ))}
        </>
      )}
    </div>
  );
}
