import { useMemo, useSyncExternalStore } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { PERIODS } from "../../lib/symbol";
import { type ChartWindowState, chartWindows, type SymbolTarget, useLayoutStore } from "../../stores/layout";
import { periodTargetCellId, periodTargetChart, useSelectionStore } from "../../stores/selection";
import { openIndicatorAdd } from "../indicator-command/open";
import { pressScale } from "../indicator-dialog/compareForm";
import {
  getPhoneChart,
  getPhoneSurface,
  subscribeSurfacePort,
  useIsPhoneSurface,
  usePhoneChartSnapshot,
} from "./surfacePort";

export interface WorkspaceChartTarget {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly link: ChartWindowState["link"];
  openIndicators(): void;
  setPeriod(period: Period): void;
  stepPeriod(step: -1 | 1): void;
  toggleLog(): void;
}

export interface WorkspaceSurface {
  readonly kind: "phone" | "desktop";
  readonly supportsWindowLayout: boolean;
  readonly supportsCompare: boolean;
  readonly supportsWatchlistWindow: boolean;
  openStock(target: SymbolTarget): boolean;
  openScreener(): void;
  showWatchlist(): void;
  activeChart(preferredCellId?: WindowId): WorkspaceChartTarget | null;
}

export interface ReplayChartCandidate {
  readonly id: WindowId;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly link: ChartWindowState["link"];
}

function nextSteppedPeriod(current: Period, step: -1 | 1): Period | undefined {
  const index = PERIODS.indexOf(current);
  return PERIODS[Math.min(PERIODS.length - 1, Math.max(0, index + step))];
}

function createPhoneWorkspaceSurface(): WorkspaceSurface {
  return {
    kind: "phone",
    supportsWindowLayout: false,
    supportsCompare: false,
    supportsWatchlistWindow: false,
    openStock: (target) => {
      const surface = getPhoneSurface();
      if (!surface) return false;
      surface.openStock(target);
      return true;
    },
    openScreener: () => {
      getPhoneSurface()?.openScreener();
    },
    showWatchlist: () => {},
    activeChart: () => {
      const phoneChart = getPhoneChart();
      if (!phoneChart) return null;
      return {
        cellId: phoneChart.snapshot.cellId,
        symbol: phoneChart.snapshot.symbol,
        period: phoneChart.snapshot.period,
        link: null,
        openIndicators: () => phoneChart.openIndicators(),
        setPeriod: (period) => phoneChart.setPeriod(period),
        stepPeriod: (step) => {
          const next = nextSteppedPeriod(phoneChart.snapshot.period, step);
          if (next) phoneChart.setPeriod(next);
        },
        toggleLog: () =>
          phoneChart.setScale(phoneChart.snapshot.scale === "log" ? "normal" : "log"),
      };
    },
  };
}

function createDesktopWorkspaceSurface(): WorkspaceSurface {
  return {
    kind: "desktop",
    supportsWindowLayout: true,
    supportsCompare: true,
    supportsWatchlistWindow: true,
    openStock: () => false,
    openScreener: () => {
      const selection = useSelectionStore.getState();
      useLayoutStore.getState().showWindow("screener", undefined, { activeWindow: selection.activeCell });
    },
    showWatchlist: () => {
      useLayoutStore.getState().showWindow("watchlist", undefined, {
        activeWindow: useSelectionStore.getState().activeCell,
      });
    },
    activeChart: (preferredCellId) => {
      const sel = useSelectionStore.getState();
      const layout = useLayoutStore.getState();
      const cellId = preferredCellId ?? sel.activeCell;
      const cell = chartWindows(layout.layout).find((candidate) => candidate.id === cellId);
      if (!cell) return null;
      return {
        cellId: cell.id,
        symbol: cell.symbol,
        period: cell.period,
        link: cell.link,
        openIndicators: () => openIndicatorAdd(cell.id),
        setPeriod: (period) => layout.setPeriod(periodTargetCellId(layout.layout, sel), period),
        stepPeriod: (step) => {
          const target = periodTargetChart(layout.layout, sel);
          const next = nextSteppedPeriod(target.period, step);
          if (next) layout.setPeriod(target.id, next);
        },
        toggleLog: () => {
          const next = pressScale(cell.chartSettings, "log");
          if (next) layout.setScale(cell.id, next);
        },
      };
    },
  };
}

const PHONE_WORKSPACE_SURFACE = createPhoneWorkspaceSurface();
const DESKTOP_WORKSPACE_SURFACE = createDesktopWorkspaceSurface();

export function getWorkspaceSurface(): WorkspaceSurface {
  return getPhoneSurface() !== null ? PHONE_WORKSPACE_SURFACE : DESKTOP_WORKSPACE_SURFACE;
}

export function useWorkspaceSurface(): WorkspaceSurface {
  return useSyncExternalStore(
    subscribeSurfacePort,
    getWorkspaceSurface,
    () => DESKTOP_WORKSPACE_SURFACE,
  );
}

const EMPTY_REPLAY_CHARTS: readonly ReplayChartCandidate[] = [];

export function useWorkspaceReplayCharts(): readonly ReplayChartCandidate[] {
  const onPhone = useIsPhoneSurface();
  const phoneChart = usePhoneChartSnapshot();
  const layout = useLayoutStore((s) => s.layout);

  return useMemo(() => {
    if (onPhone) {
      if (phoneChart === null) return EMPTY_REPLAY_CHARTS;
      return [
        {
          id: phoneChart.cellId,
          symbol: phoneChart.symbol,
          period: phoneChart.period,
          link: null,
        },
      ];
    }
    return chartWindows(layout).map((cell) => ({
      id: cell.id,
      symbol: cell.symbol,
      period: cell.period,
      link: cell.link,
    }));
  }, [onPhone, phoneChart, layout]);
}
