import { beforeEach, expect, test } from "vitest";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutWindow } from "../../api/generated/LayoutWindow";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { toWireWindow } from "../../persist/layoutWire";
import { readDraftWindows, restoreLayout } from "../../persist/restore";
import { DEFAULT_LAYOUT, normalizeProgramFlow, normalizeTradesFlow, useLayoutStore, type WindowState } from "../../stores/layout";

const chartCell: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS };
const state = () => useLayoutStore.getState();
const windowOf = (id: string): WindowState => {
  const found = state().layout.windows.find((w) => w.id === id);
  if (!found) throw new Error(id);
  return found;
};

beforeEach(() => {
  const trades: WindowState = { id: windowId("trades"), link: null, kind: "trades" };
  const program: WindowState = { id: windowId("program"), link: null, kind: "program" };
  useLayoutStore.setState({ layout: { ...structuredClone(DEFAULT_LAYOUT), windows: [...DEFAULT_LAYOUT.windows, trades, program] }, revision: 0, steps: [], redos: [] });
});

test("체결창 흐름은 창마다 저장하고 처음 값이면 칸을 지운다", () => {
  state().setTradesFlow(windowId("trades"), { open: true, span: "m20" });
  expect(windowOf("trades")).toMatchObject({ kind: "trades", flow: { open: true, span: "m20" } });
  expect(windowOf("program")).not.toHaveProperty("flow");

  state().setTradesFlow(windowId("trades"), { open: false, span: "m5" });
  expect(windowOf("trades")).not.toHaveProperty("flow");

  state().setTradesFlow(windowId("trades"), { open: true, span: "m1" });
  state().setTradesFlow(windowId("trades"), null);
  expect(windowOf("trades")).not.toHaveProperty("flow");
});

test("프로그램창 흐름은 단위와 펼침을 저장하고 다른 종류 창은 건드리지 않는다", () => {
  state().setProgramFlow(windowId("program"), { open: true, unit: "amount" });
  expect(windowOf("program")).toMatchObject({ kind: "program", flow: { open: true, unit: "amount" } });

  state().setTradesFlow(windowId("program"), { open: true, span: "m1" });
  expect(windowOf("program")).not.toHaveProperty("span");
  expect(windowOf("program")).toMatchObject({ flow: { open: true, unit: "amount" } });

  state().setProgramFlow(windowId("trades"), { open: true, unit: "amount" });
  expect(windowOf("trades")).not.toHaveProperty("flow");
});

test("같은 값을 다시 넣으면 창 객체를 그대로 둔다", () => {
  state().setTradesFlow(windowId("trades"), { open: true, span: "m1" });
  const before = state().layout;
  state().setTradesFlow(windowId("trades"), { open: true, span: "m1" });
  expect(state().layout).toBe(before);
});

test("정규화는 처음 값만 없앤다", () => {
  expect(normalizeTradesFlow({ open: false, span: "m5" })).toBeUndefined();
  expect(normalizeTradesFlow({ open: false, span: "m1" })).toEqual({ open: false, span: "m1" });
  expect(normalizeProgramFlow({ open: false, unit: "quantity" })).toBeUndefined();
  expect(normalizeProgramFlow({ open: true, unit: "quantity" })).toEqual({ open: true, unit: "quantity" });
});

test("초안 읽기는 올바른 흐름 칸만 받는다", () => {
  const draft = (flow: unknown, kind: "trades" | "program") => [chartCell, { id: "w", link: null, kind, flow }];
  expect(readDraftWindows(draft({ open: true, span: "m20" }, "trades"))).not.toBeNull();
  expect(readDraftWindows(draft({ open: true, unit: "amount" }, "program"))).not.toBeNull();
  expect(readDraftWindows(draft(null, "trades"))).not.toBeNull();
  expect(readDraftWindows(draft({ open: true, span: "m3" }, "trades"))).toBeNull();
  expect(readDraftWindows(draft({ open: true, span: "m5" }, "program"))).toBeNull();
  expect(readDraftWindows(draft({ open: "yes", unit: "amount" }, "program"))).toBeNull();
});

test("저장한 배치를 불러오면 흐름 칸이 그대로 돌아오고 처음 값은 버린다", async () => {
  const stored: Layout = {
    id: "L1",
    name: "흐름",
    sync: { crosshair: true, scroll: true, crosshairScope: "all" },
    windows: [
      chartCell,
      { id: "t-open", link: null, kind: "trades", flow: { open: true, span: "m20" } },
      { id: "t-default", link: null, kind: "trades", flow: { open: false, span: "m5" } },
      { id: "p-open", link: null, kind: "program", flow: { open: true, unit: "amount" } },
    ],
    placement: {},
    updatedAt: 1,
    revision: 3,
  };
  const { layout } = await restoreLayout(stored, { unsaved: () => null });
  const byId = new Map(layout.windows.map((w) => [w.id, w]));
  expect(byId.get(windowId("t-open"))).toMatchObject({ flow: { open: true, span: "m20" } });
  expect(byId.get(windowId("t-default"))).not.toHaveProperty("flow");
  expect(byId.get(windowId("p-open"))).toMatchObject({ flow: { open: true, unit: "amount" } });
  expect(toWireWindow(byId.get(windowId("p-open")) as WindowState)).toMatchObject({ kind: "program", flow: { open: true, unit: "amount" } });
});
