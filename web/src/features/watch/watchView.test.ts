import { beforeEach, describe, expect, test } from "vitest";
import { windowId, type WindowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore, type EditableLayout, type WatchlistWindowState } from "../../stores/layout";
import {
  DEFAULT_WATCH_VIEW,
  getWindowWatchView,
  setWindowWatchColumns,
  setWindowWatchView,
} from "./watchView";

function watchlistWindow(id: WindowId): WatchlistWindowState | undefined {
  const win = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
  return win?.kind === "watchlist" ? win : undefined;
}

beforeEach(() => {
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
});

describe("watchView", () => {
  test("창별 배치를 읽고 쓰며 기본값이면 view 필드를 생략한다", () => {
    const winA = windowId("watchlist");
    const winB = useLayoutStore.getState().openWindow("watchlist");
    if (winB === null) throw new Error("expected second watchlist window");

    expect(getWindowWatchView(winA)).toBe(DEFAULT_WATCH_VIEW);
    expect(getWindowWatchView(winB)).toBe(DEFAULT_WATCH_VIEW);
    expect("view" in watchlistWindow(winA)!).toBe(false);

    setWindowWatchColumns(winA, 4);
    expect(getWindowWatchView(winA)).toEqual({ arrange: "flow", columns: 4 });
    expect(watchlistWindow(winA)?.view).toEqual({ arrange: "flow", columns: 4 });
    expect(getWindowWatchView(winB)).toBe(DEFAULT_WATCH_VIEW);
    expect("view" in watchlistWindow(winB)!).toBe(false);

    setWindowWatchColumns(winB, "auto");
    expect(getWindowWatchView(winB)).toEqual({ arrange: "flow", columns: "auto" });
    expect(getWindowWatchView(winA)).toEqual({ arrange: "flow", columns: 4 });

    setWindowWatchView(winA, { arrange: "flow", columns: 1 });
    expect(getWindowWatchView(winA)).toBe(DEFAULT_WATCH_VIEW);
    expect("view" in watchlistWindow(winA)!).toBe(false);
    expect(getWindowWatchView(winB)).toEqual({ arrange: "flow", columns: "auto" });

    const revBeforeInvalid = useLayoutStore.getState().revision;
    expect(getWindowWatchView(windowId("screener"))).toBe(DEFAULT_WATCH_VIEW);
    expect(getWindowWatchView(windowId("missing"))).toBe(DEFAULT_WATCH_VIEW);
    setWindowWatchColumns(windowId("screener"), 3);
    setWindowWatchColumns(windowId("missing"), 3);
    expect(useLayoutStore.getState().revision).toBe(revBeforeInvalid);
  });

  test("duplicateWindow는 원본 view를 복제하되 이후 두 창은 독립적으로 변경된다", () => {
    const original = windowId("watchlist");
    setWindowWatchView(original, { arrange: "flow", columns: 4 });

    const copy = useLayoutStore.getState().duplicateWindow(original);
    if (copy === null) throw new Error("expected duplicated watchlist window");
    expect(getWindowWatchView(copy)).toEqual({ arrange: "flow", columns: 4 });

    setWindowWatchColumns(copy, 2);
    expect(getWindowWatchView(copy)).toEqual({ arrange: "flow", columns: 2 });
    expect(getWindowWatchView(original)).toEqual({ arrange: "flow", columns: 4 });

    setWindowWatchColumns(original, 1);
    expect(getWindowWatchView(original)).toBe(DEFAULT_WATCH_VIEW);
    expect("view" in watchlistWindow(original)!).toBe(false);
    expect(getWindowWatchView(copy)).toEqual({ arrange: "flow", columns: 2 });
  });

  test("레이아웃을 전환하면 각 레이아웃에 저장된 창별 view가 복원된다", () => {
    const winId = windowId("watchlist");
    setWindowWatchColumns(winId, 4);
    const layoutA = useLayoutStore.getState().layout;

    const layoutB: EditableLayout = {
      ...DEFAULT_LAYOUT,
      id: "layout-b",
      name: "둘째",
      windows: DEFAULT_LAYOUT.windows.map((w) =>
        w.kind === "watchlist" ? { ...w, view: { arrange: "flow", columns: 2 } } : w,
      ),
    };

    useLayoutStore.getState().load(layoutB);
    expect(getWindowWatchView(winId)).toEqual({ arrange: "flow", columns: 2 });

    useLayoutStore.getState().load(layoutA);
    expect(getWindowWatchView(winId)).toEqual({ arrange: "flow", columns: 4 });

    useLayoutStore.getState().load(DEFAULT_LAYOUT);
    expect(getWindowWatchView(winId)).toBe(DEFAULT_WATCH_VIEW);
  });

  test("windowId가 null인 폰 셸 읽기·쓰기는 기본값을 반환하고 저장된 view와 revision을 바꾸지 않는다", () => {
    const winId = windowId("watchlist");
    setWindowWatchColumns(winId, 4);
    const revBefore = useLayoutStore.getState().revision;

    expect(getWindowWatchView(null)).toBe(DEFAULT_WATCH_VIEW);
    setWindowWatchColumns(null, 2);
    setWindowWatchView(null, { arrange: "board", columns: "auto" });

    expect(getWindowWatchView(null)).toBe(DEFAULT_WATCH_VIEW);
    expect(useLayoutStore.getState().revision).toBe(revBefore);
    expect(getWindowWatchView(winId)).toEqual({ arrange: "flow", columns: 4 });
  });
});
