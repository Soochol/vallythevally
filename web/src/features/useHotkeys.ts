import { ownsChartKeyboard } from "../ui/topLayer";
import { useEffect } from "react";
import { matchHotkey } from "../lib/hotkeys";
import { isTypingTarget } from "../lib/typingTarget";
import { DESKTOP_QUERY } from "../lib/media";
import { useJumpBadgeStore } from "../stores/jumpBadge";
import { useSelectionStore } from "../stores/selection";
import { exitCellJumpMode, stepCellJumpDate } from "./jump/jumpDateAction";
import { jumpToBar } from "./jump/jumpToBar";
import { saveSnapshot } from "./snapshot/saveSnapshot";
import { layoutMenu } from "./layouts/presentation";
import { openSystemSettings } from "./system-settings/open";
import { wizardVisible, useWizardStore } from "../stores/setupWizardOpen";
import { getWorkspaceSurface } from "./surface/workspaceSurface";
import { useAccountStore } from "../stores/account";
import { currentActionKeys } from "../stores/ui";
import { activeTapeMatrixWindow, tapeCellSearchTarget } from "./tape-matrix/tapeCellSearch";

const CHART_CELL = "section[aria-label^='칸 '], [data-legend-head]";

function opensHotkeySheet(e: KeyboardEvent): boolean {
  return e.code === "Slash" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof Element && e.target.closest(CHART_CELL));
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
      if (action.kind === "overview") {
        e.preventDefault();
        return layoutMenu.toggle();
      }
      if (action.kind === "search") {
        e.preventDefault();
        const tapeWindow = activeTapeMatrixWindow();
        return tapeWindow === null ? sel.openSearch() : sel.openTapeCellSearch(tapeCellSearchTarget(tapeWindow));
      }
      const surface = getWorkspaceSurface();
      const target = surface.activeChart();
      if (!target) return;
      if (action.kind === "showWatchlist") {
        if (!surface.supportsWatchlistWindow) return;
        e.preventDefault();
        return surface.showWatchlist();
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
