import { useMemo, useRef, useState } from "react";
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
import { CalendarIcon, CameraIcon, ChevronIcon, ClockIcon, IndicatorIcon, PenIcon, TargetIcon } from "../../ui/icons";
import { usePhoneReplayToolbarMode } from "../book-replay/replayControls";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { Menu, type MenuItem } from "../menu/Menu";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { getPhoneChart } from "../surface/surfacePort";
import { CellJumpCalendar } from "../workspace/ChartJumpChip";

const QUICK_CALENDAR_CHIPS = ["D", "W", "M"] as const satisfies readonly CalendarPeriod[];
const EXTRA_CALENDAR_PERIODS = ["Q", "Y"] as const satisfies readonly CalendarPeriod[];

export interface PhoneChartToolbarProps {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly lastMinute: MinutePeriod;
  readonly drawingActive: boolean;
  readonly indicatorCount: number;
  readonly alertLineCount: number;
  readonly onOpenIndicators: () => void;
  readonly onOpenPriceAlert: () => void;
  readonly onSelectPeriod: (period: Period) => void;
  readonly onToggleDrawing: () => void;
}

export function PhoneChartToolbar({
  cellId,
  symbol,
  period,
  lastMinute,
  drawingActive,
  indicatorCount,
  alertLineCount,
  onOpenIndicators,
  onOpenPriceAlert,
  onSelectPeriod,
  onToggleDrawing,
}: PhoneChartToolbarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);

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

  return (
    <div className="phone-chart-toolbar" data-testid="phone-chart-toolbar">
      <nav aria-label="봉 주기" className="phone-chart-period-nav">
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
        <button
          type="button"
          className="phone-stock-icon-btn phone-stock-tool-btn"
          data-testid="phone-stock-alert-btn"
          aria-label={alertLineCount > 0 ? `가격 알림선 (${alertLineCount})` : "가격 알림선"}
          aria-pressed={alertLineCount > 0}
          onClick={onOpenPriceAlert}
        >
          <TargetIcon size={18} />
        </button>
        <button
          type="button"
          className="phone-stock-icon-btn phone-chart-tool-btn"
          data-testid="phone-replay-toggle"
          aria-label="복기"
          aria-pressed={replayActive}
          disabled={!replayAvailable}
          onClick={toggleReplay}
        >
          <ClockIcon size={16} />
        </button>
        <button
          type="button"
          className="phone-stock-icon-btn phone-chart-tool-btn"
          aria-label="차트 이미지 내려받기"
          onClick={() => void saveSnapshot(cellId, "download")}
        >
          <CameraIcon size={16} />
        </button>
      </div>

      {showCalendarAction && calOpen && (
        <CellJumpCalendar cellId={cellId} anchor={moreBtnRef} selectedDate={null} />
      )}
    </div>
  );
}
