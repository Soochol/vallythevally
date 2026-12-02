import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { appliedThemeStyle, DEFAULT_THEME_STYLE, subscribeTheme } from "../../persist/theme";
import { fitCanvas } from "../../layout/canvas/arrange";
import { workArea } from "../../layout/canvas/geometry";
import { placementForMode } from "../../layout/modes";
import { carryRatios } from "../../layout/dock/carry";
import { fitDock } from "../../layout/dock/fit";
import { drawDock, layoutDock, type DockSpace } from "../../layout/dock/geometry";
import { findJunctions } from "../../layout/dock/junction";
import type { DockPlacement } from "../../layout/placement";
import { groupOfWindow, listGroups } from "../../layout/dock/tree";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore, windowRefs } from "../../stores/layout";
import { touchWindow, windowIdFromTarget } from "../../stores/activeWindow";
import { cancelChartHover, hoverChartActivate, installChartHoverTracker } from "../../stores/chartHover";
import { useSelectionStore } from "../../stores/selection";
import { useLadderDensity, useUiStore } from "../../stores/ui";
import { CanvasWorkspace } from "./CanvasWorkspace";
import { canvasPanelId } from "./canvasInteraction";
import { Divider } from "./Divider";
import { DockJunction } from "./DockJunction";
import { DockDropPreview } from "./DockDropPreview";
import { DockFloats } from "./DockFloats";
import { DockTabGhost } from "./DockTabGhost";
import { DockGroup } from "./DockGroup";
import { DockTabMenu } from "./DockTabMenu";
import { SymbolDragOverlay } from "./SymbolDragOverlay";
import { floatPanelId, useDockInteraction } from "./dockInteraction";
import { useDockMaximize } from "./useDockMaximize";
import { WindowHost } from "./WindowHost";
import { dockGapForStyle, useElementSize } from "./size";

const FOLD_NOTICE = "자리가 좁아 창 묶음 일부를 탭으로 접었습니다 · 창을 넓히면 돌아옵니다";

function isChartActivationPointer(event: PointerEvent, targetId: WindowId | null): targetId is WindowId {
  if (event.pointerType === "touch" || event.button !== 0 || targetId === null) return false;
  if (!(event.target instanceof Element) || event.target.closest("[popover]") !== null) return false;
  if (!useLayoutStore.getState().layout.windows.some((w) => w.id === targetId && w.kind === "chart")) return false;
  if (event.target.closest("[data-chart-overlay-host], [role='tab'][data-window-id]") !== null) return true;
  return event.target.closest("[data-window-header]") !== null && event.target.closest("button") === null;
}

export function Workspace() {
  const root = useRef<HTMLElement>(null);
  const parking = useRef<HTMLDivElement>(null);
  const area = useElementSize(root);
  const mode = useUiStore((s) => s.prefs.layoutMode);
  const placement = useLayoutStore((s) => s.layout.placement);
  const canvasArea = useMemo(() => area && workArea(area.w, area.h), [area]);
  const windows = useLayoutStore((s) => s.layout.windows);
  const saved = useLayoutStore((s) => s.layout.placement.dock);
  const density = useLadderDensity();
  const refs = useMemo(() => windowRefs(windows, density), [windows, density]);
  const dock = useMemo(() => fitDock(saved, refs), [saved, refs]);
  const themeStyle = useSyncExternalStore(subscribeTheme, () => appliedThemeStyle(), () => DEFAULT_THEME_STYLE);
  const dockGap = dockGapForStyle(themeStyle);
  const settledPlacement = useMemo(
    () => ((mode === "canvas" || (placement.dock === null && placement.canvas !== null)) && canvasArea && area
      ? placementForMode(placement, refs, mode, { dock: { area, gap: dockGap }, canvas: canvasArea })
      : null),
    [mode, placement, refs, area, dockGap, canvasArea],
  );
  const canvas = useMemo(
    () => (canvasArea ? fitCanvas(settledPlacement?.canvas ?? placement.canvas, refs, canvasArea) : null),
    [settledPlacement, placement.canvas, refs, canvasArea],
  );
  const [draft, setDraft] = useState<DockPlacement | null>(null);
  const [pick, setPick] = useState<WindowId | null>(null);
  const space: DockSpace | null = useMemo(() => area && { area, gap: dockGap, windows: refs }, [area, dockGap, refs]);
  const drawn = useMemo(() => (space && mode === "dock" ? drawDock(dock, space, pick) : { dock, folds: 0 }), [dock, space, mode, pick]);
  const interaction = useDockInteraction({ root, dock: drawn.dock, saved: dock, space, enabled: mode === "dock", onPick: setPick });
  const pending = draft ?? interaction.shown;
  const shown = useMemo(() => (space && pending !== drawn.dock ? drawDock(pending, space, pick).dock : pending), [pending, drawn.dock, space, pick]);
  const maximize = useDockMaximize({ dock: drawn.dock, enabled: mode === "dock", dragging: interaction.dragging });
  const activeCell = useSelectionStore((s) => s.activeCell);
  const shownCharts = useMemo(() => [...listGroups(drawn.dock.root).filter((group) => maximize.maximized === null || group.id === maximize.maximized).map((group) => group.active), ...drawn.dock.floats.map((float) => float.window)].filter((id) => windows.some((w) => w.id === id && w.kind === "chart")), [drawn.dock, windows, maximize.maximized]);
  const folded = drawn.folds > 0;
  const commitRatios = (next: DockPlacement, from: DockPlacement) => useLayoutStore.getState().setDock(carryRatios(dock, from, next));

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const stopHoverTrack = installChartHoverTracker();
    const onPointerDown = (event: PointerEvent) => {
      const targetId = windowIdFromTarget(event.target);
      if (targetId !== null) touchWindow(targetId);
      const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
      if (hoveredCell !== null && targetId !== hoveredCell) clearHoveredCell();
      if (isChartActivationPointer(event, targetId)) hoverChartActivate(targetId, event.clientY);
      else cancelChartHover();
    };
    element.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      stopHoverTrack();
      element.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  useEffect(() => {
    if (folded) useSelectionStore.getState().showToast(FOLD_NOTICE);
  }, [folded]);

  useEffect(() => {
    if (mode === "dock" && saved && dock !== saved) useLayoutStore.getState().settleDock(dock);
  }, [dock, saved, mode]);

  useEffect(() => {
    if (mode !== "dock") return;
    const selection = useSelectionStore.getState();
    const [first] = shownCharts;
    if (first && !shownCharts.includes(activeCell)) selection.setActiveCell(first);
    else if (selection.hoveredCell !== null && !shownCharts.includes(selection.hoveredCell)) selection.clearHoveredCell(selection.hoveredCell);
    return useSelectionStore.subscribe((state, previous) => {
      if (state.hoveredCell !== previous.hoveredCell && state.hoveredCell !== null && !shownCharts.includes(state.hoveredCell)) {
        state.clearHoveredCell(state.hoveredCell);
      }
    });
  }, [shownCharts, activeCell, mode]);

  useLayoutEffect(() => {
    const state = useLayoutStore.getState();
    state.setWorkspaceArea(area);
    state.setCanvasArea(mode === "canvas" ? canvasArea : null);
    if (settledPlacement) state.settlePlacement(settledPlacement, { dirty: false });
  }, [mode, canvasArea, area, settledPlacement]);
  useLayoutEffect(() => () => {
    const state = useLayoutStore.getState();
    state.setWorkspaceArea(null);
    state.setCanvasArea(null);
  }, []);

  const boxes = space && layoutDock(shown.root, space.area, space.gap);
  const maximizedGroup = boxes?.groups.find(({ group }) => group.id === maximize.maximized);
  const preview = interaction.preview;
  return (
    <main ref={root} aria-label="작업 영역" className="workspace" data-dock-dragging={interaction.dragging ? "" : undefined} onLostPointerCapture={interaction.lostCapture}>
      {mode === "canvas" && canvas && canvasArea ? <CanvasWorkspace canvas={canvas} windows={windows} refs={refs} area={canvasArea} /> : null}
      {mode === "dock" && boxes?.groups.map(({ group, rect }, index) => (maximizedGroup && group.id !== maximizedGroup.group.id ? null : <DockGroup key={group.id} group={group} rect={maximizedGroup && space ? { x: 0, y: 0, w: space.area.w, h: space.area.h } : rect} number={index + 1} interaction={interaction} maximized={maximizedGroup !== undefined} onToggleMaximize={() => maximize.toggle(group.id)} />))}
      {mode === "dock" && space && !maximizedGroup && boxes?.gutters.map((box) => <Divider key={box.path.join("-") || "root"} box={box} dock={drawn.dock} space={space} onDraft={setDraft} onCommit={commitRatios} />)}
      {mode === "dock" && space && !maximizedGroup && boxes && findJunctions(boxes).map((junction) => <DockJunction key={`${junction.rowPath.join("-")}|${junction.columnPath.join("-")}`} junction={junction} layout={boxes} dock={drawn.dock} space={space} onDraft={setDraft} onCommit={commitRatios} />)}
      {mode === "dock" && area && <DockFloats dock={shown} windows={windows} area={area} interaction={interaction} />}
      <div ref={parking} hidden inert />
      {windows.map((window) => {
        const group = groupOfWindow(shown.root, window.id);
        const panel = mode === "canvas"
          ? (canvas && canvasArea ? canvasPanelId(window.id) : null)
          : boxes
            ? (shown.floats.some((float) => float.window === window.id)
                ? floatPanelId(window.id)
                : group?.active === window.id && (!maximizedGroup || group.id === maximizedGroup.group.id)
                  ? `window-panel-${group.id}`
                  : null)
            : null;
        return <WindowHost key={window.id} window={window} panel={panel} parking={parking} />;
      })}
      {mode === "dock" && interaction.dragging && <div className="dock-input-shield" data-cursor={interaction.dragCursor ?? undefined} aria-hidden="true" />}
      {mode === "dock" && preview && preview.kind !== "unchanged" && <DockDropPreview preview={preview} />}
      {mode === "dock" && interaction.grab && <DockTabGhost grab={interaction.grab} />}
      <SymbolDragOverlay />
      <div role="status" className="sr-only">{mode === "dock" && preview && preview.kind !== "unchanged" ? preview.label : ""}</div>
      {mode === "dock" && interaction.menu && space && <DockTabMenu key={interaction.menu.window} interaction={interaction} dock={drawn.dock} root={root} maximized={maximize.maximized} onToggleMaximize={maximize.toggle} />}
    </main>
  );
}
