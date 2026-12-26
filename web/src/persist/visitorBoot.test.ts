import { afterEach, beforeEach, expect, test, vi } from "vitest";
import "./restore";
import "./visitorBoot";

const memory = new Map<string, string>();
const fetched = vi.fn();

beforeEach(() => {
  memory.clear();
  fetched.mockReset();
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("window", { innerWidth: 2560, innerHeight: 1440 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openVisitorTab() {
  vi.resetModules();
  const { bootVisitor } = await import("./visitorBoot");
  const { useLayoutStore } = await import("../stores/layout");
  const { usePersistStore } = await import("../stores/persist");
  const { useUiStore } = await import("../stores/ui");
  bootVisitor();
  return { layout: useLayoutStore, persist: usePersistStore, ui: useUiStore };
}

test("처음 연 방문자는 일봉·15분봉·10호가·체결·프로그램 체결·순위를 삼성전자 한 연동으로 본다", async () => {
  const { layout, persist } = await openVisitorTab();
  const { windows } = layout.getState().layout;

  expect(persist.getState().phase).toEqual({ kind: "visitor" });
  expect(windows.map((w) => w.kind)).toEqual(["chart", "chart", "book", "trades", "program", "ranking"]);
  expect(windows.every((w) => w.link === "a")).toBe(true);
  expect(windows.flatMap((w) => (w.kind === "chart" ? [[w.symbol, w.period]] : []))).toEqual([["005930", "D"], ["005930", "15m"]]);
  const minute = windows.find((w) => w.kind === "chart" && w.period === "15m");
  expect(minute?.kind === "chart" && minute.chartSettings.indicators.map((i) => i.spec.kind)).toEqual(expect.arrayContaining(["volume", "quoteTotals", "programFlow"]));
  expect(layout.getState().layout.placement.dock?.root).toMatchObject({ kind: "split", dir: "row", ratio: expect.closeTo(0.59, 6), first: { kind: "split", dir: "column", ratio: 0.45 } });
});

test("바꾼 배치와 설정은 브라우저에만 남고 새로 열면 이어진다", async () => {
  const first = await openVisitorTab();
  const cell = first.layout.getState().layout.windows[0]!.id;
  first.layout.getState().setSymbol(cell, { code: "000660" });
  first.layout.getState().setPeriod(cell, "W");
  first.ui.getState().setVenue("krx");

  expect(first.layout.getState().dirty).toBe(false);
  const second = await openVisitorTab();

  const charts = second.layout.getState().layout.windows.flatMap((w) => (w.kind === "chart" ? [[w.symbol, w.period]] : []));
  expect(charts).toEqual([["000660", "W"], ["000660", "15m"]]);
  expect(second.ui.getState().prefs.venue).toBe("krx");
  expect([...memory.keys()].filter((key) => key.startsWith("vv.layout.draft.") || key.startsWith("vv.unsaved."))).toEqual([]);
  expect(fetched).not.toHaveBeenCalled();
});

test("저장한 레이아웃이 없는 계정의 첫 화면은 방문자 배치를 이어받는다", async () => {
  const visitor = await openVisitorTab();
  visitor.layout.getState().setSymbol(visitor.layout.getState().layout.windows[0]!.id, { code: "000660" });
  const { restore } = await import("./restore");
  const { readVisitorDraft } = await import("./visitorDraft");
  const account = {
    uiState: async () => ({ revision: 0 }),
    layouts: async () => [],
    layout: async () => { throw new Error("저장한 레이아웃이 없다"); },
    watchlists: async () => ({ revision: 0, lists: [] }),
    unsaved: () => null,
  };

  const restored = await restore({ ...account, firstLayout: () => readVisitorDraft()?.layout ?? null });

  expect(restored.bootstrapLayout).toBe(true);
  expect(restored.layout.windows.map((w) => w.kind)).toEqual(["chart", "chart", "book", "trades", "program", "ranking"]);
  expect(restored.layout.windows.flatMap((w) => (w.kind === "chart" ? [w.symbol] : []))).toEqual(["000660", "000660"]);
});

test.each(["{", JSON.stringify({ layout: { id: "x", windows: [] } })])("읽을 수 없는 저장본 %s은 처음 배치로 연다", async (raw) => {
  memory.set("vv.visitor.workspace", raw);
  const { layout } = await openVisitorTab();

  expect(layout.getState().layout.windows).toHaveLength(6);
});
