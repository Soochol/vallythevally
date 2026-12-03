import { beforeEach, describe, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import {
  DEFAULT_WATCH_VIEW,
  getWindowWatchView,
  resetWindowWatchViews,
  setWindowWatchColumns,
  setWindowWatchView,
} from "./watchView";

beforeEach(() => {
  resetWindowWatchViews();
});

describe("watchView", () => {
  test("창별로 열 수 보기 상태를 독립 저장하고 기본값으로 돌리면 기본 뷰를 반환한다", () => {
    const winA = windowId("watch-a");
    const winB = windowId("watch-b");

    expect(getWindowWatchView(winA)).toEqual(DEFAULT_WATCH_VIEW);
    expect(getWindowWatchView(null)).toEqual(DEFAULT_WATCH_VIEW);

    setWindowWatchColumns(winA, 4);
    expect(getWindowWatchView(winA)).toEqual({ arrange: "flow", columns: 4 });
    expect(getWindowWatchView(winB)).toEqual(DEFAULT_WATCH_VIEW);

    setWindowWatchColumns(winB, "auto");
    expect(getWindowWatchView(winB)).toEqual({ arrange: "flow", columns: "auto" });

    setWindowWatchView(winA, { arrange: "flow", columns: 1 });
    expect(getWindowWatchView(winA)).toBe(DEFAULT_WATCH_VIEW);

    setWindowWatchColumns(null, 3);
    expect(getWindowWatchView(null)).toBe(DEFAULT_WATCH_VIEW);
  });
});
