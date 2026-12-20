import { equalizeAll } from "../../layout/dock/balance";
import { tidyWindows } from "../../layout/canvas/arrange";
import { toRatio, workArea } from "../../layout/canvas/geometry";
import { growForLadderDensity } from "../../layout/ladderHeight";
import { shiftForLadderRate, type DockMemory } from "../../layout/ladderRate";
import { placementForMode, type LayoutMode, type PlacementRoom } from "../../layout/modes";
import type { CanvasPlacement, DockPlacement } from "../../layout/placement";
import { resolveLadderDensity, type LadderSpacing } from "../../layout/windows/orderSettings";
import { appliedDensity, chooseDensity, densityStep, type Density } from "../../persist/density";
import { useLayoutStore, windowRefs } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { ladderDensity, useUiStore } from "../../stores/ui";
import { currentDockGap } from "./size";

export function workspacePlacementRoom(): PlacementRoom | null {
  const area = useLayoutStore.getState().workspaceArea;
  const canvas = area && workArea(area.w, area.h);
  return area && canvas ? { dock: { area, gap: currentDockGap() }, canvas } : null;
}

export function setPlacementMode(mode: LayoutMode) {
  if (useUiStore.getState().prefs.placementMode === mode) return;
  const room = workspacePlacementRoom();
  const state = useLayoutStore.getState();
  if (room) state.settlePlacement(placementForMode(state.layout.placement, windowRefs(state.layout.windows), mode, room), { dirty: false });
  useUiStore.getState().setPlacementMode(mode);
}

let lastRateShift: { session: number; restores: boolean; docks: DockMemory } | null = null;

export function setLadderRate(show: boolean) {
  const { prefs, setOrderSettings } = useUiStore.getState();
  if (prefs.orderSettings.rate === show) return;
  const room = workspacePlacementRoom();
  const { session, reshapePlacements } = useLayoutStore.getState();
  const memory: DockMemory = lastRateShift?.session === session && lastRateShift.restores === show ? lastRateShift.docks : new Map();
  const docks = new Map<string, DockPlacement>();
  if (room) {
    reshapePlacements(({ windows, placement }) => {
      const shifted = shiftForLadderRate(placement, { show, windows: windowRefs(windows), mode: prefs.placementMode, room }, memory);
      if (shifted.remembered && !docks.has(shifted.remembered[0])) docks.set(...shifted.remembered);
      return shifted.placement;
    });
  }
  lastRateShift = { session, restores: !show, docks };
  setOrderSettings({ ...prefs.orderSettings, rate: show });
}

function growIfWidening(prev: Density, next: Density) {
  if (densityStep(next) <= densityStep(prev)) return;
  const room = workspacePlacementRoom();
  if (!room) return;
  const mode = useUiStore.getState().prefs.placementMode;
  useLayoutStore.getState().reshapePlacements(({ windows, placement }) =>
    growForLadderDensity(placement, { windows: windowRefs(windows, next), mode, room }),
  );
}

export function setLadderSpacing(spacing: LadderSpacing) {
  const { prefs, setOrderSettings } = useUiStore.getState();
  if (prefs.orderSettings.ladderDensity === spacing) return;
  growIfWidening(ladderDensity(), resolveLadderDensity(spacing, appliedDensity()));
  setOrderSettings({ ...prefs.orderSettings, ladderDensity: spacing });
}

export function setGlobalDensity(density: Density) {
  const { prefs } = useUiStore.getState();
  growIfWidening(ladderDensity(), resolveLadderDensity(prefs.orderSettings.ladderDensity, density));
  chooseDensity(density);
}

export function tidyCanvas() {
  const state = useLayoutStore.getState();
  const area = state.canvasArea;
  if (!area) return;
  const { rects, undersized } = tidyWindows(windowRefs(state.layout.windows), area);
  const current = state.layout.placement.canvas;
  const canvas: CanvasPlacement = {
    rects: Object.fromEntries(Object.entries(rects).map(([id, rect]) => [id, toRatio(rect, area)])),
    order: current?.order ?? state.layout.windows.map((window) => window.id),
    ...(current?.alwaysOnTop?.length ? { alwaysOnTop: current.alwaysOnTop } : {}),
  };
  state.arrange({ windows: state.layout.windows, placement: { ...state.layout.placement, canvas } });
  if (undersized) useSelectionStore.getState().showToast(`자리가 작아 창 ${undersized}개의 최소 크기를 지킬 수 없습니다`);
}

export function equalizeDockSizes() {
  const state = useLayoutStore.getState();
  const room = workspacePlacementRoom();
  const dock = state.layout.placement.dock;
  if (room && dock) state.setDock(equalizeAll(dock, { ...room.dock, windows: windowRefs(state.layout.windows) }));
}
