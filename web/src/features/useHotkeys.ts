import { ownsChartKeyboard } from "../ui/topLayer";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { matchHotkey } from "../lib/hotkeys";
import { isTypingTarget } from "../lib/typingTarget";
import { DESKTOP_QUERY } from "../lib/media";
import { useJumpBadgeStore } from "../stores/jumpBadge";
import { cellDrawing, useDrawingSession } from "../stores/drawingSession";
import { useSelectionStore } from "../stores/selection";
import { exitCellJumpMode, stepCellJumpDate } from "./jump/jumpDateAction";
import { jumpToBar } from "./jump/jumpToBar";
import { saveSnapshot } from "./snapshot/saveSnapshot";
import { layoutMenu } from "./layouts/presentation";
import { openSystemSettings } from "./system-settings/open";
import { activeWindowId } from "../stores/activeWindow";
import { toggleCodePanel } from "./code-panel/toggleCodePanel";
import { runSearchCommand } from "./commands/runSearchCommand";
import { enlargeWindow, pressReplayToggle } from "./workspace/windowKeyTargets";
import { getWorkspaceSurface } from "./surface/workspaceSurface";
import { currentActionKeys } from "../stores/ui";
import { activeTapeMatrixWindow, tapeCellSearchTarget } from "./tape-matrix/tapeCellSearch";

const CHART_CELL = "section[aria-label^='칸 '], [data-legend-head]";

function opensHotkeySheet(e: KeyboardEvent): boolean {
  if (e.code !== "Slash" || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  const inChart = e.target instanceof Element && e.target.closest(CHART_CELL) !== null;
  return !(inChart && cellDrawing(useDrawingSession.getState(), useSelectionStore.getState().activeCell).editor);
}

const inCodePanel = (target: EventTarget | null): boolean => target instanceof Element && target.closest(".code-split") !== null;

export function useHotkeys(enabled: boolean) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const go = useRef(navigate);
  go.current = navigate;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      const sel = useSelectionStore.getState();
      if (sel.dialog) {
        if (e.key === "Escape") sel.closeDialog();
        return;
      }
      const typing = isTypingTarget(e.target);
      if (typing && !inCodePanel(e.target)) return;
      if (!typing && opensHotkeySheet(e)) {
        e.preventDefault();
        return sel.openHotkeySheet();
      }
      const action = matchHotkey(e, matchMedia(DESKTOP_QUERY).matches ? "desktop" : "phone", currentActionKeys());
      if (!action || (typing && action.kind !== "codePanel")) return;
      if (action.kind === "codePanel") {
        e.preventDefault();
        return toggleCodePanel("workspace");
      }
      if (action.kind === "command") {
        e.preventDefault();
        return void runSearchCommand(action.command, { cellId: sel.activeCell, queryClient, navigate: (path) => void go.current(path) });
      }
      if (action.kind === "enlargeWindow") {
        e.preventDefault();
        return enlargeWindow(activeWindowId() ?? sel.activeCell);
      }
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
        case "bookReplay":
          return pressReplayToggle(target.cellId);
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
  }, [enabled, queryClient]);
}
