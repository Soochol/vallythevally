// @vitest-environment happy-dom
import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { Watchlists } from "../../api/generated/Watchlists";
import { sendJson } from "../../api/http";
import { windowId } from "../../layout/kinds";
import type { WatchGrid } from "../../layout/windows/watchGrid";
import { type Autosave, startAutosave } from "../../persist/autosave";
import { createLayoutReceipt } from "../../persist/layoutReceipt";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { useSymbolDragStore } from "../../stores/symbolDrag";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { WatchPanel } from "./Watchlist";
import { useWatchViewStore } from "./watchView";
import { MEMO_LAST_STORAGE_KEY } from "../../lib/memoStyle";
import "./memoIconCatalog";

const WINDOW = windowId("watchlist");

const SINGLE_LIST: Watchlist = {
  id: "L",
  name: "기본",
  symbols: ["005930", "000660", "086520", "035420"],
  groups: [
    { id: "chip", name: "반도체", symbols: ["005930", "000660"] },
    { id: "cell", name: "2차전지", symbols: ["086520"] },
    { id: "net", name: "인터넷", symbols: ["035420"] },
  ],
};

const MULTI_LISTS: Watchlist[] = [
  {
    id: "L1",
    name: "반도체",
    symbols: ["005930", "000660"],
    groups: [{ id: "chip", name: "반도체", symbols: ["005930", "000660"] }],
  },
  {
    id: "L2",
    name: "2차전지",
    symbols: ["086520", "035420"],
    groups: [
      { id: "cell", name: "2차전지", symbols: ["086520"] },
      { id: "net", name: "인터넷", symbols: ["035420"] },
    ],
  },
  {
    id: "L3",
    name: "내일 볼 것",
    symbols: ["035720"],
    groups: [{ id: "watch", name: "", symbols: ["035720"] }],
  },
];

let server: Watchlists;
let autosave: Autosave | null = null;

function seed(grid: WatchGrid | null, lists: readonly Watchlist[] = [SINGLE_LIST]) {
  autosave?.stop();
  server = { revision: 10, lists: structuredClone([...lists]) };
  useLayoutStore.getState().setWindowWatchGrid(WINDOW, grid);
  useWatchlistStore.getState().load(structuredClone(server.lists), server.revision);
  usePersistStore.getState().setSave("watchlist", { kind: "idle" });
  useUiStore.setState((s) => ({ ...s, prefs: { ...DEFAULT_UI_PREFS } }));
  autosave = startAutosave({
    put: (path, body, opts) => sendJson("PUT", path, body, opts),
    toast: (text) => useSelectionStore.getState().showToast(text),
    revisions: { layout: 0, ui: 0, watchlist: server.revision },
    receipt: createLayoutReceipt(),
  });
}

function makeTransfer() {
  const data = new Map<string, string>();
  return {
    get types() { return [...data.keys()]; },
    dropEffect: "none",
    effectAllowed: "all",
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => { data.set(type, value); },
    setDragImage: vi.fn(),
  };
}

const cellAt = (index: number): HTMLElement => document.querySelector<HTMLElement>(`[data-watch-cell="${index}"]`)!;
const pickerAt = (index: number): HTMLElement => document.querySelector<HTMLElement>(`[data-watch-list-picker="${index}"]`)!;
const groupsByCell = (): string[][] =>
  [...document.querySelectorAll("[data-watch-cell]")].map((cell) =>
    [...cell.querySelectorAll<HTMLElement>("[data-watch-group]")].map((group) => group.dataset.watchGroup!));
const symbolsOf = (listId: string, groupId: string) =>
  useWatchlistStore.getState().lists.find((l) => l.id === listId)?.groups.find((g) => g.id === groupId)?.symbols;
const memo = (name: string): HTMLElement => screen.getByRole("button", { name: `메모 ${name}` });
const memoRow = (name: string): HTMLElement => memo(name).parentElement!;
const memosByCell = (): string[][] =>
  [...document.querySelectorAll("[data-watch-cell]")].map((cell) =>
    [...cell.querySelectorAll<HTMLElement>("li[data-code], [data-memo]")].map((line) =>
      line.closest<HTMLElement>("li[data-code]")?.dataset.code ?? line.getAttribute("aria-label")!));
const undoLast = () => act(() => { useSelectionStore.getState().toast!.undo!.run(); });
const currentGrid = () => {
  const win = useLayoutStore.getState().layout.windows.find((w) => w.id === WINDOW);
  return win?.kind === "watchlist" ? win.grid : undefined;
};

function dragTo(source: HTMLElement, target: HTMLElement, patch: { ctrlKey?: boolean; shiftKey?: boolean; clientY?: number } = {}) {
  const dataTransfer = makeTransfer();
  fireEvent.dragStart(source, { dataTransfer });
  for (const make of [createEvent.dragOver, createEvent.drop]) {
    const event = make(target, { dataTransfer });
    for (const [prop, value] of Object.entries(patch)) Object.defineProperty(event, prop, { value });
    fireEvent(target, event);
  }
  fireEvent.dragEnd(source, { dataTransfer });
}

beforeEach(() => {
  localStorage.removeItem(MEMO_LAST_STORAGE_KEY);
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/quotes")) return Response.json([]);
    if (url.startsWith("/api/watch/day")) return Response.json({ date: null, cellMinutes: 5, lines: [] });
    if (url.includes("watchlists") && init?.method === "PUT") {
      server = structuredClone(JSON.parse(String(init.body ?? "{}")) as Watchlists);
      return Response.json(structuredClone(server));
    }
    if (url.includes("watchlists")) return Response.json(structuredClone(server));
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      return Response.json(body);
    }
    return Response.json({});
  }));
  useSymbolDragStore.getState().end();
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null, putTarget: null });
});

afterEach(() => {
  autosave?.stop();
  autosave = null;
});

resetDomAfterEach();

test("한 칸에서는 목록 고르기가 창 머리에 있고 칸 머리는 없으며, 2 × 2로 늘리면 칸 머리로 옮겨지고 새 칸은 빈다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(document.querySelectorAll("[data-watch-cell-head]")).toHaveLength(0);
  expect(pickerAt(0).textContent).toContain("기본");
  expect(pickerAt(0).hasAttribute("data-head")).toBe(true);
  expect(groupsByCell()).toEqual([["chip", "cell", "net"]]);

  fireEvent.click(screen.getByRole("button", { name: "배열 1열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(document.querySelectorAll("[data-watch-cell-head]")).toHaveLength(4);
  expect(document.querySelector("[data-watch-list-picker][data-head]")).toBeNull();
  expect(pickerAt(0).textContent).toContain("기본");
  expect(pickerAt(1).textContent).toContain("목록 고르기");
  expect(groupsByCell()).toEqual([["chip", "cell", "net"], [], [], []]);
});

test("배열을 줄이면 사라진 칸의 목록이 보존되고 다시 늘리면 원래 칸에 돌아온다", () => {
  seed({ cols: 2, rows: 2, slots: ["L1", "L2", "L3"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 2행" }));
  fireEvent.focus(screen.getByTestId("watch-array-2x1"));
  expect(screen.getByTestId("watch-array-popover").textContent).toContain("1목록");
  fireEvent.click(screen.getByTestId("watch-array-2x1"));
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"]]);
  expect(currentGrid()?.slots).toEqual(["L1", "L2", "L3"]);

  fireEvent.click(screen.getByRole("button", { name: "배열 2열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"], ["watch"], []]);
});

test("다른 칸에 놓인 목록을 고르면 자리 바꿈 힌트가 보이고 두 칸의 자리를 바꾼다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(pickerAt(0));
  const menu = screen.getByRole("menu", { name: "관심종목 목록" });
  const l1 = within(menu).getByRole("menuitemradio", { name: /반도체/ });
  const l2 = within(menu).getByRole("menuitemradio", { name: /2차전지/ });
  const l3 = within(menu).getByRole("menuitemradio", { name: /내일 볼 것/ });
  expect(l1.getAttribute("aria-checked")).toBe("true");
  expect(l2.textContent).toContain("칸 2 · 자리 바꿈");
  expect(l3.textContent).toContain("1종목");

  fireEvent.click(l2);
  expect(pickerAt(0).textContent).toContain("2차전지");
  expect(pickerAt(1).textContent).toContain("반도체");
  expect(groupsByCell()).toEqual([["cell", "net"], ["chip"]]);
  expect(useSelectionStore.getState().toast?.text).toBe("칸 1과 칸 2의 자리를 바꿨습니다");
});

test("빈 칸은 안 보이는 목록 버튼을 보이고 모두 보이면 안내를 보이며 + 새 목록으로 바로 만든다", () => {
  seed({ cols: 2, rows: 2, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const empty2 = cellAt(2);
  expect(empty2.textContent).toContain("이 칸에서 볼 목록");
  fireEvent.click(within(empty2).getByRole("button", { name: /내일 볼 것/ }));
  expect(pickerAt(2).textContent).toContain("내일 볼 것");
  expect(groupsByCell()[2]).toEqual(["watch"]);

  const empty3 = cellAt(3);
  expect(empty3.textContent).toContain("모든 목록이 다른 칸에 있습니다");
  fireEvent.click(within(empty3).getByRole("button", { name: "+ 새 목록" }));

  const input = screen.getByRole("textbox", { name: "목록 이름" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("alert").textContent).toBe("목록 이름을 입력하세요");

  fireEvent.change(input, { target: { value: "반도체" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("alert").textContent).toBe("같은 이름의 목록이 이미 있습니다");

  fireEvent.change(input, { target: { value: "취소할이름" } });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "목록 이름" })).toBeNull();
  expect(document.activeElement).toBe(pickerAt(3));
  expect(useWatchlistStore.getState().lists.some((l) => l.name === "취소할이름")).toBe(false);

  fireEvent.click(within(empty3).getByRole("button", { name: "+ 새 목록" }));
  const nextInput = screen.getByRole("textbox", { name: "목록 이름" });
  fireEvent.change(nextInput, { target: { value: "방산" } });
  fireEvent.keyDown(nextInput, { key: "Enter" });
  expect(screen.queryByRole("textbox", { name: "목록 이름" })).toBeNull();
  expect(pickerAt(3).textContent).toContain("방산");
  expect(useWatchlistStore.getState().lists.some((l) => l.name === "방산")).toBe(true);
});

test("한 칸이 비어 있을 때 + 새 목록을 누르면 창 머리 목록 고르기에 입력창이 열린다", () => {
  seed({ cols: 1, rows: 1, slots: [] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(pickerAt(0).hasAttribute("data-head")).toBe(true);
  fireEvent.click(within(cellAt(0)).getByRole("button", { name: "+ 새 목록" }));
  const input = screen.getByRole("textbox", { name: "목록 이름" });
  fireEvent.change(input, { target: { value: "조선" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("textbox", { name: "목록 이름" })).toBeNull();
  expect(pickerAt(0).textContent).toContain("조선");
  expect(useWatchlistStore.getState().lists.some((l) => l.name === "조선")).toBe(true);
});

test("목록 메뉴에서 이름 바꾸기와 지우기가 동작하고, 마지막 목록은 지울 수 없다", async () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(pickerAt(0));
  const deleteDisabled = screen.getByRole("menuitem", { name: /목록 지우기/ });
  expect(deleteDisabled.hasAttribute("disabled")).toBe(true);
  expect(deleteDisabled.textContent).toContain("마지막 목록");

  fireEvent.click(screen.getByRole("menuitem", { name: "이름 바꾸기…" }));
  const input = screen.getByRole("textbox", { name: "목록 이름" }) as HTMLInputElement;
  expect(input.value).toBe("기본");
  fireEvent.change(input, { target: { value: "핵심" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(pickerAt(0).textContent).toContain("핵심");

  act(() => { seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS); });
  fireEvent.click(pickerAt(1));
  fireEvent.click(screen.getByRole("menuitem", { name: /목록 지우기/ }));
  expect(useWatchlistStore.getState().lists.map((l) => l.id)).toEqual(["L1", "L3"]);
  expect(pickerAt(1).textContent).toContain("목록 고르기");

  undoLast();
  await waitFor(() => {
    expect(useWatchlistStore.getState().lists.map((l) => l.id)).toEqual(["L1", "L2", "L3"]);
    expect(pickerAt(1).textContent).toContain("2차전지");
  });
});

test("메모 메뉴에는 이 창에서 숨기기와 칸 지도가 없다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("반도체"));
  expect(screen.queryByRole("menuitem", { name: "이 창에서 숨기기" })).toBeNull();
  expect(screen.queryByRole("button", { name: "칸 1" })).toBeNull();
  expect(screen.queryByRole("button", { name: "칸 2" })).toBeNull();
});

test("종목을 다른 칸의 빈 바닥에 놓으면 그 칸 목록의 마지막 그룹으로 복사하고 한 번에 되돌린다", async () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!;
  dragTo(row, cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);

  expect(symbolsOf("L1", "chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("L2", "net")).toEqual(["035420", "005930"]);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
  undoLast();
  await waitFor(() => {
    expect(symbolsOf("L1", "chip")).toEqual(["005930", "000660"]);
    expect(symbolsOf("L2", "net")).toEqual(["035420"]);
  });
});

test("Shift를 누른 채 다른 칸의 메모에 놓으면 옮기고 한 번에 되돌린다", async () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, memoRow("2차전지"), { shiftKey: true });
  expect(symbolsOf("L1", "chip")).toEqual(["000660"]);
  expect(symbolsOf("L2", "cell")).toEqual(["005930", "086520"]);
  undoLast();
  await waitFor(() => {
    expect(symbolsOf("L1", "chip")).toEqual(["005930", "000660"]);
    expect(symbolsOf("L2", "cell")).toEqual(["086520"]);
  });
});

test.each([
  ["그냥 놓으면 옮기고", {}, ["000660"]],
  ["Ctrl을 누르면 복사한다", { ctrlKey: true }, ["005930", "000660"]],
])("같은 칸의 다른 그룹에 %s", (_, keys, left) => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, memoRow("2차전지"), keys);
  expect(symbolsOf("L", "chip")).toEqual(left);
  expect(symbolsOf("L", "cell")).toEqual(["005930", "086520"]);
});

test("끄는 동안 놓을 곳에서 할 일을 알리고, 놓을 수 없는 곳은 까닭을 알린다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, [
    {
      id: "L1",
      name: "주목",
      symbols: ["005930", "000660", "086520"],
      groups: [
        { id: "chip", name: "반도체", symbols: ["005930", "000660"] },
        { id: "cell", name: "2차전지", symbols: ["086520"] },
      ],
    },
    {
      id: "L2",
      name: "인터넷",
      symbols: ["005930", "035420"],
      groups: [{ id: "net", name: "인터넷", symbols: ["005930", "035420"] }],
    },
  ]);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const source = cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!;
  const verbOver = (from: HTMLElement, target: HTMLElement) => {
    const dataTransfer = makeTransfer();
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    const { verb } = useSymbolDragStore.getState();
    fireEvent.dragEnd(from, { dataTransfer });
    return verb;
  };
  const first = cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!;
  expect(verbOver(source, first)).toBe("순서 바꾸기");
  expect(verbOver(source, source)).toBeNull();
  expect(verbOver(source, memoRow("2차전지"))).toBe("2차전지로 옮김");
  expect(verbOver(source, memoRow("인터넷"))).toBe("인터넷에 복사");
  expect(verbOver(first, memoRow("인터넷"))).toBe("인터넷에 이미 있음");
  expect(useSymbolDragStore.getState().verb).toBeNull();
});

test("목록이 없는 빈 칸에 종목이나 메모를 끌어 놓으면 무시한다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", null] }, [MULTI_LISTS[0]!]);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const empty = cellAt(1).querySelector<HTMLElement>(".watch-cell-empty")!;
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, empty);
  dragTo(memoRow("반도체"), empty);
  expect(useWatchlistStore.getState().lists).toHaveLength(1);
  expect(symbolsOf("L1", "chip")).toEqual(["005930", "000660"]);
  expect(currentGrid()?.slots).toEqual(["L1"]);
});

test("메모를 다른 칸에 끌어 놓으면 아래 종목과 함께 그 목록으로 옮기고, 원본에는 빈 그룹을 남기며 한 번에 되돌린다", async () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(memoRow("반도체"), cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);
  const after = useWatchlistStore.getState().lists;
  expect(after[0]!.symbols).toEqual([]);
  expect(after[0]!.groups).toHaveLength(1);
  expect(after[0]!.groups[0]!.name).toBe("");
  expect(after[1]!.groups.map((g) => g.id)).toEqual(["cell", "net", "chip"]);
  expect(after[1]!.symbols).toEqual(["086520", "035420", "005930", "000660"]);

  undoLast();
  await waitFor(() => {
    const restored = useWatchlistStore.getState().lists;
    expect(restored[0]!.groups.map((g) => g.id)).toEqual(["chip"]);
    expect(restored[0]!.symbols).toEqual(["005930", "000660"]);
    expect(restored[1]!.groups.map((g) => g.id)).toEqual(["cell", "net"]);
  });
});

test("메모를 끄는 동안에는 종목 놓기로 읽지 않는다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(memoRow("인터넷"), cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!, { clientY: 1 });
  expect(groupsByCell()[0]).toContain("net");
  expect(symbolsOf("L1", "chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("L1", "net")).toEqual(["035420"]);
});

test("메모를 같은 칸의 줄 위에 놓으면 메모 줄만 옮겨지고 종목 순서는 그대로다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(memoRow("2차전지"), cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!, { clientY: -1 });
  expect(memosByCell()).toEqual([["메모 반도체", "005930", "메모 2차전지", "000660", "086520", "메모 인터넷", "035420"]]);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("색이 있는 메모를 지우면 색도 지워지고, 되돌리기를 누르면 색까지 돌아온다", async () => {
  seed(null, [
    {
      ...SINGLE_LIST,
      groups: [
        { id: "chip", name: "반도체", icon: "cpu", color: "#6D4EBF", symbols: ["005930", "000660"] },
        { id: "cell", name: "2차전지", color: "#776100", symbols: ["086520"] },
        { id: "net", name: "인터넷", symbols: ["035420"] },
      ],
    },
  ]);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "메모 2차전지, 기본 노랑 배경" }), { key: "Delete", code: "Delete" });
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => [g.id, g.color])).toEqual([["chip", "#6D4EBF"], ["net", undefined]]);
  undoLast();
  await waitFor(() => {
    expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => [g.id, g.color])).toEqual([["chip", "#6D4EBF"], ["cell", "#776100"], ["net", undefined]]);
  });
  fireEvent.keyDown(screen.getByRole("button", { name: "메모 반도체, 기본 보라 배경" }), { key: "Delete", code: "Delete" });
  expect(useWatchlistStore.getState().lists[0]!.groups[0]).toEqual({ id: "chip", name: "", symbols: ["005930", "000660"] });
  undoLast();
  await waitFor(() => {
    expect(useWatchlistStore.getState().lists[0]!.groups[0]).toEqual({ id: "chip", name: "반도체", icon: "cpu", color: "#6D4EBF", symbols: ["005930", "000660"] });
  });
});

test("빈칸은 없어지고 그 아래 종목은 순서 그대로 위 묶음에 붙는다", () => {
  seed(null, [
    {
      ...SINGLE_LIST,
      groups: [
        { id: "top", name: "", color: "#007061", symbols: ["035420"] },
        { id: "chip", name: "반도체", symbols: ["005930"] },
        { id: "gap", name: "", symbols: ["000660"] },
        { id: "strip", name: "", color: "#6D4EBF", symbols: ["086520", "005930"] },
      ],
    },
  ]);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(memosByCell()).toEqual([["035420", "메모 반도체", "005930", "000660", "086520"]]);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]).toEqual({ id: "top", name: "", symbols: ["035420"] });
});

test("글자를 쓰지 않고 닫은 메모는 남지 않고 종목은 제자리에 있다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const before = structuredClone(useWatchlistStore.getState().lists[0]!.groups);
  const row = cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!;
  fireEvent.contextMenu(row);
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 넣기 메모" }));
  fireEvent.click(screen.getByRole("button", { name: "기본 보라" }));
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(before.length + 1);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "메모 글자" }), { key: "Enter" });
  expect(useWatchlistStore.getState().lists[0]!.groups).toEqual(before);
});

test("메모를 고치다 Escape를 누르면 글자와 색이 고치기 전으로 돌아간다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("2차전지"));
  fireEvent.click(screen.getByRole("menuitem", { name: /^고치기/ }));
  const input = screen.getByRole("textbox", { name: "메모 글자" });
  expect(input.closest("[data-memo-row]")).not.toBeNull();
  fireEvent.change(input, { target: { value: "배터리" } });
  fireEvent.click(screen.getByRole("button", { name: "기본 보라" }));
  expect(useWatchlistStore.getState().lists[0]!.groups[1]).toMatchObject({ name: "배터리", color: "#6D4EBF" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "메모 글자" })).toBeNull();
  expect(useWatchlistStore.getState().lists[0]!.groups[1]).toEqual({ id: "cell", name: "2차전지", symbols: ["086520"] });
});

test("메모 메뉴에서 색을 고르고 묶음째 맨 위로 올린다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("반도체"));
  expect(screen.queryByRole("menuitem", { name: "묶음째 맨 위로" })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape" });
  fireEvent.contextMenu(memo("인터넷"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "기본 청록" }));
  expect(useWatchlistStore.getState().lists[0]!.groups[2]).toMatchObject({ id: "net", color: "#007061" });
  fireEvent.click(screen.getByRole("menuitem", { name: "묶음째 맨 위로" }));
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.id)).toEqual(["net", "chip", "cell"]);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("이 묶음만 겹쳐 보기는 겹쳐 보기로 바꾸고 그 묶음을 고른다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("인터넷"));
  fireEvent.click(screen.getByRole("menuitem", { name: "이 묶음만 겹쳐 보기" }));
  expect(within(screen.getByRole("group", { name: "겹쳐 볼 묶음" })).getByRole("button", { name: "인터넷" }).getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelectorAll("li[data-code]")).toHaveLength(0);
  act(() => useWatchViewStore.setState({ views: {} }));
  expect(document.querySelectorAll("li[data-code]").length).toBeGreaterThan(0);
});

test("종목 메뉴의 위에 넣기는 그 줄 위에 글자 칸을 열고, 쓴 글자는 곧바로 메모가 된다", async () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!);
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 넣기 메모" }));

  const input = screen.getByRole("textbox", { name: "메모 글자" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "관찰" } });
  fireEvent.click(screen.getByRole("button", { name: "아이콘" }));
  const starButton = await screen.findByRole("button", { name: "별" });
  fireEvent.click(starButton);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("textbox", { name: "메모 글자" })).toBeNull();
  expect(memosByCell()[0]!.slice(0, 4)).toEqual(["메모 반도체", "005930", "메모 관찰", "000660"]);
  expect(useWatchlistStore.getState().lists[0]!.groups[1]).toMatchObject({ name: "관찰", icon: "star", symbols: ["000660"] });
});

test("종목 줄에서 Ctrl+Space를 누르면 그 줄 위에서 메모 글자를 바로 쓴다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!;
  row.focus();
  fireEvent.keyDown(row, { key: " ", code: "Space", ctrlKey: true });
  const input = screen.getByRole("textbox", { name: "메모 글자" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "관찰" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(memosByCell()[0]!.slice(0, 4)).toEqual(["메모 반도체", "005930", "메모 관찰", "000660"]);
});

test("관심종목 줄 키는 단축키 설정에서 바꾼 키를 따른다", () => {
  seed(null);
  act(() => useUiStore.getState().setHotkeys({ watchBlankAbove: ["Alt+KeyB"], watchRemove: ["KeyX"] }));
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = () => cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!;
  expect(row().getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown Alt+Home Alt+B Shift+Enter X Shift+F10");

  fireEvent.keyDown(row(), { key: " ", code: "Space", ctrlKey: true });
  fireEvent.keyDown(row(), { key: "Delete", code: "Delete" });
  expect(memosByCell()[0]!.slice(0, 3)).toEqual(["메모 반도체", "005930", "000660"]);

  fireEvent.keyDown(row(), { key: "b", code: "KeyB", altKey: true });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "메모 글자" }), { key: "Enter" });

  fireEvent.contextMenu(row());
  expect(screen.getByRole("menuitem", { name: /^빼기/ }).textContent).toContain("X");
  fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape" });

  fireEvent.keyDown(row(), { key: "x", code: "KeyX" });
  expect(useWatchlistStore.getState().lists[0]!.symbols).not.toContain("000660");
});

test("메모를 지우면 아래 종목은 위에 붙고 되돌릴 수 있다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("2차전지"));
  fireEvent.click(screen.getByRole("menuitem", { name: /^지우기/ }));
  expect(memosByCell()).toEqual([["메모 반도체", "005930", "000660", "086520", "메모 인터넷", "035420"]]);
  expect(useSelectionStore.getState().toast).toMatchObject({ text: "지웠습니다. 종목은 그대로입니다" });
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("위에 종목 추가는 고른 줄 앞을 넣을 곳으로 종목 찾기를 연다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!);
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 넣기 종목" }));
  expect(useSelectionStore.getState().putTarget).toMatchObject({ listId: "L1", groupId: "chip", before: "000660" });
  act(() => { useSelectionStore.setState({ dialog: null }); });

  fireEvent.contextMenu(memo("인터넷"));
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 넣기 종목" }));
  expect(useSelectionStore.getState().putTarget).toEqual({ listId: "L2", groupId: "cell", above: "인터넷" });
});

test("빈 바닥의 메뉴는 그 칸 목록 맨 아래에 메모를 넣는다", () => {
  seed({ cols: 2, rows: 1, slots: ["L1", "L2"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);
  fireEvent.click(screen.getByRole("menuitem", { name: "맨 아래에 넣기 메모" }));
  const input = screen.getByRole("textbox", { name: "메모 글자" });
  fireEvent.change(input, { target: { value: "내일" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(memosByCell()).toEqual([["메모 반도체", "005930", "000660"], ["메모 2차전지", "086520", "메모 인터넷", "035420", "메모 내일"]]);
});

test("옮기기 옆 목록에서 이 목록의 메모와 다른 목록으로 옮기거나 복사하고 되돌린다", async () => {
  const lists: Watchlist[] = [
    {
      id: "L1",
      name: "반도체",
      symbols: ["005930", "000660"],
      groups: [{ id: "chip", name: "반도체", symbols: ["005930"] }, { id: "later", name: "나중에", symbols: ["000660"] }],
    },
    { id: "L2", name: "2차전지", symbols: ["005930"], groups: [{ id: "cell", name: "", symbols: ["005930"] }] },
    { id: "L3", name: "내일 볼 것", symbols: ["035720"], groups: [{ id: "watch", name: "", symbols: ["035720"] }] },
  ];
  seed({ cols: 1, rows: 1, slots: ["L1"] }, lists);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const openMove = () => {
    fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"] [data-main]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: /^옮기기/ }));
    return screen.getByRole("menu", { name: /옮기기$/ });
  };

  const menu = openMove();
  expect(within(menu).getAllByRole("menuitem").map((el) => el.getAttribute("aria-label") ?? el.textContent)).toEqual([
    "나중에", "2차전지 옮기기", "2차전지 복사", "내일 볼 것 옮기기", "내일 볼 것 복사", "새 목록으로 옮기기",
  ]);
  expect(within(menu).getByRole("menuitem", { name: "2차전지 복사" }).hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("menu", { name: /옮기기$/ })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: /^옮기기/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "나중에" }));
  expect(symbolsOf("L1", "later")).toEqual(["000660", "005930"]);
  undoLast();
  await waitFor(() => expect(symbolsOf("L1", "chip")).toEqual(["005930"]));

  fireEvent.click(within(openMove()).getByRole("menuitem", { name: "내일 볼 것 복사" }));
  expect(symbolsOf("L1", "chip")).toEqual(["005930"]);
  expect(symbolsOf("L3", "watch")).toEqual(["035720", "005930"]);
  undoLast();
  await waitFor(() => expect(symbolsOf("L3", "watch")).toEqual(["035720"]));

  fireEvent.click(within(openMove()).getByRole("menuitem", { name: "내일 볼 것 옮기기" }));
  expect(symbolsOf("L1", "chip")).toEqual([]);
  expect(symbolsOf("L3", "watch")).toEqual(["035720", "005930"]);
});

test("옮기기 옆 목록에서 새 목록 이름을 입력해 바로 만들고 옮길 수 있다", () => {
  seed({ cols: 1, rows: 1, slots: ["L1"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);

  fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"] [data-main]')!);
  fireEvent.click(screen.getByRole("menuitem", { name: /^옮기기/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "새 목록으로 옮기기" }));
  const naming = screen.getByRole("textbox", { name: "새 목록 이름" });
  fireEvent.change(naming, { target: { value: "방산" } });
  fireEvent.keyDown(naming, { key: "Enter" });

  expect(screen.queryByRole("menu")).toBeNull();
  expect(symbolsOf("L1", "chip")).toEqual(["000660"]);
  expect(useWatchlistStore.getState().lists.at(-1)).toMatchObject({ name: "방산", symbols: ["005930"] });
});

test("빈 목록은 읽었으면 없다고, 읽지 못했으면 불러오지 못했다고 알린다", () => {
  usePersistStore.setState({ phase: { kind: "ready" } });
  seed(null, [{ id: "L", name: "기본", symbols: [], groups: [{ id: "g", name: "", symbols: [] }] }]);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(screen.getByText("관심종목이 없습니다")).toBeTruthy();
  expect(screen.queryByText("관심종목을 불러오지 못했습니다")).toBeNull();

  act(() => usePersistStore.getState().setPhase({ kind: "offline", message: "" }));
  expect(screen.getByText("관심종목을 불러오지 못했습니다")).toBeTruthy();
  expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
  expect(screen.queryByText("관심종목이 없습니다")).toBeNull();
});

test("종목 메뉴에서 줄을 가리키면 넣을 자리나 빠질 줄을 목록에 먼저 보인다", () => {
  seed({ cols: 1, rows: 1, slots: ["L1"] }, MULTI_LISTS);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = (code: string) => cellAt(0).querySelector<HTMLElement>(`li[data-code="${code}"]`)!;
  fireEvent.contextMenu(row("000660").querySelector<HTMLElement>("[data-main]")!);
  const menu = screen.getByRole("menu", { name: /행 동작$/ });
  const point = (name: RegExp) => fireEvent.pointerOver(within(menu).getByRole("menuitem", { name }));

  point(/^위에 넣기 종목/);
  expect(within(row("000660")).getByTestId("watch-gap").textContent).toBe("여기에 종목");
  point(/^위에 넣기 메모/);
  expect(within(row("000660")).getByTestId("watch-gap").textContent).toBe("여기에 메모");
  point(/^빼기/);
  expect(row("000660").hasAttribute("data-leaving")).toBe(true);
  expect(screen.queryByTestId("watch-gap")).toBeNull();
  fireEvent.pointerLeave(menu);
  expect(row("000660").hasAttribute("data-leaving")).toBe(false);
});
