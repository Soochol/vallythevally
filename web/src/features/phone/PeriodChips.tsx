import { useCallback, useLayoutEffect, useId, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import { keyTitle } from "../../lib/hotkeys";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { PERIOD_LABEL } from "../../lib/symbol";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { type ChartWindowState, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { toggleIndicatorAdd } from "../indicator-command/open";
import { CalendarIcon, IndicatorIcon } from "../icons";
import { RadioMenu } from "../menu/RadioMenu";
import { CellJumpCalendar } from "../workspace/ChartJumpChip";

const CHIPS = ["5m", "10m", "15m", "60m", "D", "W", "M", "Q", "Y"] as const satisfies readonly Period[];
const MENU = ["1m", "3m", "30m"] as const satisfies readonly Period[];
const MENU_OPTIONS = MENU.map((p) => ({ value: p, label: PERIOD_LABEL[p] }));
const LONG_PRESS_MS = 450;

const isMenuPeriod = (p: Period): p is (typeof MENU)[number] => (MENU as readonly Period[]).includes(p);

const CHIP =
  "h-11 min-w-[52px] flex-none snap-center first:snap-start last:snap-end rounded-full border border-line px-3 text-text-2 aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:font-[600] aria-pressed:text-accent-ink";

export function PeriodChips({ cell }: { cell: ChartWindowState }) {
  const setPeriod = useLayoutStore((s) => s.setPeriod);
  const keys = useActionKeys();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const jumpBadge = useJumpBadge(cell.id);
  const calOpen = useJumpCalendarOpen(cell.id);
  const toggleCalendar = useJumpBadgeStore((s) => s.toggleCalendar);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const calBtnRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const hintId = useId();
  const showCalendarTrigger = isPastViewPeriod(cell.period) && jumpBadge === null;

  useLayoutEffect(() => {
    const nav = navigation.current;
    const selected = nav?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!nav || !selected) return;
    let active = true;
    const keepSelectedVisible = () => {
      if (active && nav.clientWidth > 0) selected.scrollIntoView({ block: "nearest", inline: "center" });
    };
    keepSelectedVisible();
    const resize = new ResizeObserver(keepSelectedVisible);
    resize.observe(nav);
    for (const chip of nav.children) resize.observe(chip, { box: "border-box" });
    document.fonts.addEventListener("loadingdone", keepSelectedVisible);
    void document.fonts.ready.then(keepSelectedVisible);
    return () => {
      active = false;
      resize.disconnect();
      document.fonts.removeEventListener("loadingdone", keepSelectedVisible);
    };
  }, [cell.period]);

  const cancelPress = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const openMenu = (button: HTMLButtonElement) => {
    cancelPress();
    opener.current = button;
    setMenuOpen(true);
  };
  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) opener.current?.focus();
  }, []);

  const chips: readonly Period[] = isMenuPeriod(cell.period) ? [cell.period, ...CHIPS] : CHIPS;

  return (
    <div ref={root} className="relative hidden border-b border-line [grid-area:mper] phone:flex phone-land:h-[var(--phone-head-h)] phone-land:min-w-0 phone-land:items-center">
      <nav ref={navigation} aria-label="봉 주기" className="flex min-w-0 flex-1 snap-x snap-proximity scroll-pl-3 scroll-pr-6 gap-1 overflow-x-auto pb-2 pl-3 pr-6 [scrollbar-width:none] [mask-image:linear-gradient(90deg,currentColor_calc(100%-24px),transparent)] [-webkit-mask-image:linear-gradient(90deg,currentColor_calc(100%-24px),transparent)] phone-land:items-center phone-land:scroll-pl-2 phone-land:pb-0 phone-land:pl-2">
        {chips.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={cell.period === p}
            aria-describedby={hintId}
            className={`${CHIP} select-none [-webkit-touch-callout:none]`}
            onPointerDown={(e) => {
              longPressed.current = false;
              const button = e.currentTarget;
              timer.current = setTimeout(() => {
                longPressed.current = true;
                openMenu(button);
              }, LONG_PRESS_MS);
            }}
            onPointerUp={cancelPress}
            onPointerLeave={cancelPress}
            onPointerCancel={cancelPress}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu(e.currentTarget);
            }}
            onClick={() => {
              if (longPressed.current) return;
              setMenuOpen(false);
              setPeriod(cell.id, p);
            }}
          >
            {PERIOD_LABEL[p]}
          </button>
        ))}
      </nav>
      {showCalendarTrigger && (
        <button
          ref={calBtnRef}
          type="button"
          data-jump-cal-trigger={cell.id}
          aria-label="과거 날짜 선택"
          aria-haspopup="dialog"
          aria-expanded={calOpen}
          title={keyTitle("과거 날짜 선택", keys, "jumpCalendar")}
          className="mb-2 mr-1.5 grid h-11 w-11 flex-none place-items-center rounded-full border border-line text-text phone-land:mb-0 phone-land:mr-1.5"
          onClick={() => {
            useSelectionStore.getState().setActiveCell(cell.id);
            toggleCalendar(cell.id);
          }}
        >
          <CalendarIcon size={16} />
        </button>
      )}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label="지표"
        data-chart-pop-opener="add"
        title={keyTitle("지표", keys, "indicators")}
        className="mb-2 mr-3 grid h-11 w-12 flex-none place-items-center rounded-full border border-line text-text phone-land:mb-0 phone-land:mr-2"
        onClick={(event) => toggleIndicatorAdd(cell.id, event.currentTarget)}
      >
        <IndicatorIcon />
      </button>
      {isPhone && showCalendarTrigger && calOpen && (
        <CellJumpCalendar cellId={cell.id} anchor={calBtnRef} selectedDate={null} />
      )}
      <span id={hintId} hidden>
        길게 누르면 1분, 3분, 30분
      </span>
      {menuOpen && (
        <RadioMenu
          label="다른 봉 주기"
          options={MENU_OPTIONS}
          value={isMenuPeriod(cell.period) ? cell.period : null}
          onChoose={(p) => setPeriod(cell.id, p)}
          onClose={closeMenu}
          root={root}
          className="absolute left-3 top-[calc(100%-4px)]"
        />
      )}
    </div>
  );
}
