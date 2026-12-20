import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { rectsForArea } from "../../layout/canvas/arrange";
import { toPx, workArea } from "../../layout/canvas/geometry";
import { layoutDock } from "../../layout/dock/geometry";
import { windowId } from "../../layout/kinds";
import { applyDensity, DEFAULT_DENSITY } from "../../persist/density";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore, windowRefs, type EditableLayout } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { setGlobalDensity, setLadderSpacing } from "./canvasCommands";

const CHART = windowId("cell-0");
const BOOK = windowId("book");
const area = workArea(1440, 850)!;
const state = () => useLayoutStore.getState();

const canvasLayout = (bookY: number, bookH: number): EditableLayout => ({
  ...DEFAULT_LAYOUT,
  windows: [DEFAULT_LAYOUT.windows[0]!, { id: BOOK, link: null, kind: "book" }],
  placement: {
    v: 1,
    dock: null,
    canvas: {
      rects: {
        [CHART]: { x: 0, y: 0, w: 0.3, h: 0.5 },
        [BOOK]: { x: 0.4, y: bookY / 850, w: 0.25, h: bookH / 850 },
      },
      order: [CHART, BOOK],
    },
  },
});

const dockLayout = (): EditableLayout => ({
  ...DEFAULT_LAYOUT,
  windows: [DEFAULT_LAYOUT.windows[0]!, { id: BOOK, link: null, kind: "book" }],
  placement: {
    v: 1,
    dock: {
      root: {
        kind: "split",
        dir: "column",
        ratio: 0.4,
        first: { kind: "group", id: "g1", tabs: [CHART], active: CHART },
        second: { kind: "group", id: "g2", tabs: [BOOK], active: BOOK },
      },
      floats: [],
    },
    canvas: null,
  },
});

beforeEach(() => {
  const dataset: { density?: string } = { density: DEFAULT_DENSITY };
  vi.stubGlobal("document", { documentElement: { dataset } });
  applyDensity(DEFAULT_DENSITY);
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, placementMode: "canvas" }, {});
  state().load(canvasLayout(300, 536));
  state().setWorkspaceArea({ w: 1440, h: 850 });
  state().setCanvasArea(area);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("호가 간격을 넓히면 자유 배치 10호가 창이 커지고 위로 올라오며, 좁히면 높이를 유지한다", () => {
  setLadderSpacing("spacious");
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("spacious");
  const widened = toPx(state().layout.placement.canvas!.rects[BOOK]!, area);
  expect(widened.h).toBeCloseTo(676, 6);
  expect(widened.y).toBeCloseTo(850 - 676, 6);

  const beforeTighten = state().layout.placement;
  setLadderSpacing("compact");
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("compact");
  expect(state().layout.placement).toBe(beforeTighten);
  expect(rectsForArea(state().layout.placement.canvas!, windowRefs(state().layout.windows), area)[BOOK]!.h).toBeCloseTo(676, 6);
});

test("도킹 모드에서 호가 간격을 넓히면 같은 열 이웃을 줄여 호가창 최소 높이를 확보하고 좁히면 그대로 둔다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, placementMode: "dock" }, {});
  state().load(dockLayout());
  state().setWorkspaceArea({ w: 1440, h: 900 });

  setLadderSpacing("spacious");
  const groups = layoutDock(state().layout.placement.dock!.root, { w: 1440, h: 900 }, 8).groups;
  expect(groups.find(({ group }) => group.id === "g2")?.rect.h).toBe(648 + 32);
  expect(groups.find(({ group }) => group.id === "g1")?.rect.h).toBe(900 - 8 - 680);

  const widenedDock = state().layout.placement.dock;
  setLadderSpacing("compact");
  expect(state().layout.placement.dock).toBe(widenedDock);
});

test("전역 목록 밀도를 넓히면 밀도 따름일 때만 호가창이 커지고, 좁히거나 따로 고정이면 배치를 건드리지 않는다", () => {
  setGlobalDensity("spacious");
  expect(toPx(state().layout.placement.canvas!.rects[BOOK]!, area).h).toBeCloseTo(676, 6);

  const afterWiden = state().layout.placement;
  setGlobalDensity("compact");
  expect(state().layout.placement).toBe(afterWiden);

  state().load(canvasLayout(20, 536));
  useUiStore.getState().setOrderSettings({ ...DEFAULT_UI_PREFS.orderSettings, ladderDensity: "compact" });
  const before = state().layout.placement;
  setGlobalDensity("spacious");
  expect(state().layout.placement).toBe(before);
});

test("작업 영역 크기를 모르면 설정만 바꾸고 배치는 그대로 둔다", () => {
  state().setWorkspaceArea(null);
  const before = state().layout.placement;
  setLadderSpacing("spacious");
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("spacious");
  expect(state().layout.placement).toBe(before);
});
