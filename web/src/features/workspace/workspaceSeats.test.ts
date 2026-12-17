import { expect, test } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { WANT_PRIORITY } from "../../feed/seats";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT } from "../../stores/layout";
import type { EditableLayout, WindowState } from "../../stores/layoutModel";
import { workspaceSeatsOf } from "./workspaceSeats";

const CHART = windowId("chart");
const layoutOf = (windows: WindowState[]): EditableLayout => ({ ...structuredClone(DEFAULT_LAYOUT), windows });
const chart = (symbol: string): WindowState => ({ id: CHART, link: "a", kind: "chart", symbol, period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS });

test("작업 영역의 시세 창마다 지금 종목을 창 순위로 세고, 연결된 창은 연결 종목을 따른다", () => {
  const layout = layoutOf([
    chart("005930"),
    { id: windowId("book"), link: "a", kind: "book" },
    { id: windowId("trades"), link: null, kind: "trades", symbol: "000660" },
    { id: windowId("grid"), link: null, kind: "tape_matrix", grid: { cols: 2, rows: 1, cells: [{ symbol: "035420" }, null, { symbol: "068270" }] } },
    { id: windowId("themes"), link: null, kind: "themes" },
  ]);
  expect(workspaceSeatsOf(layout, CHART, {}, ["051910"])).toEqual({
    windows: [
      { symbol: "005930", priority: WANT_PRIORITY.bars },
      { symbol: "005930", priority: WANT_PRIORITY.book },
      { symbol: "000660", priority: WANT_PRIORITY.trades },
      { symbol: "035420", priority: WANT_PRIORITY.book },
    ],
    watched: [],
  });
});

test("지수는 차트에서만 세고, 관심종목 창이 있을 때만 관심종목을 지킨다", () => {
  const layout = layoutOf([
    chart("IDX:001"),
    { id: windowId("book"), link: "a", kind: "book" },
    { id: windowId("watch"), link: null, kind: "watchlist" },
  ]);
  expect(workspaceSeatsOf(layout, CHART, {}, ["051910"])).toEqual({ windows: [{ symbol: "IDX:001", priority: WANT_PRIORITY.bars }], watched: ["051910"] });
});
