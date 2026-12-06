import { ownsChartKeyboard } from "./overlay/topLayer";
import { useEffect } from "react";
import type { Period } from "../api/generated/Period";
import type { WindowId } from "../layout/kinds";
import { matchHotkey } from "../lib/hotkeys";
import { isTypingTarget } from "../lib/typingTarget";
import { DESKTOP_QUERY } from "../lib/media";
import { openIndicatorAdd } from "./indicator-command/open";
import { PERIODS } from "../lib/symbol";
import { chartWindows, useLayoutStore } from "../stores/layout";
import { useJumpBadgeStore } from "../stores/jumpBadge";
import { periodTargetCellId, periodTargetChart, useSelectionStore } from "../stores/selection";
import { pressScale } from "./indicator-dialog/compareForm";
import { exitCellJumpMode, stepCellJumpDate } from "./jump/jumpDateAction";
import { jumpToBar } from "./jump/jumpToBar";
import { saveSnapshot } from "./snapshot/saveSnapshot";
import { openSystemSettings } from "./system-settings/open";
import { wizardVisible, useWizardStore } from "./setup-wizard/wizardOpen";
import { getPhoneChart, getPhoneSurface } from "./surface/surfacePort";
import { useAccountStore } from "../stores/account";
import { currentActionKeys } from "../stores/ui";

const CHART_CELL = "section[aria-label^='칸 ']";

function opensHotkeySheet(e: KeyboardEvent): boolean {
  return e.code === "Slash" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof Element && e.target.closest(CHART_CELL));
}

interface ChartHotkeyTarget {
  readonly cellId: WindowId;
  openIndicators(): void;
  setPeriod(period: Period): void;
  stepPeriod(step: -1 | 1): void;
  toggleLog(): void;
  readonly showWatchlist?: () => void;
}

function nextSteppedPeriod(current: Period, step: -1 | 1): Period | undefined {
  const index = PERIODS.indexOf(current);
  return PERIODS[Math.min(PERIODS.length - 1, Math.max(0, index + step))];
}

function resolveChartHotkeyTarget(
  sel: ReturnType<typeof useSelectionStore.getState>,
): ChartHotkeyTarget | null {
  if (getPhoneSurface() !== null) {
    const phoneChart = getPhoneChart();
    if (!phoneChart) return null;
    return {
      cellId: phoneChart.snapshot.cellId,
      openIndicators: () => phoneChart.openIndicators(),
      setPeriod: (period) => phoneChart.setPeriod(period),
      stepPeriod: (step) => {
        const next = nextSteppedPeriod(phoneChart.snapshot.period, step);
        if (next) phoneChart.setPeriod(next);
      },
      toggleLog: () => phoneChart.setScale(phoneChart.snapshot.scale === "log" ? "normal" : "log"),
    };
  }
  const layout = useLayoutStore.getState();
  const cellId = sel.activeCell;
  const cell = chartWindows(layout.layout).find((c) => c.id === cellId);
  if (!cell) return null;
  return {
    cellId,
    openIndicators: () => openIndicatorAdd(cellId),
    setPeriod: (period) => layout.setPeriod(periodTargetCellId(layout.layout, sel), period),
    stepPeriod: (step) => {
      const target = periodTargetChart(layout.layout, sel);
      const next = nextSteppedPeriod(target.period, step);
      if (next) layout.setPeriod(target.id, next);
    },
    toggleLog: () => {
      const next = pressScale(cell.chartSettings, "log");
      if (next) layout.setScale(cellId, next);
    },
    showWatchlist: () => layout.showWindow("watchlist"),
  };
}

export function useHotkeys(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      if (wizardVisible(useAccountStore.getState().status, useWizardStore.getState().open)) return;
      const sel = useSelectionStore.getState();
      if (sel.dialog) {
        if (e.key === "Escape") sel.closeDialog();
        return;
      }
      if (isTypingTarget(e.target)) return;
      if (opensHotkeySheet(e)) {
        e.preventDefault();
        return sel.openHotkeySheet();
      }
      const action = matchHotkey(e, matchMedia(DESKTOP_QUERY).matches ? "desktop" : "phone", currentActionKeys());
      if (!action) return;
      if (action.kind === "systemSettings") {
        e.preventDefault();
        return openSystemSettings();
      }
      if (action.kind === "search") {
        e.preventDefault();
        return sel.openSearch();
      }
      const target = resolveChartHotkeyTarget(sel);
      if (!target) return;
      if (action.kind === "showWatchlist") {
        if (!target.showWatchlist) return;
        e.preventDefault();
        return target.showWatchlist();
      }
      e.preventDefault();
      switch (action.kind) {
        case "indicators":
          return target.openIndicators();
        case "period":
          return target.setPeriod(action.period);
        case "periodStep":
          return target.stepPeriod(action.step);
        case "snapshot":
          return saveSnapshot(target.cellId, action.mode);
        case "jump":
          return void jumpToBar(target.cellId);
        case "jumpDayStep":
          return void stepCellJumpDate(target.cellId, action.dir);
        case "jumpCalendar":
          return useJumpBadgeStore.getState().toggleCalendar(target.cellId);
        case "jumpLive":
          return exitCellJumpMode(target.cellId);
        case "toggleLog":
          return target.toggleLog();
        default: {
          const _exhaustive: never = action;
          return _exhaustive;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
