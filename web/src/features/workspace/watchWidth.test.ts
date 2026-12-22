import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { toPx, workArea } from "../../layout/canvas/geometry";
import { layoutDock } from "../../layout/dock/geometry";
import { windowId } from "../../layout/kinds";
import { watchWindowMinWidth } from "../../layout/windows/watchSizing";
import { resetScrollbarWidthCache } from "../../lib/scrollbarWidth";
import { applyDensity, DEFAULT_DENSITY, densitySpec } from "../../persist/density";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore, type EditableLayout } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { resizeWatchSlots } from "../watch/watchGridActions";
import { setGlobalDensity, undersizedWindowNotice } from "./canvasCommands";

const CHART = windowId("cell-0");
const WATCH = windowId("watchlist");
const area = workArea(1440, 850)!;
const state = () => useLayoutStore.getState();

const compact2x1MinW = watchWindowMinWidth({ cols: 2, rows: 1 }, densitySpec("compact"), 0)!;
const spacious2x1MinW = watchWindowMinWidth({ cols: 2, rows: 1 }, densitySpec("spacious"), 0)!;

const canvasLayout = (watchX: number, watchW: number, grid?: { cols: number; rows: number; slots: string[] }): EditableLayout => ({
  ...DEFAULT_LAYOUT,
  windows: [
    DEFAULT_LAYOUT.windows[0]!,
    { id: WATCH, link: null, kind: "watchlist", ...(grid ? { grid } : {}) },
  ],
  placement: {
    v: 1,
    dock: null,
    canvas: {
      rects: {
        [CHART]: { x: 0, y: 0, w: 0.3, h: 0.5 },
        [WATCH]: { x: watchX / 1440, y: 0.05, w: watchW / 1440, h: 0.5 },
      },
      order: [CHART, WATCH],
    },
  },
});

const dockLayout = (ratio = 0.78): EditableLayout => ({
  ...DEFAULT_LAYOUT,
  windows: [DEFAULT_LAYOUT.windows[0]!, { id: WATCH, link: null, kind: "watchlist" }],
  placement: {
    v: 1,
    dock: {
      root: {
        kind: "split",
        dir: "row",
        ratio,
        first: { kind: "group", id: "g1", tabs: [CHART], active: CHART },
        second: { kind: "group", id: "g2", tabs: [WATCH], active: WATCH },
      },
      floats: [],
    },
    canvas: null,
  },
});

const floatLayout = (watchX: number, watchW: number): EditableLayout => ({
  ...DEFAULT_LAYOUT,
  windows: [DEFAULT_LAYOUT.windows[0]!, { id: WATCH, link: null, kind: "watchlist" }],
  placement: {
    v: 1,
    dock: {
      root: { kind: "group", id: "g1", tabs: [CHART], active: CHART },
      floats: [{ id: "f1", tabs: [WATCH], active: WATCH, rect: { x: watchX / 1440, y: 0.1, w: watchW / 1440, h: 0.5 } }],
    },
    canvas: null,
  },
});

beforeEach(() => {
  resetScrollbarWidthCache();
  const dataset: { density?: string } = { density: DEFAULT_DENSITY };
  vi.stubGlobal("document", { documentElement: { dataset } });
  applyDensity(DEFAULT_DENSITY);
  useSelectionStore.getState().clearToasts();
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, placementMode: "canvas" }, {});
  state().load(canvasLayout(1100, 300));
  state().setWorkspaceArea({ w: 1440, h: 850 });
  state().setCanvasArea(area);
});

afterEach(() => {
  useSelectionStore.getState().clearToasts();
  resetScrollbarWidthCache();
  vi.unstubAllGlobals();
});

test("자유 배치에서 1×1을 2×1로 바꾸면 필요한 최소 폭으로 넓히고 1×1로 줄여도 폭은 유지한다", () => {
  resizeWatchSlots(WATCH, 2, 1, ["L1", "L2"]);
  const widened = toPx(state().layout.placement.canvas!.rects[WATCH]!, area);
  expect(widened.w).toBeCloseTo(compact2x1MinW, 6);
  expect(widened.x).toBeCloseTo(1440 - compact2x1MinW, 6);
  expect(useSelectionStore.getState().toast).toBeNull();

  const beforeShrink = state().layout.placement;
  resizeWatchSlots(WATCH, 1, 1, ["L1", "L2"]);
  expect(state().layout.placement).toBe(beforeShrink);
});

test("도킹과 부유 모드에서 1×1을 2×1로 바꾸면 최소 폭을 확보한다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, placementMode: "dock" }, {});
  state().load(dockLayout());
  state().setWorkspaceArea({ w: 1440, h: 850 });
  state().setCanvasArea(null);

  resizeWatchSlots(WATCH, 2, 1, ["L1", "L2"]);
  const groups = layoutDock(state().layout.placement.dock!.root, { w: 1440, h: 850 }, 8).groups;
  expect(groups.find(({ group }) => group.id === "g2")?.rect.w).toBe(compact2x1MinW);
  expect(groups.find(({ group }) => group.id === "g1")?.rect.w).toBe(1440 - 8 - compact2x1MinW);

  state().load(floatLayout(1100, 300));
  resizeWatchSlots(WATCH, 2, 1, ["L1", "L2"]);
  const floated = toPx(state().layout.placement.dock!.floats[0]!.rect, area);
  expect(floated.w).toBeCloseTo(compact2x1MinW, 6);
  expect(floated.x).toBeCloseTo(1440 - compact2x1MinW, 6);
});

test("작업 영역이 새 배열 최소 폭보다 좁으면 영역 폭에 맞추고 최소 크기 안내 토스트를 띄운다", () => {
  const tightArea = workArea(420, 700)!;
  state().setWorkspaceArea({ w: 420, h: 700 });
  state().setCanvasArea(tightArea);

  resizeWatchSlots(WATCH, 2, 1, ["L1", "L2"]);
  const px = toPx(state().layout.placement.canvas!.rects[WATCH]!, tightArea);
  expect(px.w).toBeCloseTo(420, 6);
  expect(useSelectionStore.getState().toast?.text).toBe(undersizedWindowNotice(1));
});

test("전역 밀도를 넓히면 다열 관심종목 창도 새 밀도의 최소 폭으로 넓어진다", () => {
  state().load(canvasLayout(200, compact2x1MinW, { cols: 2, rows: 1, slots: ["L1", "L2"] }));
  setGlobalDensity("spacious");
  const widened = toPx(state().layout.placement.canvas!.rects[WATCH]!, area);
  expect(widened.w).toBeCloseTo(spacious2x1MinW, 6);
});
