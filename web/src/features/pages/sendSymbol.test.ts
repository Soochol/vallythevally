import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { windowId, type WindowId } from "../../layout/kinds";
import { LAST_LINK_STORAGE_KEY, readLastLink, writeLastLink } from "../../persist/lastLink";
import { DEFAULT_LAYOUT, chartWindows, useLayoutStore } from "../../stores/layout";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { resolvePageTargetLink, sendSymbolToLinkedChart } from "./sendSymbol";

const SK = { code: "000660", name: "SK하이닉스" };

function buildLayout(id: string, ...links: (null | "a" | "b" | "c")[]) {
  const layout = structuredClone(DEFAULT_LAYOUT);
  layout.id = id;
  const [first] = chartWindows(layout);
  layout.windows = links.map((link, i) => ({ ...first!, id: windowId(`c${i}`), link, symbol: "005930" }));
  return layout;
}

function chartsLinked(...links: (null | "a" | "b" | "c")[]) {
  const layout = buildLayout(DEFAULT_LAYOUT.id, ...links);
  useLayoutStore.setState({ layout, lastUsedLink: null, revision: 0, session: 0 });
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

test("현재 세션의 마지막 선택 연동 그룹 차트에 종목을 열고 작업 영역으로 이동한다", () => {
  chartsLinked(null, "a", "b");
  useLayoutStore.getState().setLink(windowId("c2"), "b", windowId("c0"));
  expect(readLastLink()).toBe("b");
  expect(resolvePageTargetLink()).toBe("b");
  const visited: string[] = [];
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "005930", c1: "005930", c2: "000660" });
  expect(visited).toEqual(["/chart"]);
});

test("새로고침 뒤 load()가 localStorage의 직전 연동 그룹을 스토어에 하이드레이션해 SearchDialog·sendSymbol이 같은 색을 쓴다", () => {
  chartsLinked("a", "b");
  writeLastLink("b");
  useLayoutStore.getState().load(buildLayout(DEFAULT_LAYOUT.id, "a", "b"));
  expect(useLayoutStore.getState().lastUsedLink).toBe("b");
  expect(resolvePageTargetLink()).toBe("b");
  const visited: string[] = [];
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "005930", c1: "000660" });
  expect(visited).toEqual(["/chart"]);
});

test("다른 레이아웃으로 전환하면 이전 레이아웃의 마지막 연동 그룹이 초기화되어 새 레이아웃 활성 차트를 가로채지 않는다", () => {
  chartsLinked("a", "b");
  useLayoutStore.getState().load(buildLayout("layout-1", "a", "b"));
  useLayoutStore.getState().setLink(windowId("c1"), "b", windowId("c0"));
  expect(useLayoutStore.getState().lastUsedLink).toBe("b");
  expect(readLastLink()).toBe("b");

  useLayoutStore.getState().load(buildLayout("layout-2", "a", "b"));
  expect(useLayoutStore.getState().lastUsedLink).toBeNull();
  expect(readLastLink()).toBeNull();
  activate(windowId("c0"));
  expect(resolvePageTargetLink()).toBe("a");
  sendSymbolToLinkedChart(SK, () => {});
  expect(symbols()).toEqual({ c0: "000660", c1: "005930" });
});

test("저장된 마지막 연동 그룹이 없거나 레이아웃에 없는 색이면 활성 차트의 연동 그룹을 따른다", () => {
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
  useLayoutStore.getState().load(buildLayout(DEFAULT_LAYOUT.id, null, "b"));
  expect(useLayoutStore.getState().lastUsedLink).toBeNull();
  sendSymbolToLinkedChart({ code: "035420" }, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "035420", c1: "005930" });

  localStorage.removeItem(LAST_LINK_STORAGE_KEY);
  useLayoutStore.setState({ lastUsedLink: null });
  activate(windowId("c0"));
  expect(resolvePageTargetLink()).toBeNull();
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "000660", c1: "005930" });
  expect(visited).toEqual(["/chart", "/chart", "/chart"]);
});

test("F13: 차트를 닫거나 연동 해제해 비차트 창만 남은 그룹은 lastUsedLink에서 비우고 새로고침 뒤에도 남은 차트에 종목을 연다", () => {
  const layout = buildLayout(DEFAULT_LAYOUT.id, "a", "b");
  layout.windows.push({ id: windowId("trades"), link: "b", kind: "trades" });
  useLayoutStore.getState().load(layout);
  useLayoutStore.getState().setLink(windowId("c1"), "b", windowId("c0"));
  expect(useLayoutStore.getState().lastUsedLink).toBe("b");
  expect(readLastLink()).toBe("b");

  expect(useLayoutStore.getState().closeWindow(windowId("c1"))).toBe(true);
  expect(useLayoutStore.getState().lastUsedLink).toBeNull();
  expect(readLastLink()).toBeNull();

  const reloaded = structuredClone(useLayoutStore.getState().layout);
  writeLastLink("b");
  useLayoutStore.getState().load(reloaded);
  expect(useLayoutStore.getState().lastUsedLink).toBeNull();
  expect(readLastLink()).toBeNull();

  activate(windowId("c1"));
  const visited: string[] = [];
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "000660" });
  expect(visited).toEqual(["/chart"]);

  useLayoutStore.getState().sendSymbolToChart("b", windowId("c1"), { code: "035420" });
  expect(symbols()).toEqual({ c0: "035420" });

  const layout2 = buildLayout(DEFAULT_LAYOUT.id, "a", "b");
  layout2.windows.push({ id: windowId("book"), link: "b", kind: "book" });
  useLayoutStore.getState().load(layout2);
  useLayoutStore.getState().setLink(windowId("c1"), "b", windowId("c0"));
  expect(useLayoutStore.getState().lastUsedLink).toBe("b");
  useLayoutStore.getState().setLink(windowId("c1"), null, windowId("c0"));
  expect(useLayoutStore.getState().lastUsedLink).toBeNull();
  expect(readLastLink()).toBeNull();
});

test("F27: lastUsedLink 차트가 잠겨 있으면 다른 미잠금 차트로 폴백하고, 모든 차트가 잠겨 있으면 groupSymbols를 바꾸지 않고 잠금 안내를 띄운다", () => {
  const layout = buildLayout(DEFAULT_LAYOUT.id, "a", "b");
  useLayoutStore.getState().load(layout);
  useLayoutStore.getState().setLink(windowId("c1"), "b", windowId("c0"));
  useLayoutStore.getState().toggleWindowLock(windowId("c1"), windowId("c0"));
  useSelectionStore.setState({ activeCell: windowId("c1"), toast: null });

  expect(resolvePageTargetLink()).toBe("a");
  sendSymbolToLinkedChart(SK, () => {});
  expect(symbols()).toEqual({ c0: "000660", c1: "005930" });
  expect(useLayoutStore.getState().groupSymbols.b).toBe("005930");
  expect(useLayoutStore.getState().groupSymbols.a).toBe("000660");
  expect(useSelectionStore.getState().toast).toBeNull();

  useLayoutStore.getState().toggleWindowLock(windowId("c0"), windowId("c0"));
  useSelectionStore.setState({ activeCell: windowId("c1"), toast: null });
  sendSymbolToLinkedChart({ code: "035420", name: "NAVER" }, () => {});
  expect(symbols()).toEqual({ c0: "000660", c1: "005930" });
  expect(useLayoutStore.getState().groupSymbols.a).toBe("000660");
  expect(useLayoutStore.getState().groupSymbols.b).toBe("005930");
  expect(useSelectionStore.getState().toast?.text).toBe("종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.");
});

test("F3: setSymbol과 sendSymbolToLink는 잠긴 차트·잠긴 그룹에서 groupSymbols를 오염시키지 않고 잠금 안내를 반환한다", () => {
  const layout = buildLayout(DEFAULT_LAYOUT.id, "a");
  useLayoutStore.getState().load(layout);
  useLayoutStore.getState().toggleWindowLock(windowId("c0"), windowId("c0"));

  expect(useLayoutStore.getState().setSymbol(windowId("c0"), SK)).toEqual({
    changed: [],
    notice: "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.",
  });
  expect(useLayoutStore.getState().groupSymbols.a).toBe("005930");
  expect(symbols()).toEqual({ c0: "005930" });

  expect(useLayoutStore.getState().sendSymbolToLink("a", windowId("c0"), SK)).toEqual({
    changed: [],
    notice: "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.",
  });
  expect(useLayoutStore.getState().groupSymbols.a).toBe("005930");

  expect(useLayoutStore.getState().sendSymbolToLink("c", windowId("c0"), SK)).toEqual({
    changed: [],
    notice: "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.",
  });
  expect(useLayoutStore.getState().groupSymbols.a).toBe("005930");
  expect(useLayoutStore.getState().groupSymbols.c).toBeUndefined();
});

test("차트를 연 서버에서 작업 화면을 열지 않은 로그아웃 방문자는 종목을 주소에 실어 이동한다", () => {
  chartsLinked("a");
  useLayoutStore.setState({ lockedWindows: [] });
  useAccountStore.setState({ status: { state: "signed_out" } });
  usePersistStore.getState().setPhase({ kind: "restoring" });
  const visited: string[] = [];

  sendSymbolToLinkedChart({ code: "000810" }, (to) => visited.push(to));
  useServerModeStore.setState({ visitorAccess: "charts" });
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));
  expect(symbols()).toEqual({ c0: "000810" });
  usePersistStore.getState().setPhase({ kind: "visitor" });
  sendSymbolToLinkedChart(SK, (to) => visited.push(to));

  expect(visited).toEqual(["/chart", "/chart?symbol=000660", "/chart"]);
  expect(symbols()).toEqual({ c0: "000660" });
  usePersistStore.getState().setPhase({ kind: "restoring" });
  useAccountStore.setState({ status: null });
  useServerModeStore.setState({ visitorAccess: "closed" });
});
