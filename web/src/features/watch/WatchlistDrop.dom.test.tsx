// @vitest-environment happy-dom
import { act, createEvent, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { SYMBOL_DRAG_MIME, useSymbolDragStore, type SymbolDragPayload } from "../../stores/symbolDrag";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { WatchPanel } from "./Watchlist";
import { setWindowWatchColumns } from "./watchView";

function makeTransfer(payload: SymbolDragPayload) {
  const raw = JSON.stringify(payload);
  return {
    types: [SYMBOL_DRAG_MIME],
    dropEffect: "none",
    effectAllowed: "copy",
    getData: (type: string) => (type === SYMBOL_DRAG_MIME ? raw : ""),
    setData: vi.fn(),
  };
}

function seedWatchlist(list: Watchlist, collapsedWatchGroups: string[] = []) {
  useWatchlistStore.getState().load([list], 10);
  useUiStore.setState((s) => ({
    ...s,
    prefs: { ...DEFAULT_UI_PREFS, activeWatchlistId: list.id, collapsedWatchGroups },
  }));
}

beforeEach(() => {
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    if (String(input).startsWith("/api/quotes")) return Response.json([]);
    return Response.json({});
  }));
  useSymbolDragStore.getState().end();
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
});

resetDomAfterEach();

test("외부 종목을 접힌 그룹 헤더에 드래그하면 강조가 보이고 드롭 시 추가되며 그룹이 펼쳐진다", () => {
  seedWatchlist(
    {
      id: "L",
      name: "기본",
      symbols: ["005930"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930"] },
        { id: "g2", name: "2차전지", symbols: [] },
      ],
    },
    ["g2"],
  );
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);

  const payload: SymbolDragPayload = { code: "000660", name: "SK하이닉스", sourceWindow: windowId("ranking-1") };
  const dataTransfer = makeTransfer(payload);
  act(() => { useSymbolDragStore.getState().start(payload); });

  const groupWrapper = document.querySelector<HTMLElement>('[data-watch-group="g2"]')!;
  const headButton = screen.getByRole("button", { name: "2차전지 0종목" });
  const headBar = headButton.parentElement!;

  fireEvent.dragOver(headBar, { dataTransfer });
  expect(headBar.getAttribute("data-drop-state")).toBe("accept");
  expect(headBar.textContent).toContain("추가");
  expect(groupWrapper.getAttribute("data-symbol-drop-target")).toBe("group");

  fireEvent.drop(headBar, { dataTransfer });
  const saved = useWatchlistStore.getState().lists[0]!;
  expect(saved.symbols).toEqual(["005930", "000660"]);
  expect(saved.groups).toEqual([
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["000660"] },
  ]);
  expect(useUiStore.getState().prefs.collapsedWatchGroups).toEqual([]);
  expect(useSelectionStore.getState().toast?.text).toBe("SK하이닉스 · 2차전지에 넣었습니다");
  expect(useSymbolDragStore.getState().payload).toBeNull();
  expect(groupWrapper.hasAttribute("data-symbol-drop-target")).toBe(false);
});

test("이미 다른 그룹에 있는 종목을 다른 그룹 행 위에 드롭하면 중복 그룹 소속으로 그 행 앞에 넣고, 이미 같은 그룹이면 중복 없이 처리한다", () => {
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: ["005930", "086520"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930"] },
      { id: "g2", name: "2차전지", symbols: ["086520"] },
    ],
  });
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);

  const payload: SymbolDragPayload = { code: "005930", name: "삼성전자", sourceWindow: windowId("screener-1") };
  const dataTransfer = makeTransfer(payload);
  act(() => { useSymbolDragStore.getState().start(payload); });

  const targetRow = document.querySelector<HTMLLIElement>('[data-watch-group="g2"] li[data-code="086520"]')!;
  fireEvent.dragOver(targetRow, { dataTransfer });
  expect(document.querySelector('[data-watch-group="g2"]')?.getAttribute("data-symbol-drop-target")).toBe("group");
  fireEvent.drop(targetRow, { dataTransfer });

  const afterJoin = useWatchlistStore.getState().lists[0]!;
  expect(afterJoin.symbols).toEqual(["005930", "086520"]);
  expect(afterJoin.groups).toEqual([
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["005930", "086520"] },
  ]);

  const revisionBeforeDup = useWatchlistStore.getState().revision;
  act(() => { useSymbolDragStore.getState().start(payload); });
  const sameHead = screen.getByRole("button", { name: "반도체 1종목" }).parentElement!;
  fireEvent.dragOver(sameHead, { dataTransfer });
  expect(sameHead.textContent).toContain("이미 있음");
  fireEvent.drop(sameHead, { dataTransfer });

  expect(useWatchlistStore.getState().revision).toBe(revisionBeforeDup);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["005930"]);
  expect(useSelectionStore.getState().toast?.text).toBe("이미 반도체에 있습니다");
});

test("빈 관심종목과 목록 영역에 외부 종목을 드롭하면 목록에 추가하고 새 그룹 칸에 드롭하면 새 그룹을 만든다", () => {
  seedWatchlist({ id: "L", name: "기본", symbols: [], groups: [] });
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);

  const firstPayload: SymbolDragPayload = { code: "035420", name: "NAVER", sourceWindow: windowId("ranking-1") };
  const firstTransfer = makeTransfer(firstPayload);
  act(() => { useSymbolDragStore.getState().start(firstPayload); });

  const dropArea = document.querySelector<HTMLElement>("[data-watch-drop-area]")!;
  fireEvent.dragOver(dropArea, { dataTransfer: firstTransfer });
  expect(dropArea.getAttribute("data-symbol-drop-target")).toBe("list");
  fireEvent.drop(dropArea, { dataTransfer: firstTransfer });
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["035420"]);
  expect(dropArea.hasAttribute("data-symbol-drop-target")).toBe(false);

  const secondPayload: SymbolDragPayload = { code: "000660", name: "SK하이닉스", sourceWindow: windowId("screener-1") };
  const secondTransfer = makeTransfer(secondPayload);
  act(() => { useSymbolDragStore.getState().start(secondPayload); });

  const newGroupButton = screen.getByRole("button", { name: "새 그룹" });
  const newGroupWrap = newGroupButton.parentElement!;
  fireEvent.dragOver(newGroupWrap, { dataTransfer: secondTransfer });
  expect(newGroupButton.textContent).toContain("여기 놓으면 새 그룹으로 추가");
  fireEvent.drop(newGroupWrap, { dataTransfer: secondTransfer });

  const saved = useWatchlistStore.getState().lists[0]!;
  expect(saved.symbols).toEqual(["035420", "000660"]);
  expect(saved.groups).toHaveLength(2);
  expect(saved.groups[0]!.symbols).toEqual(["035420"]);
  expect(saved.groups[1]!.symbols).toEqual(["000660"]);
  expect(screen.getByRole("textbox", { name: "그룹 이름" })).toBeTruthy();
});

test("이미 그룹에 있는 종목을 올린 채 드래그를 취소해도 추가 배지나 삽입선이 번쩍이지 않고 즉시 정리된다", () => {
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: ["005930"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930"] },
      { id: "g2", name: "2차전지", symbols: [] },
    ],
  });
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);

  const payload: SymbolDragPayload = { code: "005930", name: "삼성전자", sourceWindow: windowId("ranking-1") };
  const dataTransfer = makeTransfer(payload);
  act(() => { useSymbolDragStore.getState().start(payload); });

  const row = document.querySelector<HTMLLIElement>('[data-watch-group="g1"] li[data-code="005930"]')!;
  const headBar = screen.getByRole("button", { name: "반도체 1종목" }).parentElement!;
  fireEvent.dragOver(row, { dataTransfer });
  expect(headBar.getAttribute("data-drop-state")).toBe("accept");
  expect(headBar.textContent).toContain("이미 있음");
  expect(row.className).not.toContain("shadow-[inset_0_2px_0_var(--accent)]");

  let sawAddFlash = false;
  let sawDropLineFlash = false;
  const observer = new MutationObserver(() => {
    if (headBar.textContent?.includes("추가")) sawAddFlash = true;
    if (row.className.includes("shadow-[inset_0_2px_0_var(--accent)]")) sawDropLineFlash = true;
  });
  observer.observe(headBar, { childList: true, subtree: true, characterData: true, attributes: true });
  observer.observe(row, { attributes: true, attributeFilter: ["class"] });

  act(() => { useSymbolDragStore.getState().end(); });
  observer.disconnect();

  expect(sawAddFlash).toBe(false);
  expect(sawDropLineFlash).toBe(false);
  expect(headBar.hasAttribute("data-drop-state")).toBe(false);
  expect(headBar.textContent).not.toContain("이미 있음");
});

function withElementMetrics(metrics: Readonly<Record<"clientWidth" | "clientHeight" | "scrollHeight", number | undefined>>, run: () => void) {
  const entries = (Object.entries(metrics) as [keyof typeof metrics, number | undefined][])
    .filter((entry): entry is [keyof typeof metrics, number] => entry[1] !== undefined);
  const originals = entries.map(([prop]) => [prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)] as const);
  for (const [prop, value] of entries) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
  }
  try {
    run();
  } finally {
    for (const [prop, descriptor] of originals) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, prop, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, prop);
    }
  }
}

test("다열 흐름에서 마지막 열 빈 바닥에 외부 종목을 드롭하면 마지막 그룹 끝에 추가된다", () => {
  const winId = windowId("watchlist");
  setWindowWatchColumns(winId, 3);
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: ["005930", "000660", "086520"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "g2", name: "2차전지", symbols: ["086520"] },
    ],
  });

  withElementMetrics({ clientWidth: 960, clientHeight: 320, scrollHeight: undefined }, () => {
    renderWithProviders(<WatchPanel id={winId} />);

    const columns = document.querySelectorAll<HTMLElement>("[data-watch-column]");
    expect(columns).toHaveLength(3);

    const lastTail = columns[2]!.querySelector<HTMLElement>("[data-watch-column-tail]")!;
    expect(lastTail.getAttribute("data-watch-column-tail")).toBe("g2");

    const payload: SymbolDragPayload = { code: "035420", name: "NAVER", sourceWindow: null };
    const dataTransfer = makeTransfer(payload);
    act(() => { useSymbolDragStore.getState().start(payload); });

    fireEvent.dragOver(lastTail, { dataTransfer });
    expect(lastTail.getAttribute("data-symbol-drop-target")).toBe("column-tail");

    fireEvent.drop(lastTail, { dataTransfer });
    const saved = useWatchlistStore.getState().lists[0]!;
    expect(saved.groups).toEqual([
      { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "g2", name: "2차전지", symbols: ["086520", "035420"] },
    ]);
    expect(lastTail.hasAttribute("data-symbol-drop-target")).toBe(false);
  });
});

test("다열 끌기 중 위아래 24px 가장자리에서 requestAnimationFrame으로 자동 스크롤하고 드롭 시 멈춘다", () => {
  const winId = windowId("watchlist");
  setWindowWatchColumns(winId, 2);
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: Array.from({ length: 30 }, (_, i) => String(100_000 + i)),
    groups: [],
  });

  const rafQueue: FrameRequestCallback[] = [];
  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

  try {
    withElementMetrics({ clientWidth: 700, clientHeight: 200, scrollHeight: 1200 }, () => {
      renderWithProviders(<WatchPanel id={winId} />);
      const scroller = document.querySelector<HTMLElement>(".overflow-y-auto")!;
      vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
        top: 100,
        bottom: 300,
        left: 0,
        right: 700,
        width: 700,
        height: 200,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      });

      const payload: SymbolDragPayload = { code: "035420", name: "NAVER", sourceWindow: windowId("ranking-1") };
      const dataTransfer = makeTransfer(payload);
      act(() => { useSymbolDragStore.getState().start(payload); });

      const dispatchDragOverAt = (clientY: number) => {
        const event = createEvent.dragOver(scroller, { dataTransfer });
        Object.defineProperty(event, "clientY", { value: clientY });
        fireEvent(scroller, event);
      };

      scroller.scrollTop = 100;
      dispatchDragOverAt(295);
      expect(rafQueue.length).toBeGreaterThan(0);
      rafQueue.shift()!(16);
      expect(scroller.scrollTop).toBeGreaterThan(100);

      const afterDown = scroller.scrollTop;
      dispatchDragOverAt(105);
      rafQueue.shift()!(32);
      expect(scroller.scrollTop).toBeLessThan(afterDown);

      fireEvent.dragLeave(scroller, { relatedTarget: document.body });
      expect(cancelSpy).toHaveBeenCalled();
    });
  } finally {
    rafSpy.mockRestore();
    cancelSpy.mockRestore();
  }
});

test("4열 관심종목 창을 360px로 줄이면 1열로 폴백하지만 저장된 view는 유지되고 다시 넓히면 4열로 복원된다", () => {
  const winId = windowId("watchlist");
  setWindowWatchColumns(winId, 4);
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: Array.from({ length: 12 }, (_, i) => String(100_000 + i)),
    groups: [],
  });

  const observers = new Set<ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class MockResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe() {
        observers.add(this.cb);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.cb);
      }
    },
  );

  let width = 1200;
  const origWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const origHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });

  const fireResize = () => {
    act(() => {
      for (const cb of observers) cb([], {} as ResizeObserver);
    });
  };

  try {
    const revBefore = useLayoutStore.getState().revision;
    renderWithProviders(<WatchPanel id={winId} />);
    expect(document.querySelectorAll("[data-watch-column]")).toHaveLength(4);

    width = 360;
    fireResize();
    expect(document.querySelectorAll("[data-watch-column]")).toHaveLength(1);
    const savedNarrow = useLayoutStore.getState().layout.windows.find((w) => w.id === winId);
    expect(savedNarrow?.kind === "watchlist" ? savedNarrow.view : undefined).toEqual({ arrange: "flow", columns: 4 });
    expect(useLayoutStore.getState().revision).toBe(revBefore);

    width = 1200;
    fireResize();
    expect(document.querySelectorAll("[data-watch-column]")).toHaveLength(4);
  } finally {
    if (origWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", origWidth);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    if (origHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origHeight);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  }
});
