import { ownsChartKeyboard } from "./overlay/topLayer";
import { useEffect } from "react";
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

/** 화면 전체의 단축키. 대화상자가 열려 있거나 입력칸에 초점이 있으면 쓰지 않는다. */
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
      e.preventDefault();
      if (action.kind === "systemSettings") return openSystemSettings();
      if (action.kind === "search") return sel.openSearch();
      if (getPhoneSurface() !== null) {
        const phoneChart = getPhoneChart();
        if (!phoneChart) return;
        const phoneCellId = phoneChart.snapshot.cellId;
        switch (action.kind) {
          case "indicators":
            return phoneChart.openIndicators();
          case "showWatchlist":
            return;
          case "period":
            return phoneChart.setPeriod(action.period);
          case "periodStep": {
            const i = PERIODS.indexOf(phoneChart.snapshot.period);
            const next = PERIODS[Math.min(PERIODS.length - 1, Math.max(0, i + action.step))];
            if (next) phoneChart.setPeriod(next);
            return;
          }
          case "snapshot":
            return saveSnapshot(phoneCellId, action.mode);
          case "jump":
            return void jumpToBar(phoneCellId);
          case "jumpDayStep":
            return void stepCellJumpDate(phoneCellId, action.dir);
          case "jumpCalendar":
            return useJumpBadgeStore.getState().toggleCalendar(phoneCellId);
          case "jumpLive":
            return exitCellJumpMode(phoneCellId);
          case "toggleLog":
            return phoneChart.setScale(phoneChart.snapshot.scale === "log" ? "normal" : "log");
          default: {
            const _exhaustive: never = action;
            return _exhaustive;
          }
        }
      }
      const layout = useLayoutStore.getState();
      const cellId = sel.activeCell;
      const cell = chartWindows(layout.layout).find((c) => c.id === cellId);
      if (!cell) return;
      switch (action.kind) {
        case "indicators":
          return openIndicatorAdd(cellId);
        case "showWatchlist":
          return layout.showWindow("watchlist");
        case "period":
          return layout.setPeriod(periodTargetCellId(layout.layout, sel), action.period);
        case "periodStep": {
          const target = periodTargetChart(layout.layout, sel);
          const i = PERIODS.indexOf(target.period);
          const next = PERIODS[Math.min(PERIODS.length - 1, Math.max(0, i + action.step))];
          return next && layout.setPeriod(target.id, next);
        }
        case "snapshot":
          return saveSnapshot(cellId, action.mode);
        case "jump":
          return void jumpToBar(cellId);
        case "jumpDayStep":
          return void stepCellJumpDate(cellId, action.dir);
        case "jumpCalendar":
          return useJumpBadgeStore.getState().toggleCalendar(cellId);
        case "jumpLive":
          return exitCellJumpMode(cellId);
        case "toggleLog": {
          const next = pressScale(cell.chartSettings, "log");
          return next && layout.setScale(cellId, next);
        }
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
