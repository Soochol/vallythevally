import { SlidingPlate } from "../overlay/PagePlate";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import {
  type CalendarPeriod,
  isIndexCode,
  isMinutePeriod,
  MINUTE_PERIODS,
  type MinutePeriod,
  PERIOD_LABEL,
} from "../../lib/symbol";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { PHONE_SCOPE_KEY, useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import {
  BookIcon,
  CalendarIcon,
  CameraIcon,
  ChevronIcon,
  CollapseIcon,
  IndicatorIcon,
  MoreIcon,
  PenIcon,
  TargetIcon,
} from "../../ui/icons";
import { usePhoneReplayToolbarMode } from "../book-replay/replayControls";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { Menu, type MenuItem } from "../menu/Menu";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { getPhoneChart } from "../surface/surfacePort";
import { CellJumpCalendar } from "../workspace/ChartJumpChip";

const QUICK_CALENDAR_CHIPS = ["D", "W", "M"] as const satisfies readonly CalendarPeriod[];
const EXTRA_CALENDAR_PERIODS = ["Q", "Y"] as const satisfies readonly CalendarPeriod[];

export interface LandscapeTools {
  readonly book: { readonly open: boolean; readonly onToggle: () => void } | null;
  readonly onPortrait: () => void;
}

export interface PhoneChartToolbarProps {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly lastMinute: MinutePeriod;
  readonly drawingActive: boolean;
  readonly indicatorCount: number;
  readonly alertLineCount: number;
  readonly landscape: LandscapeTools | null;
  readonly onOpenIndicators: () => void;
  readonly onOpenPriceAlert: () => void;
  readonly onSelectPeriod: (period: Period) => void;
  readonly onToggleDrawing: () => void;
}

function revealPressedChip(nav: HTMLElement) {
  const chip = nav.querySelector("[aria-pressed='true']");
  if (chip === null || nav.clientWidth === 0) return;
  const frame = nav.getBoundingClientRect();
  const end = nav.querySelector(".phone-chart-more-wrap")?.getBoundingClientRect().left ?? frame.right;
  const box = chip.getBoundingClientRect();
  if (box.left < frame.left) nav.scrollLeft -= frame.left - box.left;
  else if (box.right > end) nav.scrollLeft += box.right - end;
}

export function PhoneChartToolbar({
  cellId,
  symbol,
  period,
  lastMinute,
  drawingActive,
  indicatorCount,
  alertLineCount,
  landscape,
  onOpenIndicators,
  onOpenPriceAlert,
  onSelectPeriod,
  onToggleDrawing,
}: PhoneChartToolbarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsWrapRef = useRef<HTMLDivElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const periodNavRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const nav = periodNavRef.current;
    if (nav === null) return;
    revealPressedChip(nav);
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(() => revealPressedChip(nav));
    resize.observe(nav);
    return () => resize.disconnect();
  }, [period]);

  const jumpBadge = useJumpBadge(cellId);
  const calOpen = useJumpCalendarOpen(cellId);
  const toggleCalendar = useJumpBadgeStore((s) => s.toggleCalendar);
  const inMinute = isMinutePeriod(period);
  const isIndex = isIndexCode(symbol);
  const replayMode = usePhoneReplayToolbarMode();
  const replayAvailable = replayMode !== null && !isIndex;
  const replayActive = replayMode === "explore" || replayMode === "tick";
  const showCalendarAction = isPastViewPeriod(period) && jumpBadge === null;

  const menuItems = useMemo<readonly MenuItem[]>(() => {
    const items: MenuItem[] = [
      ...MINUTE_PERIODS.map((candidate): MenuItem => ({
        kind: "radio",
        label: PERIOD_LABEL[candidate],
        value: candidate,
        checked: period === candidate,
        onSelect: () => {
          onSelectPeriod(candidate);
          setMoreOpen(false);
        },
      })),
      ...EXTRA_CALENDAR_PERIODS.map((candidate): MenuItem => ({
        kind: "radio",
        label: PERIOD_LABEL[candidate],
        value: candidate,
        checked: period === candidate,
        onSelect: () => {
          onSelectPeriod(candidate);
          setMoreOpen(false);
        },
      })),
    ];
    if (showCalendarAction) {
      items.push(
        { kind: "separator" },
        {
          kind: "action",
          label: "과거 날짜 선택",
          icon: <CalendarIcon size={16} />,
          onSelect: () => {
            setMoreOpen(false);
            toggleCalendar(cellId);
          },
        },
      );
    }
    return items;
  }, [period, onSelectPeriod, showCalendarAction, toggleCalendar, cellId]);

  const toggleReplay = () => {
    if (!replayAvailable) {
      useSelectionStore.getState().showToast("이 종목에서는 복기를 사용할 수 없습니다");
      return;
    }
    if (replayActive) {
      closeReplay(PHONE_SCOPE_KEY);
      return;
    }
    const targetCellId = getPhoneChart()?.snapshot.cellId ?? cellId;
    useReplayStore.getState().open(PHONE_SCOPE_KEY, targetCellId, symbol);
    useUiStore.getState().setBookReplay(true);
  };

  const alertLabel = alertLineCount > 0 ? `가격 알림선 (${alertLineCount})` : "가격 알림선";
  const downloadImage = () => void saveSnapshot(cellId, "download");
  const toolItems: readonly MenuItem[] = [
    { kind: "action", label: alertLabel, icon: <TargetIcon size={16} />, onSelect: onOpenPriceAlert },
    {
      kind: "check",
      label: "복기",
      checked: replayActive,
      disabled: !replayAvailable,
      onSelect: () => {
        setToolsOpen(false);
        toggleReplay();
      },
    },
    { kind: "action", label: "차트 이미지 내려받기", icon: <CameraIcon size={16} />, onSelect: downloadImage },
  ];

  return (
    <div className="phone-chart-toolbar" data-testid="phone-chart-toolbar">
      <nav ref={periodNavRef} aria-label="봉 주기" className="phone-chart-period-nav">
        <SlidingPlate />
        <button
          type="button"
          data-period-chip="minute"
          data-minute-period={inMinute ? period : lastMinute}
          aria-pressed={inMinute}
          className="num phone-chart-period-chip"
          onClick={() => {
            if (inMinute) {
              setMoreOpen((open) => !open);
              return;
            }
            setMoreOpen(false);
            onSelectPeriod(lastMinute);
          }}
        >
          {PERIOD_LABEL[inMinute ? period : lastMinute]}
        </button>
        {QUICK_CALENDAR_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            data-period-chip={chip}
            aria-pressed={period === chip}
            className="phone-chart-period-chip"
            onClick={() => {
              setMoreOpen(false);
              onSelectPeriod(chip);
            }}
          >
            {PERIOD_LABEL[chip]}
          </button>
        ))}
        <div ref={moreWrapRef} className="phone-chart-more-wrap">
          <button
            ref={moreBtnRef}
            type="button"
            className="phone-stock-icon-btn"
            data-testid="phone-chart-more-periods"
            aria-label="다른 주기"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <ChevronIcon size={16} />
          </button>
          {moreOpen && (
            <Menu
              root={moreWrapRef}
              placement="top"
              label="다른 주기"
              items={menuItems}
              onClose={(restore) => {
                setMoreOpen(false);
                if (restore) moreBtnRef.current?.focus();
              }}
              className="fixed max-h-[70vh] overflow-auto"
            />
          )}
        </div>
      </nav>

      <div className="phone-chart-toolbar-actions">
        <button
          type="button"
          className="phone-stock-icon-btn phone-stock-tool-btn"
          data-testid="phone-stock-indicator-btn"
          aria-label="지표"
          aria-haspopup="dialog"
          onClick={onOpenIndicators}
        >
          <IndicatorIcon size={18} />
          {indicatorCount > 0 && <span className="num phone-stock-ind-badge">{indicatorCount}</span>}
        </button>
        <button
          type="button"
          className="phone-stock-icon-btn phone-chart-tool-btn"
          aria-label="그리기"
          aria-pressed={drawingActive}
          onClick={onToggleDrawing}
        >
          <PenIcon size={16} />
        </button>
        {landscape === null ? (
          <div ref={toolsWrapRef}>
            <button
              type="button"
              className="phone-stock-icon-btn phone-chart-tool-btn"
              data-testid="phone-chart-more-tools"
              data-active={replayActive ? "" : undefined}
              aria-label={replayActive ? "더 보기 (복기 중)" : "더 보기"}
              aria-haspopup="menu"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((open) => !open)}
            >
              <MoreIcon size={18} />
            </button>
            {toolsOpen && (
              <Menu root={toolsWrapRef} placement="top" label="더 보기" items={toolItems} onClose={() => setToolsOpen(false)} />
            )}
          </div>
        ) : (
          <>
            <button
              type="button"
              className="phone-stock-icon-btn phone-stock-tool-btn"
              data-testid="phone-stock-alert-btn"
              aria-label={alertLabel}
              aria-pressed={alertLineCount > 0}
              onClick={onOpenPriceAlert}
            >
              <TargetIcon size={18} />
            </button>
            <button
              type="button"
              className="phone-stock-icon-btn phone-chart-tool-btn"
              aria-label="차트 이미지 내려받기"
              onClick={downloadImage}
            >
              <CameraIcon size={16} />
            </button>
          </>
        )}
        {landscape !== null && landscape.book !== null && (
          <button
            type="button"
            className="phone-stock-icon-btn phone-chart-tool-btn"
            aria-label="호가 띠"
            aria-pressed={landscape.book.open}
            onClick={landscape.book.onToggle}
          >
            <BookIcon size={16} />
          </button>
        )}
        {landscape !== null && (
          <button
            type="button"
            className="phone-stock-icon-btn phone-chart-tool-btn"
            aria-label="세로로"
            onClick={landscape.onPortrait}
          >
            <CollapseIcon size={16} />
          </button>
        )}
      </div>

      {showCalendarAction && calOpen && (
        <CellJumpCalendar cellId={cellId} anchor={moreBtnRef} selectedDate={null} />
      )}
    </div>
  );
}
