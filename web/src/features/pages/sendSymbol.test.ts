import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { windowId, type WindowId } from "../../layout/kinds";
import { LAST_LINK_STORAGE_KEY, readLastLink, writeLastLink } from "../../persist/lastLink";
import { DEFAULT_LAYOUT, chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { resolvePageTargetLink, sendSymbolToLinkedChart } from "./sendSymbol";

const SK = { code: "000660", name: "SK하이닉스" };

function chartsLinked(...links: (null | "a" | "b" | "c")[]) {
  const layout = structuredClone(DEFAULT_LAYOUT);
  const [first] = chartWindows(layout);
  layout.windows = links.map((link, i) => ({ ...first!, id: windowId(`c${i}`), link, symbol: "005930" }));
  useLayoutStore.setState({ layout, lastUsedLink: null, revision: 0 });
}

const symbols = () => Object.fromEntries(chartWindows(useLayoutStore.getState().layout).map((c) => [c.id, c.symbol]));
const activate = (id: WindowId) => useSelectionStore.setState({ activeCell: id });

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  activate(windowId("c0"));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("현재 세션의 마지막 선택 연동 색 차트에 종목을 열고 작업 영역으로 이동한다", () => {
  chartsLinked(null, "a", "b");
  useLayoutStore.getState().setLink(windowId("c2"), "b", windowId("c0"));
  expect(readLastLink()).toBe("b");
  expect(resolvePageTargetLink()).toBe("b");
  const visited: string[] = [];
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "005930", c1: "005930", c2: "000660" });
  expect(visited).toEqual(["/"]);
});

test("새로고침 뒤 lastUsedLink가 비어 있으면 localStorage에 남은 직전 연동 색으로 보낸다", () => {
  chartsLinked("a", "b");
  writeLastLink("b");
  expect(useLayoutStore.getState().lastUsedLink).toBeNull();
  expect(resolvePageTargetLink()).toBe("b");
  const visited: string[] = [];
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "005930", c1: "000660" });
  expect(visited).toEqual(["/"]);
});

test("저장된 마지막 연동 색이 없으면 활성 차트의 연동 색을 따르고, 그 색의 차트가 없거나 끔이면 활성 차트에 연다", () => {
  chartsLinked("a", "b");
  activate(windowId("c1"));
  expect(resolvePageTargetLink()).toBe("b");
  const visited: string[] = [];
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "005930", c1: "000660" });

  localStorage.removeItem(LAST_LINK_STORAGE_KEY);
  chartsLinked(null, "b");
  activate(windowId("c0"));
  writeLastLink("c");
  sendSymbolToLinkedChart({ code: "035420" }, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "035420", c1: "005930" });

  localStorage.removeItem(LAST_LINK_STORAGE_KEY);
  useLayoutStore.setState({ lastUsedLink: null });
  activate(windowId("c0"));
  expect(resolvePageTargetLink()).toBeNull();
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "000660", c1: "005930" });
  expect(visited).toEqual(["/", "/", "/"]);
});
