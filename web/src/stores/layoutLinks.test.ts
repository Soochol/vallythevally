import { beforeEach, expect, test } from "vitest";
import type { LinkColor } from "../api/generated/LinkColor";
import type { Period } from "../api/generated/Period";
import { SAVED_CHART_BASE_SETTINGS } from "../chart/settings";
import { windowId } from "../layout/kinds";
import { resetActiveWindow, touchWindow } from "./activeWindow";
import {
  chartWindow,
  type ChartWindowState,
  DEFAULT_LAYOUT,
  DEFAULT_LINK_COLOR,
  groupSymbolForLink,
  isWindowLocked,
  linkedWindowSymbol,
  seedSymbolForWindow,
  useLayoutStore,
} from "./layout";
import { resolveNewWindowLink } from "./layoutLinks";

const state = () => useLayoutStore.getState();
const room = { area: { w: 1200, h: 720 }, gap: 6 };
const SK = { code: "000660", name: "SK하이닉스" };

const chart = (id: string, link: LinkColor | null, symbol: string, period: Period = "D"): ChartWindowState => ({
  id: windowId(id),
  link,
  kind: "chart",
  symbol,
  period,
  chartSettings: SAVED_CHART_BASE_SETTINGS,
});

beforeEach(() => {
  resetActiveWindow();
  useLayoutStore.setState({
    layout: structuredClone(DEFAULT_LAYOUT),
    revision: 0,
    steps: [],
    redos: [],
    lastUsedLink: null,
    groupSymbols: {},
    lockedWindows: [],
  });
});

test("스마트 시드: 추종 창이 빈 색으로 전환하면 직전 종목을 시드하고, 기존 종목이 있는 색이면 합류한다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("c1", "a", "000660"),
      chart("c2", "d", "005930"),
      { id: windowId("order"), link: "a", kind: "order", venue: "krx" },
      { id: windowId("trades"), link: "a", kind: "trades" },
    ],
  });

  state().setLink(windowId("order"), "b", windowId("c1"));
  expect(state().groupSymbols.b).toBe("000660");
  expect(linkedWindowSymbol(state().layout, windowId("order"), windowId("c1"), state().groupSymbols)).toBe("000660");

  state().setLink(windowId("trades"), "b", windowId("c1"));
  expect(linkedWindowSymbol(state().layout, windowId("trades"), windowId("c1"), state().groupSymbols)).toBe("000660");

  state().setLink(windowId("order"), "d", windowId("c1"));
  expect(linkedWindowSymbol(state().layout, windowId("order"), windowId("c1"), state().groupSymbols)).toBe("005930");
  expect(chartWindow(state().layout, windowId("c2")).symbol).toBe("005930");

  state().setLink(windowId("c2"), "b", windowId("c2"));
  expect(chartWindow(state().layout, windowId("c2")).symbol).toBe("000660");
  expect(state().groupSymbols.b).toBe("000660");

  state().setLink(windowId("order"), null, windowId("c1"));
  expect(linkedWindowSymbol(state().layout, windowId("order"), windowId("c1"), state().groupSymbols)).toBe("000660");
  state().setLink(windowId("order"), "e", windowId("c1"));
  expect(state().groupSymbols.e).toBe("000660");

  state().toggleWindowLock(windowId("order"), windowId("c1"));
  state().setLink(windowId("order"), "f", windowId("c1"));
  expect(isWindowLocked(state().layout.windows.find((w) => w.id === "order")!, state().lockedWindows)).toBe(false);
  expect(state().groupSymbols.f).toBe("000660");
  expect(linkedWindowSymbol(state().layout, windowId("order"), windowId("c1"), state().groupSymbols)).toBe("000660");

  state().setLink(windowId("order"), null, windowId("c1"));
  expect(state().groupSymbols.f).toBeUndefined();
});

test("활성 차트가 다른 칸일 때 setLink는 전달받은 activeCell의 종목을 빈 색에 시드한다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("c1", null, "005930"),
      chart("c2", null, "000660"),
      { id: windowId("order"), link: null, kind: "order", venue: "krx" },
    ],
  });

  state().setLink(windowId("order"), "b", windowId("c2"));
  expect(state().groupSymbols.b).toBe("000660");
  expect(linkedWindowSymbol(state().layout, windowId("order"), windowId("c2"), state().groupSymbols)).toBe("000660");
});

test("지수(IDX) 차트가 활성일 때 주식 전용 창을 빈 색으로 전환해도 지수를 시드하지 않고, 차트 창만 지수를 시드한다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "IDX:001"),
      { id: windowId("order"), link: null, kind: "order", venue: "krx" },
    ],
  });

  expect(seedSymbolForWindow(state().layout, windowId("order"), windowId("cell-0"), state().groupSymbols)).toBeNull();
  expect(seedSymbolForWindow(state().layout, windowId("cell-0"), windowId("cell-0"), state().groupSymbols)).toBe("IDX:001");

  state().setLink(windowId("order"), "b", windowId("cell-0"));
  expect(state().groupSymbols.b).toBeUndefined();
  expect(linkedWindowSymbol(state().layout, windowId("order"), windowId("cell-0"), state().groupSymbols)).toBeNull();

  state().setLink(windowId("cell-0"), "c", windowId("cell-0"));
  expect(state().groupSymbols.c).toBe("IDX:001");
  expect(linkedWindowSymbol(state().layout, windowId("cell-0"), windowId("cell-0"), state().groupSymbols)).toBe("IDX:001");
});

test("차트 없는 연동 색에서 차트를 더하면 기존 그룹 종목을 덮어쓰지 않고 따른다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930"),
      { id: windowId("trades"), link: "c", kind: "trades" },
    ],
  });
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  touchWindow(windowId("trades"));
  const added = state().addChart(windowId("cell-0"), room)!;
  expect(chartWindow(state().layout, added)).toMatchObject({ link: "c", symbol: "000660" });
  expect(state().groupSymbols.c).toBe("000660");
});

test("groupSymbolForLink는 개별 고정 종목이 아니라 그룹에 실존하는 연동 종목만 반환한다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930"),
      { id: windowId("order"), link: "b", kind: "order", venue: "krx", symbol: "035420" },
      { id: windowId("trades"), link: "b", kind: "trades" },
    ],
  });
  expect(groupSymbolForLink(state().layout, "b", state().groupSymbols)).toBeNull();
  expect(seedSymbolForWindow(state().layout, windowId("order"), windowId("cell-0"), state().groupSymbols)).toBe("035420");
});

test("DEFAULT_LAYOUT은 삼성전자(005930)와 연동 색 A로 시작하고, resolveNewWindowLink는 활성 창→lastUsedLink→A 순으로 정한다", () => {
  expect(DEFAULT_LAYOUT.windows.map((w) => [w.id, w.kind, w.link])).toEqual([
    ["cell-0", "chart", "a"],
    ["watchlist", "watchlist", "a"],
    ["screener", "screener", "a"],
  ]);
  expect(chartWindow(DEFAULT_LAYOUT, windowId("cell-0")).symbol).toBe("005930");

  const layout = {
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", "a", "005930"),
      chart("cell-1", "c", "000660"),
      chart("cell-2", null, "035420"),
    ],
  };
  const groupSymbols = { a: "005930", c: "000660" };

  resetActiveWindow();
  expect(resolveNewWindowLink(layout, "indicators", "c", groupSymbols, windowId("cell-1"))).toBeNull();
  expect(resolveNewWindowLink(layout, "indicators", "c", groupSymbols, windowId("cell-1"), "c")).toBeNull();

  touchWindow(windowId("cell-1"));
  expect(resolveNewWindowLink(layout, "trades", "a", groupSymbols, windowId("cell-0"))).toBe("c");

  touchWindow(windowId("cell-2"));
  expect(resolveNewWindowLink(layout, "trades", "c", groupSymbols, windowId("cell-0"))).toBe("c");
  expect(resolveNewWindowLink(layout, "trades", null, groupSymbols, windowId("cell-0"))).toBe(DEFAULT_LINK_COLOR);
  expect(resolveNewWindowLink(layout, "trades", "d", groupSymbols, windowId("cell-0"))).toBeNull();
  expect(resolveNewWindowLink(layout, "chart", "d", groupSymbols, windowId("cell-0"))).toBe("d");

  resetActiveWindow();
  expect(resolveNewWindowLink(layout, "trades", "a", groupSymbols, windowId("cell-1"))).toBe("c");
  expect(resolveNewWindowLink(layout, "trades", null, groupSymbols, null)).toBe("a");
});
