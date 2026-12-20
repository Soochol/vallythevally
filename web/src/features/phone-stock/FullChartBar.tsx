import { useMemo, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import { MINUTE_PERIODS, PERIOD_LABEL } from "../../lib/symbol";
import {
  ChevronIcon,
  CloseIcon,
  IndicatorIcon,
  MenuIcon,
  PenIcon,
} from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";

const FULL_CHART_PERIODS: readonly Period[] = [...MINUTE_PERIODS, "D", "W", "M", "Q", "Y"];

export interface FullChartBarProps {
  readonly displayName: string;
  readonly period: Period;
  readonly indicatorCount: number;
  readonly drawingActive: boolean;
  readonly onOpenMenu: () => void;
  readonly onOpenSearch: () => void;
  readonly onSelectPeriod: (period: Period) => void;
  readonly onOpenIndicators: () => void;
  readonly onToggleDrawing: () => void;
  readonly onCloseChart: () => void;
}

export function FullChartBar({
  displayName,
  period,
  indicatorCount,
  drawingActive,
  onOpenMenu,
  onOpenSearch,
  onSelectPeriod,
  onOpenIndicators,
  onToggleDrawing,
  onCloseChart,
}: FullChartBarProps) {
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  const periodMenuRootRef = useRef<HTMLDivElement | null>(null);
  const periodBtnRef = useRef<HTMLButtonElement | null>(null);

  const periodItems = useMemo<readonly MenuItem[]>(
    () =>
      FULL_CHART_PERIODS.map((candidate): MenuItem => ({
        kind: "radio",
        label: PERIOD_LABEL[candidate],
        value: candidate,
        checked: period === candidate,
        onSelect: () => {
          onSelectPeriod(candidate);
          setPeriodMenuOpen(false);
        },
      })),
    [period, onSelectPeriod],
  );

  return (
    <div className="phone-stock-fullchart-bar" data-testid="phone-full-chart-head">
      <button
        type="button"
        className="phone-stock-icon-btn"
        aria-label="메뉴"
        aria-haspopup="dialog"
        data-testid="phone-menu-button"
        onClick={onOpenMenu}
      >
        <MenuIcon size={20} />
      </button>
      <button
        type="button"
        className="phone-stock-fullchart-symbol"
        data-testid="phone-full-chart-symbol"
        aria-haspopup="dialog"
        onClick={onOpenSearch}
      >
        <span className="truncate">{displayName}</span>
      </button>
      <div ref={periodMenuRootRef} className="phone-stock-fullchart-period-wrap">
        <button
          ref={periodBtnRef}
          type="button"
          className="phone-stock-fullchart-chip"
          data-testid="phone-full-chart-period"
          aria-label={`주기 ${PERIOD_LABEL[period]}`}
          aria-haspopup="menu"
          aria-expanded={periodMenuOpen}
          onClick={() => setPeriodMenuOpen((prev) => !prev)}
        >
          <span className="num">{PERIOD_LABEL[period]}</span>
          <ChevronIcon size={10} />
        </button>
        {periodMenuOpen && (
          <Menu
            root={periodMenuRootRef}
            placement="bottom"
            label="봉 주기"
            items={periodItems}
            onClose={(restore) => {
              setPeriodMenuOpen(false);
              if (restore) periodBtnRef.current?.focus();
            }}
            className="fixed max-h-[70vh] overflow-auto"
          />
        )}
      </div>
      <button
        type="button"
        className="phone-stock-icon-btn phone-stock-fullchart-ind"
        aria-label="지표"
        aria-haspopup="dialog"
        onClick={onOpenIndicators}
      >
        <IndicatorIcon size={16} />
        {indicatorCount > 0 && (
          <span className="num phone-period-ind-count">{indicatorCount}</span>
        )}
      </button>
      <button
        type="button"
        className="phone-stock-icon-btn phone-stock-fullchart-draw"
        aria-label="그리기"
        aria-pressed={drawingActive}
        onClick={onToggleDrawing}
      >
        <PenIcon size={16} />
      </button>
      <button
        type="button"
        className="phone-stock-icon-btn"
        aria-label="전체 차트 닫기"
        onClick={onCloseChart}
      >
        <CloseIcon size={18} />
      </button>
    </div>
  );
}
