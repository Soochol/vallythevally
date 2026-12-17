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

function dragTo(source: HTMLElement, target: HTMLElement, patch: { ctrlKey?: boolean; clientY?: number } = {}) {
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

test("배열 단추에서 2 × 2를 고르면 그룹이 칸에 차례로 나뉘고, 줄이면 가려졌다가 단추로 다시 보인다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(groupsByCell()).toEqual([["chip", "cell", "net"]]);

  fireEvent.click(screen.getByRole("button", { name: "배열 1열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(groupsByCell()).toEqual([["chip"], ["cell"], ["net"], []]);

  fireEvent.click(screen.getByRole("button", { name: "배열 2열 2행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x1"));
  expect(groupsByCell()).toEqual([["chip"], ["cell"]]);

  fireEvent.click(screen.getByRole("button", { name: "가려진 1그룹" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "모두 보이기" }));
  expect(groupsByCell()).toEqual([["chip"], ["cell"], ["net"], []]);
});

test("그룹 메뉴로 이 창에서 숨기면 자리와 종목은 남고, 가려진 그룹 메뉴나 되돌리기로 다시 보인다", () => {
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
  fireEvent.click(screen.getByRole("button", { name: "가려진 1그룹" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^2차전지/ }));
  expect(groupsByCell()[1]!.toSorted()).toEqual(["cell", "net"]);
  expect(screen.queryByTestId("watch-hidden-btn")).toBeNull();
});

test("보이는 그룹이 하나면 숨길 수 없다", () => {
  seed({ cols: 1, rows: 1, cells: [], hidden: ["cell", "net"] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "반도체 그룹 메뉴" }));
  expect(screen.getByRole("menuitem", { name: "이 창에서 숨기기" }).hasAttribute("disabled")).toBe(true);
});

test("종목을 다른 칸의 빈 바닥에 놓으면 그 칸의 마지막 그룹으로 옮기고 되돌리기를 내놓는다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!;
  dragTo(row, cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);

  expect(symbolsOf("chip")).toEqual(["000660"]);
  expect(symbolsOf("net")).toEqual(["035420", "005930"]);
  expect(useSelectionStore.getState().toast?.text).toMatch(/^옮겼습니다: .+ → 인터넷$/);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("Ctrl을 누른 채 다른 칸의 그룹 머리에 놓으면 복사한다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, groupHead(/^2차전지 1종목$/), { ctrlKey: true });
  expect(symbolsOf("chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("cell")).toEqual(["086520", "005930"]);
});

test("종목을 빈 칸에 놓으면 그 칸에 새 그룹이 생긴다", () => {
  seed({ cols: 3, rows: 1, cells: [["chip"], [], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, cellAt(1).querySelector<HTMLElement>(".watch-cell-empty")!);
  const created = useWatchlistStore.getState().lists[0]!.groups.at(-1)!;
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
