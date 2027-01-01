import { tidyWindows } from "../../layout/canvas/arrange";
import { toRatio, workArea, type Size } from "../../layout/canvas/geometry";
import { growForLadderDensity } from "../../layout/ladderHeight";
import { fitTucked, visibleWindows } from "../../layout/tucked";
import { shiftForLadderRate, type DockMemory } from "../../layout/ladderRate";
import { placementForMode, type LayoutMode, type PlacementRoom } from "../../layout/modes";
import type { WindowId } from "../../layout/kinds";
import type { CanvasPlacement, DockPlacement } from "../../layout/placement";
import { growPlacementAxis } from "../../layout/placementGrowth";
import { growForWatchWidth } from "../../layout/watchWidth";
import { resolveLadderDensity, type LadderSpacing } from "../../layout/windows/orderSettings";
import { appliedDensity, chooseDensity, densityStep, type Density } from "../../persist/density";
import { useLayoutStore, windowRefs } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { ladderDensity, useUiStore } from "../../stores/ui";
import { currentDockGap } from "./size";

export const undersizedWindowNotice = (count: number): string => `자리가 작아 창 ${count}개의 최소 크기를 지킬 수 없습니다`;

export function workspacePlacementRoom(): PlacementRoom | null {
  const area = useLayoutStore.getState().workspaceArea;
  const canvas = area && workArea(area.w, area.h);
  return area && canvas ? { dock: { area, gap: currentDockGap() }, canvas } : null;
}

export function setPlacementMode(mode: LayoutMode) {
  if (useUiStore.getState().prefs.placementMode === mode) return;
  const room = workspacePlacementRoom();
  const state = useLayoutStore.getState();
  if (room) state.settlePlacement(fitTucked(placementForMode(state.layout.placement, windowRefs(state.layout.windows), mode, room), state.layout.windows, mode), { dirty: false });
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
  const prevGlobal = appliedDensity();
  const prevLadder = ladderDensity();
  const { prefs } = useUiStore.getState();
  const nextLadder = resolveLadderDensity(prefs.orderSettings.ladderDensity, density);
  const growHeight = densityStep(nextLadder) > densityStep(prevLadder);
  const growWidth = densityStep(density) > densityStep(prevGlobal);
  const room = growHeight || growWidth ? workspacePlacementRoom() : null;
  if (room) {
    const mode = prefs.placementMode;
    const state = useLayoutStore.getState();
    const undersized = growWidth
      ? growForWatchWidth(state.layout.placement, {
          windows: windowRefs(state.layout.windows, nextLadder, { listDensity: density }),
          mode,
          room,
        }).undersized
      : 0;
    state.reshapePlacements(({ windows, placement }) => {
      const refs = windowRefs(windows, nextLadder, { listDensity: density });
      const afterHeight = growHeight ? growForLadderDensity(placement, { windows: refs, mode, room }) : placement;
      return growWidth ? growForWatchWidth(afterHeight, { windows: refs, mode, room }).placement : afterHeight;
    });
    if (undersized > 0) useSelectionStore.getState().showToast(undersizedWindowNotice(undersized));
  }
  chooseDensity(density);
}

export function widenWatchWindow(id: WindowId) {
  const room = workspacePlacementRoom();
  if (!room) return;
  const mode = useUiStore.getState().prefs.placementMode;
  const targetIds = new Set<WindowId>([id]);
  const state = useLayoutStore.getState();
  const { undersized } = growForWatchWidth(state.layout.placement, {
    windows: windowRefs(state.layout.windows),
    targetIds,
    mode,
    room,
  });
  state.reshapePlacements(({ windows, placement }) =>
    growForWatchWidth(placement, { windows: windowRefs(windows), targetIds, mode, room }).placement,
  );
  if (undersized > 0) useSelectionStore.getState().showToast(undersizedWindowNotice(undersized));
}

export function growWindowTo(id: WindowId, size: Size) {
  const room = workspacePlacementRoom();
  if (!room) return;
  const mode = useUiStore.getState().prefs.placementMode;
  useLayoutStore.getState().reshapePlacements(({ windows, placement }) => {
    const refs = windowRefs(windows, undefined, { outerMin: { window: id, size } });
    const input = { targets: refs.filter((ref) => ref.id === id), windows: refs, mode, room };
    const widened = growPlacementAxis(placement, { ...input, dir: "row" }).placement;
    return growPlacementAxis(widened, { ...input, dir: "column" }).placement;
  });
}

export function tidyCanvas() {
  const state = useLayoutStore.getState();
  const area = state.canvasArea;
  if (!area) return;
  const { rects, undersized } = tidyWindows(visibleWindows(windowRefs(state.layout.windows), state.layout.placement), area);
  const current = state.layout.placement.canvas;
  const canvas: CanvasPlacement = {
    rects: { ...current?.rects, ...Object.fromEntries(Object.entries(rects).map(([id, rect]) => [id, toRatio(rect, area)])) },
    order: current?.order ?? state.layout.windows.map((window) => window.id),
    ...(current?.alwaysOnTop?.length ? { alwaysOnTop: current.alwaysOnTop } : {}),
  };
  state.arrange({ windows: state.layout.windows, placement: { ...state.layout.placement, canvas } });
  if (undersized) useSelectionStore.getState().showToast(undersizedWindowNotice(undersized));
}
