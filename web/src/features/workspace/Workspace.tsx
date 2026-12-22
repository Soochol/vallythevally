import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fitCanvas } from "../../layout/canvas/arrange";
import { workArea } from "../../layout/canvas/geometry";
import { placementForMode } from "../../layout/modes";
import { carryRatios } from "../../layout/dock/carry";
import { fitDock } from "../../layout/dock/fit";
import { floatOfWindow } from "../../layout/dock/floats";
import { drawDock, layoutDock, type DockSpace } from "../../layout/dock/geometry";
import { findJunctions } from "../../layout/dock/junction";
import type { DockPlacement } from "../../layout/placement";
import { groupOfWindow, listGroups } from "../../layout/dock/tree";
import type { WindowId } from "../../layout/kinds";
import { useScrollbarWidth } from "../../lib/scrollbarWidth";
import { useLayoutStore, windowRefs } from "../../stores/layout";
import { touchWindow, windowIdFromTarget } from "../../stores/activeWindow";
import { useSelectionStore } from "../../stores/selection";
import { useDensity, useLadderDensity, useUiStore } from "../../stores/ui";
import { undersizedWindowNotice } from "./canvasCommands";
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
import { chooseDockWindow, floatPanelId, useDockInteraction } from "./dockInteraction";
import { useDockMaximize } from "./useDockMaximize";
import { WindowHost } from "./WindowHost";
import { DOCK_GAP, useElementSize } from "./size";

const FOLD_NOTICE = "자리가 좁아 창 묶음 일부를 탭으로 접었습니다 · 창을 넓히면 돌아옵니다";

const pressesHeadLine = (target: EventTarget | null): boolean => target instanceof Element && target.closest(".tabbed-head-line") !== null;

export function Workspace() {
  const root = useRef<HTMLElement>(null);
  const parking = useRef<HTMLDivElement>(null);
  const area = useElementSize(root);
  const mode = useUiStore((s) => s.prefs.placementMode);
  const placement = useLayoutStore((s) => s.layout.placement);
  const canvasArea = useMemo(() => area && workArea(area.w, area.h), [area]);
  const windows = useLayoutStore((s) => s.layout.windows);
  const saved = useLayoutStore((s) => s.layout.placement.dock);
  const session = useLayoutStore((s) => s.session);
  const density = useLadderDensity();
  const listDensity = useDensity();
  const scrollbarPx = useScrollbarWidth();
  const refs = useMemo(() => windowRefs(windows, density, { listDensity, scrollbarPx }), [windows, density, listDensity, scrollbarPx]);
  const dock = useMemo(() => fitDock(saved, refs), [saved, refs]);
  const settledPlacement = useMemo(
    () => ((mode === "canvas" || (placement.dock === null && placement.canvas !== null)) && canvasArea && area
      ? placementForMode(placement, refs, mode, { dock: { area, gap: DOCK_GAP }, canvas: canvasArea })
      : null),
    [mode, placement, refs, area, canvasArea],
  );
  const canvas = useMemo(
    () => (canvasArea ? fitCanvas(settledPlacement?.canvas ?? placement.canvas, refs, canvasArea) : null),
    [settledPlacement, placement.canvas, refs, canvasArea],
  );
  const [draft, setDraft] = useState<DockPlacement | null>(null);
  const [pick, setPick] = useState<WindowId | null>(null);
  const space: DockSpace | null = useMemo(() => area && { area, gap: DOCK_GAP, windows: refs }, [area, refs]);
  const drawn = useMemo(() => (space && mode === "dock" ? drawDock(dock, space, pick) : { dock, folds: 0 }), [dock, space, mode, pick]);
  const interaction = useDockInteraction({ root, dock: drawn.dock, saved: dock, space, enabled: mode === "dock", onPick: setPick });
  const pending = draft ?? interaction.shown;
  const shown = useMemo(() => (space && pending !== drawn.dock ? drawDock(pending, space, pick).dock : pending), [pending, drawn.dock, space, pick]);
  const maximize = useDockMaximize({ dock: drawn.dock, enabled: mode === "dock", dragging: interaction.dragging });
  const activeCell = useSelectionStore((s) => s.activeCell);
  const shownCharts = useMemo(() => [...listGroups(drawn.dock.root).filter((group) => maximize.maximized === null || group.id === maximize.maximized).map((group) => group.active), ...drawn.dock.floats.map((float) => float.active)].filter((id) => windows.some((w) => w.id === id && w.kind === "chart")), [drawn.dock, windows, maximize.maximized]);
  const folded = drawn.folds > 0;
  const watchNoticeRef = useRef<{ session: number; availableW: number; undersized: number } | null>(null);
  const commitRatios = (next: DockPlacement, from: DockPlacement) => useLayoutStore.getState().setDock(carryRatios(dock, from, next));

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const onPointerDown = (event: PointerEvent) => {
      const targetId = windowIdFromTarget(event.target);
      if (targetId !== null) {
        if (pressesHeadLine(event.target)) chooseDockWindow(targetId);
        else touchWindow(targetId);
        if (useUiStore.getState().prefs.placementMode === "dock") setPick(targetId);
      }
      const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
      if (hoveredCell !== null && targetId !== hoveredCell) clearHoveredCell();
    };
    element.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      element.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  useEffect(() => {
    const availableW = mode === "canvas" ? canvasArea?.w : area?.w;
    if (availableW === undefined) return;
    const undersized = refs.filter((ref) => ref.kind === "watchlist" && ref.minWidth !== undefined && ref.minWidth > availableW).length;
    const prev = watchNoticeRef.current;
    watchNoticeRef.current = { session, availableW, undersized };
    if (undersized === 0) return;
    const newSession = prev === null || prev.session !== session;
    const viewportShrank = prev !== null && prev.session === session && availableW < prev.availableW && undersized > prev.undersized;
    if (newSession || viewportShrank) useSelectionStore.getState().showToast(undersizedWindowNotice(undersized));
  }, [area, canvasArea, mode, refs, session]);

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
      {mode === "dock" && area && <DockFloats dock={shown} windows={windows} refs={refs} area={area} interaction={interaction} />}
      <div ref={parking} hidden inert />
      {windows.map((window) => {
        const group = groupOfWindow(shown.root, window.id);
        const float = group ? null : floatOfWindow(shown, window.id);
        const panel = mode === "canvas"
          ? (canvas && canvasArea ? canvasPanelId(window.id) : null)
          : boxes
            ? (float
                ? (float.active === window.id ? floatPanelId(float.id) : null)
                : group?.active === window.id && (!maximizedGroup || group.id === maximizedGroup.group.id)
                  ? `window-panel-${group.id}`
                  : null)
            : null;
        return <WindowHost key={window.id} window={window} panel={panel} parking={parking} />;
      })}
      {mode === "dock" && interaction.dragging && <div className="dock-input-shield" data-cursor={interaction.dragCursor ?? undefined} aria-hidden="true" />}
      {mode === "dock" && area && preview && <DockDropPreview preview={preview} area={area} />}
      {mode === "dock" && interaction.grab && <DockTabGhost grab={interaction.grab} />}
      <SymbolDragOverlay />
      <div role="status" className="sr-only">{mode === "dock" ? interaction.landingLabel : ""}</div>
      {mode === "dock" && interaction.menu && space && <DockTabMenu key={interaction.menu.window} interaction={interaction} dock={drawn.dock} root={root} maximized={maximize.maximized} onToggleMaximize={maximize.toggle} />}
    </main>
  );
}
