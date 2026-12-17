// @vitest-environment happy-dom
import { act, createEvent, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import type { WatchGrid } from "../../layout/windows/watchGrid";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSymbolDragStore } from "../../stores/symbolDrag";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { WatchPanel } from "./Watchlist";

const WINDOW = windowId("watchlist");

function seed(grid: WatchGrid | null) {
  useLayoutStore.getState().setWindowWatchGrid(WINDOW, grid);
  useWatchlistStore.getState().load([{
    id: "L",
    name: "기본",
    symbols: ["005930", "000660", "086520", "035420"],
    groups: [
      { id: "chip", name: "반도체", symbols: ["005930", "000660"] },
      { id: "cell", name: "2차전지", symbols: ["086520"] },
      { id: "net", name: "인터넷", symbols: ["035420"] },
    ],
  }], 10);
  useUiStore.setState((s) => ({ ...s, prefs: { ...DEFAULT_UI_PREFS, collapsedWatchGroups: [] } }));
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
const groupsByCell = (): string[][] =>
  [...document.querySelectorAll("[data-watch-cell]")].map((cell) =>
    [...cell.querySelectorAll<HTMLElement>("[data-watch-group]")].map((group) => group.dataset.watchGroup!));
const symbolsOf = (groupId: string) => useWatchlistStore.getState().lists[0]!.groups.find((g) => g.id === groupId)?.symbols;
const groupHead = (name: RegExp): HTMLElement => screen.getByRole("button", { name }).parentElement!;
const undoLast = () => act(() => { useSelectionStore.getState().toast!.undo!.run(); });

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
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) =>
    String(input).startsWith("/api/quotes") ? Response.json([]) : Response.json({})));
  useSymbolDragStore.getState().end();
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
});

resetDomAfterEach();

test("한 칸에서 배열을 2 × 2로 늘리면 그룹은 첫 칸에 남고 새 칸은 빈다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(groupsByCell()).toEqual([["chip", "cell", "net"]]);

  fireEvent.click(screen.getByRole("button", { name: "배열 1열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(groupsByCell()).toEqual([["chip", "cell", "net"], [], [], []]);
});

test("배열을 줄이면 사라진 칸의 그룹이 가려졌다가 늘리면 다시 보인다", () => {
  seed({ cols: 2, rows: 2, cells: [["chip"], ["cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 2행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x1"));
  expect(groupsByCell()).toEqual([["chip"], ["cell"]]);

  expect(screen.queryByRole("button", { name: /가려진/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(groupsByCell()).toEqual([["chip"], ["cell"], ["net"], []]);
});

test("그룹 메뉴로 이 창에서 숨기면 자리와 종목은 남고, 되돌리거나 배열을 늘리면 다시 보인다", () => {
  const grid: WatchGrid = { cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] };
  seed(grid);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const hideCell = () => {
    fireEvent.click(screen.getByRole("button", { name: "2차전지 그룹 메뉴" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "이 창에서 숨기기" }));
  };
  hideCell();
  expect(groupsByCell()).toEqual([["chip"], ["net"]]);
  expect(symbolsOf("cell")).toEqual(["086520"]);
  expect(screen.getByText("3종목")).toBeTruthy();
  act(() => { useSelectionStore.getState().toast!.undo!.run(); });
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"]]);

  hideCell();
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-3x1"));
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"], []]);
});

test("보이는 그룹이 하나면 숨길 수 없다", () => {
  seed({ cols: 1, rows: 1, cells: [], hidden: ["cell", "net"] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "반도체 그룹 메뉴" }));
  expect(screen.getByRole("menuitem", { name: "이 창에서 숨기기" }).hasAttribute("disabled")).toBe(true);
});

test("종목을 다른 칸의 빈 바닥에 놓으면 그 칸의 마지막 그룹으로 복사하고 되돌리기를 내놓는다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!;
  dragTo(row, cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);

  expect(symbolsOf("chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("net")).toEqual(["035420", "005930"]);
  expect(useSelectionStore.getState().toast?.text).toMatch(/^복사했습니다: .+ → 인터넷$/);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("Shift를 누른 채 다른 칸의 그룹 머리에 놓으면 옮긴다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, groupHead(/^2차전지 1종목$/), { shiftKey: true });
  expect(symbolsOf("chip")).toEqual(["000660"]);
  expect(symbolsOf("cell")).toEqual(["086520", "005930"]);
});

test.each([
  ["그냥 놓으면 옮기고", {}, ["000660"]],
  ["Ctrl을 누르면 복사한다", { ctrlKey: true }, ["005930", "000660"]],
])("같은 칸의 다른 그룹에 %s", (_, keys, left) => {
  seed({ cols: 2, rows: 1, cells: [["chip", "cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, groupHead(/^2차전지 1종목$/), keys);
  expect(symbolsOf("chip")).toEqual(left);
  expect(symbolsOf("cell")).toEqual(["086520", "005930"]);
});

test("끄는 동안 놓을 곳에서 할 일을 알리고, 놓을 수 없는 곳은 까닭을 알린다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip", "cell"], ["net"]] });
  act(() => { useWatchlistStore.getState().put("L", "005930", "net", null); });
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
  expect(verbOver(source, groupHead(/^2차전지 1종목$/))).toBe("2차전지로 옮김");
  expect(verbOver(source, groupHead(/^인터넷 2종목$/))).toBe("인터넷에 복사");
  expect(verbOver(first, groupHead(/^인터넷 2종목$/))).toBe("인터넷에 이미 있음");
  expect(useSymbolDragStore.getState().verb).toBeNull();
});

test.each([
  ["그냥 놓으면 새 그룹에 복사하고", {}, ["005930", "000660"]],
  ["Shift를 누르면 새 그룹으로 옮긴다", { shiftKey: true }, ["000660"]],
])("종목을 빈 칸에 %s 이름 칸을 연다", (_, keys, left) => {
  seed({ cols: 3, rows: 1, cells: [["chip"], [], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, cellAt(1).querySelector<HTMLElement>(".watch-cell-empty")!, keys);
  const created = useWatchlistStore.getState().lists[0]!.groups.at(-1)!;
  expect(symbolsOf("chip")).toEqual(left);
  expect(created.symbols).toEqual(["005930"]);
  expect(groupsByCell()).toEqual([["chip"], [created.id], ["cell", "net"]]);
  expect(within(cellAt(1)).getByRole("textbox", { name: "그룹 이름" })).toBeTruthy();
});

test("그룹 머리를 다른 칸에 끌어 놓으면 그 칸으로 가고 목록의 그룹 순서는 그대로이며 되돌릴 수 있다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(groupHead(/^반도체 2종목$/), cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);
  expect(groupsByCell()).toEqual([[], ["cell", "net", "chip"]]);
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.id)).toEqual(["chip", "cell", "net"]);
  expect(useSelectionStore.getState().toast?.text).toBe("옮겼습니다: 반도체 → 칸 2");
  undoLast();
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"]]);
});

test("그룹을 끄는 동안에는 종목 놓기로 읽지 않는다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(groupHead(/^인터넷 1종목$/), cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!, { clientY: 1 });
  expect(groupsByCell()[0]).toContain("net");
  expect(symbolsOf("chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("net")).toEqual(["035420"]);
});

test("그룹 메뉴의 칸 지도로 옮기면 초점이 옮긴 그룹 머리로 가고, 위아래는 칸 안의 순서만 바꾼다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "반도체 그룹 메뉴" }));
  expect(screen.getByRole("button", { name: "칸 1" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "칸 2" }));
  expect(groupsByCell()).toEqual([[], ["cell", "net", "chip"]]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "반도체 2종목" }));

  fireEvent.click(screen.getByRole("button", { name: "반도체 그룹 메뉴" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "위로 옮기기" }));
  expect(groupsByCell()).toEqual([[], ["cell", "chip", "net"]]);
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.id)).toEqual(["chip", "cell", "net"]);
});

test("한 칸 배열에서 그룹 순서를 바꾸면 목록의 그룹 순서가 바뀐다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "반도체 그룹 메뉴" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "아래로 옮기기" }));
  expect(groupsByCell()).toEqual([["cell", "chip", "net"]]);
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.id)).toEqual(["cell", "chip", "net"]);
});

test("빈 칸의 새 그룹 단추는 그 칸에 그룹을 만든다", () => {
  seed({ cols: 2, rows: 2, cells: [["chip"], ["cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "칸 4에 새 그룹" }));
  const created = useWatchlistStore.getState().lists[0]!.groups.at(-1)!;
  expect(groupsByCell()).toEqual([["chip"], ["cell"], ["net"], [created.id]]);
});
