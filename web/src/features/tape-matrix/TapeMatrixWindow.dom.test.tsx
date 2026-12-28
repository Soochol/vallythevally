// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Venue } from "../../api/generated/Venue";
import type { ViMarket } from "../../api/generated/ViMarket";
import type { ViState } from "../../api/generated/ViState";
import { useServerClock } from "../../api/serverClock";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { type WindowId, windowId } from "../../layout/kinds";
import { type TapeGrid, type TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { resetActiveWindow } from "../../stores/activeWindow";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { expectedHistoryStore, marketSocket, quoteBook, viBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useSymbolDragStore } from "../../stores/symbolDrag";
import type { HubEvent, StreamRef } from "../../feed/protocol";
import { liveExpected } from "../../stores/liveExpected";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { EMPTY_BOOK } from "../book/bookModel";
import type { BookFeed } from "../book/useBookFeed";

const feeds = new Map<string, BookFeed>();
const feedCalls: { code: string; venue: string; lastTrade: unknown; enabled: boolean; summary: boolean | undefined }[] = [];
const sentToLinked: string[] = [];
const EMPTY_WATCH_QUOTE = { quote: undefined, limited: false, stale: false } as const;
type Intersection = { visible: (element: Element) => boolean; deliver: "now" | "manual" };
let intersection: Intersection = { visible: () => true, deliver: "now" };
const pendingObservers = new Set<{ run(): void }>();

class ControlledIntersectionObserver {
  private readonly targets = new Set<Element>();
  private readonly handle = { run: () => this.run() };
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(element: Element) {
    this.targets.add(element);
    if (intersection.deliver === "now") this.run();
    else pendingObservers.add(this.handle);
  }
  unobserve(element: Element) {
    this.targets.delete(element);
  }
  disconnect() {
    this.targets.clear();
    pendingObservers.delete(this.handle);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  private run() {
    const entries = [...this.targets].map((target) => ({ target, isIntersecting: intersection.visible(target) }) as IntersectionObserverEntry);
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

const deliverIntersections = () => act(() => pendingObservers.forEach((observer) => observer.run()));
const watchQuotes = new Map<string, { quote: Quote | undefined; limited: boolean; stale: boolean }>();

vi.mock("../book/useBookFeed", () => ({
  useBookFeed: (code: string, venue: string, lastTrade: unknown, enabled = true, options?: { summary?: boolean }) => {
    feedCalls.push({ code, venue, lastTrade, enabled, summary: options?.summary });
    const feed = feeds.get(`${code}:${venue}`) ?? feeds.get(code) ?? idleFeed();
    const trade = lastTrade as { price: number; t: number } | null;
    return trade !== null && trade.t >= (feed.lastPriceAt ?? 0) ? { ...feed, lastPrice: trade.price, lastPriceAt: trade.t } : feed;
  },
}));

vi.mock("../screener/resultActions", () => ({
  openResultInCell: async (_queryClient: unknown, code: string) => {
    sentToLinked.push(code);
  },
  dropPendingOpen: () => {},
}));

import { TapeMatrixWindow } from "./TapeMatrixWindow";

const winId = windowId("tm-dom");
const SAMSUNG: SymbolInfo = { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true };
const HYNIX: SymbolInfo = { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true };
const NAVER: SymbolInfo = { code: "035420", name: "NAVER", market: "kospi", kind: "common", nxtEnabled: false };
const CATALOG = [SAMSUNG, HYNIX, NAVER];

function idleFeed(overrides: Partial<BookFeed> = {}): BookFeed {
  return {
    book: EMPTY_BOOK,
    closingDepth: { regular: null, nxt: null },
    afterHours: null,
    lastPrice: null,
    lastPriceAt: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: true,
    rejected: null,
    receiving: true,
    snapshotFailed: false,
    retry: () => {},
    ...overrides,
  };
}

function bookOf(basePrice: number, levels = 10, quantityUnit = 100, t = 1): BookFeed["book"] {
  const asks = Array.from({ length: levels }, (_, i) => ({ price: basePrice + (i + 1) * 100, quantity: (i + 1) * quantityUnit, change: 0 }));
  const bids = Array.from({ length: levels }, (_, i) => ({ price: basePrice - i * 100, quantity: (i + 1) * quantityUnit * 2, change: 0 }));
  return {
    phase: "live",
    view: {
      t,
      asks,
      bids,
      totalAsk: asks.reduce((sum, l) => sum + l.quantity, 0),
      totalBid: bids.reduce((sum, l) => sum + l.quantity, 0),
      expected: null,
    },
  };
}

function seedWindow(grid?: TapeGrid, show?: TapeMatrixShow, link: "a" | null = null) {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: winId, link, kind: "tape_matrix", ...(grid ? { grid } : {}), ...(show ? { show } : {}) },
    ],
  });
}

const gridOf = (id: WindowId = winId): TapeGrid | undefined => {
  const win = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
  return win?.kind === "tape_matrix" ? win.grid : undefined;
};
const cellsOf = (id: WindowId = winId) => gridOf(id)?.cells ?? [];

function renderWindow() {
  const client = createTestQueryClient();
  for (const info of CATALOG) client.setQueryData(["symbol", info.code], info);
  return renderWithProviders(<TapeMatrixWindow id={winId} />, { client });
}

const cellEl = (index: number) => screen.getByTestId(`tape-cell-${index}`);
const allCells = () => Array.from(document.querySelectorAll<HTMLElement>("[data-tape-cell]"));
const filledCells = () => allCells().filter((el) => el.dataset.state === "filled");
const rowCount = (el: HTMLElement) => el.querySelectorAll(".tm-lvl").length;

const gridPick = async (cols: number, rows: number) => {
  fireEvent.click(screen.getByTestId("tape-array-btn"));
  fireEvent.click(await screen.findByTestId(`tape-array-${cols}x${rows}`));
};

function startDrag(payload: { code: string; name: string; sourceWindow?: WindowId | null; cell?: { index: number; venue?: Venue } }) {
  act(() => useSymbolDragStore.getState().start({ code: payload.code, name: payload.name, sourceWindow: payload.sourceWindow ?? windowId("watchlist"), ...(payload.cell ? { cell: payload.cell } : {}) }));
}

function dropOn(el: Element) {
  fireEvent.dragOver(el);
  fireEvent.drop(el);
}

const pressUndo = () => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", ctrlKey: true });

beforeEach(() => {
  installDomShims();
  feeds.clear();
  feedCalls.length = 0;
  sentToLinked.length = 0;
  localStorage.clear();
  stubFetch(({ pathname }) => {
    const match = /^\/api\/symbols\/([^/]+)$/.exec(pathname);
    const info = match ? CATALOG.find((item) => item.code === match[1]) : undefined;
    return info ? { body: info } : { status: 404, body: {} };
  });
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useSelectionStore.setState({ dialog: null });
  useSelectionStore.getState().clearToasts();
  useSymbolDragStore.getState().end();
  resetActiveWindow();
  vi.spyOn(quoteBook, "lease").mockImplementation(() => () => {});
  vi.spyOn(quoteBook, "subscribe").mockImplementation(() => () => {});
  watchQuotes.clear();
  intersection = { visible: () => true, deliver: "now" };
  pendingObservers.clear();
  vi.stubGlobal("IntersectionObserver", ControlledIntersectionObserver);
  vi.spyOn(quoteBook, "get").mockImplementation((code) => watchQuotes.get(`${code}:${useUiStore.getState().prefs.venue}`) ?? EMPTY_WATCH_QUOTE);
});

afterEach(() => {
  expectedHistoryStore.clear();
  useServerClock.setState({ serverTimeOrigin: null });
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("배열과 빈 칸", () => {
  it("새 창은 2×2 빈 칸이다", () => {
    seedWindow();
    renderWindow();
    expect(allCells()).toHaveLength(4);
    expect(allCells().every((el) => el.dataset.state === "empty")).toBe(true);
    expect(cellEl(2).textContent).toBe("3번 칸에 종목 넣기");
    expect(cellEl(2).getAttribute("title")).toBe("끌어다 놓거나 눌러서 검색");
    expect(screen.getByTestId("tape-array-btn").textContent).toContain("2 × 2");
    expect(feedCalls).toHaveLength(0);
  });

  it("도구 막대의 배열 단추로 1×1부터 10×5까지 고르면 고른 수만큼 칸이 생긴다", async () => {
    seedWindow();
    renderWindow();
    for (const [cols, rows] of [[1, 1], [3, 2], [10, 5]] as const) {
      await gridPick(cols, rows);
      expect(allCells()).toHaveLength(cols * rows);
      expect(screen.getByTestId("tape-array-btn").textContent).toContain(`${cols} × ${rows}`);
      expect(allCells().every((el) => el.dataset.state === "empty")).toBe(true);
    }
    expect(gridOf()).toEqual({ cols: 10, rows: 5, cells: [] });
  });

  it("배열 선택은 가리키거나 초점을 둔 배열을 미리 보이고 방향키로 옮기며 가려지는 종목 수를 알린다", async () => {
    seedWindow({ cols: 3, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }, null, null, { symbol: "035420" }, { symbol: "005930" }] });
    renderWindow();
    fireEvent.click(screen.getByTestId("tape-array-btn"));
    const picker = await screen.findByTestId("tape-array-popover");
    expect(within(picker).getByTestId("tape-array-caption").textContent).toBe("3 × 2 · 6칸");
    expect(within(picker).getByTestId("tape-array-note").textContent).toMatch(/다 들어갑니다|스크롤합니다/);

    fireEvent.pointerEnter(within(picker).getByTestId("tape-array-2x1"));
    expect(within(picker).getByTestId("tape-array-caption").textContent).toBe("2 × 1 · 2칸");
    expect(within(picker).getByTestId("tape-array-note").textContent).toBe("2종목이 가려집니다. 다시 늘리면 돌아옵니다.");
    expect(within(picker).getByTestId("tape-array-2x1").hasAttribute("data-on")).toBe(true);
    expect(within(picker).getByTestId("tape-array-3x1").hasAttribute("data-on")).toBe(false);

    fireEvent.pointerLeave(within(picker).getByRole("group", { name: "열과 행 고르기" }));
    expect(within(picker).getByTestId("tape-array-caption").textContent).toBe("3 × 2 · 6칸");

    const start = within(picker).getByTestId("tape-array-3x2");
    start.focus();
    fireEvent.keyDown(start, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(within(picker).getByTestId("tape-array-2x2"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(within(picker).getByTestId("tape-array-2x1"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(within(picker).getByTestId("tape-array-2x1"));
  });

  it("배열을 줄이면 가려진 종목 수를 알리고 가려진 N종목 단추가 다시 늘리면 돌려준다", async () => {
    const cells = [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }, null, null, { symbol: "005930" }];
    seedWindow({ cols: 3, rows: 2, cells });
    renderWindow();
    expect(screen.queryByTestId("tape-hidden-btn")).toBeNull();
    await gridPick(1, 2);
    expect(allCells()).toHaveLength(2);
    expect(screen.getByTestId("tape-hidden-btn").textContent).toBe("가려진 2종목");
    expect(cellsOf()).toEqual(cells);
    await gridPick(3, 2);
    expect(screen.queryByTestId("tape-hidden-btn")).toBeNull();
    expect(filledCells().map((el) => el.dataset.code)).toEqual(["005930", "000660", "035420", "005930"]);
    await gridPick(1, 1);
    fireEvent.click(screen.getByTestId("tape-hidden-btn"));
    expect(gridOf()).toMatchObject({ cols: 2, rows: 3 });
    expect(allCells()).toHaveLength(6);
    expect(filledCells()).toHaveLength(4);
  });

  it("도구 막대에 맞춤·5단·10단, 관심그룹, + 종목, 카드 편집 단추가 없다", () => {
    seedWindow({ cols: 2, rows: 2, cells: [{ symbol: "005930" }] });
    renderWindow();
    const toolbar = screen.getByTestId("tape-matrix-toolbar");
    for (const name of ["맞춤", "5단", "10단", "관심그룹", "종목", "카드 편집", "그룹"]) {
      expect(within(toolbar).queryAllByRole("button", { name: new RegExp(name) }).filter((b) => !/호가 미니|가려진/.test(b.textContent ?? ""))).toHaveLength(0);
    }
    expect(within(toolbar).queryAllByText(/\+ 종목|카드 편집|관심그룹|맞춤|5단|10단/)).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid="tape-add-btn"], [data-testid="tape-edit-btn"], [data-testid="tape-group-btn"], [data-testid="tape-ghost-card"]')).toHaveLength(0);
    expect(within(toolbar).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual(["tape-array-btn", "tape-clear-all-btn", "tape-settings-btn"]);
  });

  it("표시 설정은 등락률·구분선·잔량 막대·총잔량·VI·빈 호가 건너뛰기와 큰 체결 강조를 담고 단수·열 수·전체 비우기는 없다", async () => {
    seedWindow();
    renderWindow();
    fireEvent.click(screen.getByTestId("tape-settings-btn"));
    const pop = await screen.findByTestId("tape-settings-popover");
    expect(within(pop).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(pop).getAllByRole("switch")).toHaveLength(6);
    expect(within(pop).getByRole("group", { name: "큰 체결 강조" })).toBeTruthy();
    expect(within(pop).getAllByRole("switch").map((toggle) => toggle.getAttribute("aria-label") ?? toggle.textContent)).toEqual([
      "호가별 등락률",
      "구분선",
      "잔량 막대",
      "총잔량",
      "VI·예상체결 표시",
      "빈 호가 건너뛰기",
    ]);
    expect(within(pop).queryByText(/단수|열 수|비우기/)).toBeNull();
    const barsSwitch = within(pop).getByRole("switch", { name: "잔량 막대" });
    expect(barsSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(barsSwitch);
    const win = useLayoutStore.getState().layout.windows.find((w) => w.id === winId);
    expect(win?.kind === "tape_matrix" ? win.show?.bars : undefined).toBe(false);
  });
});

describe("칸", () => {
  it("종목이 든 칸은 호가가 몇 단 오든 매도 10단·매수 10단 20줄을 그린다", () => {
    seedWindow({ cols: 3, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }] }, { rate: true, bars: true, totals: true, vi: true, skip: true, divider: true });
    feeds.set("005930", idleFeed({ book: bookOf(70_000, 10) }));
    feeds.set("000660", idleFeed({ book: bookOf(190_000, 3) }));
    renderWindow();
    expect(rowCount(cellEl(0))).toBe(20);
    expect(rowCount(cellEl(1))).toBe(20);
    expect(cellEl(1).querySelectorAll(".tm-lvl:not([data-empty])")).toHaveLength(6);
    expect(cellEl(2).querySelectorAll(".tm-lvl")).toHaveLength(0);
    expect(cellEl(2).querySelector(".tm-book-empty")?.textContent).toBe("호가 대기 중");
  });

  it("같은 종목을 두 칸 이상에 넣을 수 있고 칸은 번호로 구분한다", () => {
    seedWindow({ cols: 3, rows: 1, cells: [{ symbol: "005930" }, { symbol: "005930", venue: "krx" }, { symbol: "005930" }] });
    renderWindow();
    expect(filledCells().map((el) => el.dataset.testid)).toEqual(["tape-cell-0", "tape-cell-1", "tape-cell-2"]);
    expect(filledCells().map((el) => el.dataset.code)).toEqual(["005930", "005930", "005930"]);
    expect(feedCalls.filter((call) => call.code === "005930").map((call) => call.venue)).toContain("krx");
  });

  it("빈 칸을 누르면 그 칸을 대상으로 종목검색 창이 열린다", () => {
    seedWindow();
    renderWindow();
    fireEvent.click(cellEl(2));
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "tape-cell", target: { windowId: winId, index: 2 } });
  });

  it("채운 칸을 누르면 그 종목을 연동 창에 보내고 단추를 누르면 보내지 않는다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWindow();
    fireEvent.click(cellEl(1));
    expect(sentToLinked).toEqual(["000660"]);
    fireEvent.click(screen.getByTestId("tape-venue-1"));
    expect(sentToLinked).toEqual(["000660"]);
  });

  it("방향키로 칸을 옮기고 Enter로 검색을 열고 Delete로 칸을 비운다", async () => {
    seedWindow({ cols: 2, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] });
    renderWindow();
    cellEl(0).focus();
    fireEvent.keyDown(cellEl(0), { key: "ArrowRight" });
    expect(document.activeElement).toBe(cellEl(1));
    fireEvent.keyDown(cellEl(1), { key: "ArrowDown" });
    expect(document.activeElement).toBe(cellEl(3));
    fireEvent.keyDown(cellEl(3), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(cellEl(2));
    fireEvent.keyDown(cellEl(2), { key: "ArrowUp" });
    expect(document.activeElement).toBe(cellEl(0));
    fireEvent.keyDown(cellEl(0), { key: "ArrowUp" });
    expect(document.activeElement).toBe(cellEl(0));

    fireEvent.keyDown(cellEl(2), { key: "Enter" });
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "tape-cell", target: { windowId: winId, index: 2 } });

    useSelectionStore.setState({ dialog: null });
    cellEl(2).focus();
    fireEvent.keyDown(cellEl(2), { key: "Delete" });
    expect(cellsOf()).toEqual([{ symbol: "005930" }]);
    await waitFor(() => expect(document.activeElement).toBe(cellEl(2)));
    expect(cellEl(2).dataset.state).toBe("empty");
    expect(cellEl(0).dataset.state).toBe("filled");
  });

  it("바꾸기 단추는 그 칸의 검색을 열고 비우기 단추는 그 칸만 비우며 되돌리기로 복구한다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, { symbol: "000660" }] });
    renderWindow();
    fireEvent.click(screen.getByTestId("tape-change-1"));
    expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "tape-cell", target: { windowId: winId, index: 1 } });
    fireEvent.click(screen.getByTestId("tape-clear-0"));
    expect(cellsOf()).toEqual([null, { symbol: "000660" }]);
    expect(cellEl(0).dataset.state).toBe("empty");
    expect(screen.getByText("1번 칸에서 삼성전자를 뺐습니다")).toBeTruthy();
    pressUndo();
    expect(cellsOf()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "000660" }]);
  });

  it("칸 머리의 비우기 단추를 눌러도 초점이 그 칸에 남는다", async () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWindow();
    screen.getByTestId("tape-clear-1").focus();
    fireEvent.click(screen.getByTestId("tape-clear-1"));
    expect(cellEl(1).dataset.state).toBe("empty");
    await waitFor(() => expect(document.activeElement).toBe(cellEl(1)));
  });

  it("Backspace도 Delete처럼 초점이 있는 칸을 비우고 초점을 그 칸에 둔다", async () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWindow();
    cellEl(0).focus();
    fireEvent.keyDown(cellEl(0), { key: "Backspace" });
    expect(cellsOf()).toEqual([null, { symbol: "000660" }]);
    await waitFor(() => expect(document.activeElement).toBe(cellEl(0)));
    expect(cellEl(0).dataset.state).toBe("empty");
  });

  it("모두 비우기는 칸만 비우고 배열 크기를 두며 되돌리기로 복구한다", () => {
    const cells = [{ symbol: "005930", venue: "nxt" as const }, null, { symbol: "000660" }];
    seedWindow({ cols: 3, rows: 2, cells });
    renderWindow();
    fireEvent.click(screen.getByTestId("tape-clear-all-btn"));
    expect(gridOf()).toEqual({ cols: 3, rows: 2, cells: [] });
    expect(allCells()).toHaveLength(6);
    expect(screen.getByText("2종목을 모두 비웠습니다")).toBeTruthy();
    expect((screen.getByTestId("tape-clear-all-btn") as HTMLButtonElement).disabled).toBe(true);
    pressUndo();
    expect(cellsOf()).toEqual(cells);
  });

  it("되돌리기는 그 사이 레이아웃이 바뀌면 쓸 수 없다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWindow();
    fireEvent.click(screen.getByTestId("tape-clear-all-btn"));
    act(() => useLayoutStore.getState().setWindowTapeMatrix(winId, { grid: { cols: 4, rows: 1, cells: [] } }));
    pressUndo();
    expect(cellsOf()).toEqual([]);
  });
});

describe("끌어 놓기", () => {
  it("관심종목 줄을 빈 칸에 놓으면 그 칸에 들어가고 다른 칸은 바뀌지 않는다", () => {
    seedWindow({ cols: 2, rows: 2, cells: [{ symbol: "005930" }] });
    renderWindow();
    startDrag({ code: "000660", name: "SK하이닉스" });
    dropOn(cellEl(3));
    expect(cellsOf()).toEqual([{ symbol: "005930" }, null, null, { symbol: "000660" }]);
    expect(useSymbolDragStore.getState().payload).toBeNull();
    pressUndo();
    expect(cellsOf()).toEqual([{ symbol: "005930" }]);
  });

  it("찬 칸에 놓으면 그 칸만 바뀌고 되돌리기로 복구되며 칸 거래소는 남는다", () => {
    const cells = [{ symbol: "005930", venue: "nxt" as const }, { symbol: "000660" }, { symbol: "035420" }];
    seedWindow({ cols: 3, rows: 1, cells });
    renderWindow();
    startDrag({ code: "012450", name: "한화에어로스페이스" });
    dropOn(cellEl(0));
    expect(cellsOf()).toEqual([{ symbol: "012450", venue: "nxt" }, { symbol: "000660" }, { symbol: "035420" }]);
    expect(screen.getByText("1번 칸: 삼성전자 → 한화에어로스페이스")).toBeTruthy();
    pressUndo();
    expect(cellsOf()).toEqual(cells);
  });

  it("지수를 칸에 놓으면 창 틀·탭에 놓았을 때와 같은 알림이 뜨고 칸은 바뀌지 않는다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, null] });
    renderWindow();
    startDrag({ code: "IDX:001", name: "코스피" });
    dropOn(cellEl(1));
    expect(cellsOf()).toEqual([{ symbol: "005930" }, null]);
    expect(screen.getByText("지수는 호가 미니 그리드에 넣을 수 없습니다")).toBeTruthy();
  });

  it("같은 종목을 이미 있는 칸 옆 칸에 또 놓을 수 있다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }] });
    renderWindow();
    startDrag({ code: "005930", name: "삼성전자" });
    dropOn(cellEl(1));
    expect(cellsOf()).toEqual([{ symbol: "005930" }, { symbol: "005930" }]);
  });

  it("찬 칸을 다른 칸에 끌어 놓으면 원래 칸은 그대로인 채 종목과 거래소가 복사된다", () => {
    seedWindow({ cols: 3, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, null, { symbol: "000660", venue: "nxt" }] });
    renderWindow();
    fireEvent.dragStart(cellEl(0));
    expect(useSymbolDragStore.getState().payload).toMatchObject({ code: "005930", sourceWindow: winId, cell: { index: 0, venue: "krx" } });
    dropOn(cellEl(1));
    expect(cellsOf()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }, { symbol: "000660", venue: "nxt" }]);
    fireEvent.dragEnd(cellEl(0));
    fireEvent.dragStart(cellEl(0));
    dropOn(cellEl(2));
    expect(cellsOf()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }]);
    pressUndo();
    expect(cellsOf()[2]).toEqual({ symbol: "000660", venue: "nxt" });
  });

  it("같은 종목에 다른 거래소의 칸을 끌어 놓으면 바뀐 거래소를 알리고 되돌리기로 복구한다", () => {
    const cells = [{ symbol: "005930", venue: "krx" as const }, { symbol: "005930" }];
    seedWindow({ cols: 2, rows: 1, cells });
    renderWindow();
    fireEvent.dragStart(cellEl(0));
    dropOn(cellEl(1));
    expect(cellsOf()).toEqual([{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "krx" }]);
    expect(screen.getByText("2번 칸: 삼성전자 거래소 앱 전체 따름 → KRX")).toBeTruthy();
    expect(screen.queryByText(/삼성전자 → 삼성전자/)).toBeNull();
    pressUndo();
    expect(cellsOf()).toEqual(cells);
  });

  it("앱 전체를 따르는 칸을 끌어 놓으면 받는 칸의 거래소도 앱 전체 따름이 된다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660", venue: "krx" }] });
    renderWindow();
    fireEvent.dragStart(cellEl(0));
    dropOn(cellEl(1));
    expect(cellsOf()).toEqual([{ symbol: "005930" }, { symbol: "005930" }]);
  });

  it("관심종목 줄은 받는 칸의 거래소를 바꾸지 않는다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "krx" }] });
    renderWindow();
    startDrag({ code: "000660", name: "SK하이닉스" });
    dropOn(cellEl(0));
    expect(cellsOf()).toEqual([{ symbol: "000660", venue: "krx" }]);
  });

  it("칸이 드롭을 직접 받아 창 틀로 번지지 않게 하고 자기 자신 위에는 놓을 수 없다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, null] });
    const reachedFrame = vi.fn();
    const view = renderWindow();
    view.container.addEventListener("dragover", reachedFrame);
    view.container.addEventListener("drop", reachedFrame);
    startDrag({ code: "000660", name: "SK하이닉스" });
    dropOn(cellEl(1));
    expect(reachedFrame).not.toHaveBeenCalled();
    expect(cellsOf()[1]).toEqual({ symbol: "000660" });

    fireEvent.dragStart(cellEl(0));
    const over = new Event("dragover", { bubbles: true, cancelable: true });
    cellEl(0).dispatchEvent(over);
    expect(over.defaultPrevented).toBe(false);
  });

  it("칸은 dragover를 기다리지 않고 dragenter에서 바로 드롭을 받는다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, null] });
    renderWindow();
    startDrag({ code: "000660", name: "SK하이닉스" });
    const entered = new Event("dragenter", { bubbles: true, cancelable: true });
    act(() => { cellEl(1).dispatchEvent(entered); });
    expect(entered.defaultPrevented).toBe(true);
  });

  it("끌고 지나가는 칸에는 바꿀지 넣을지를 알리는 문구가 뜬다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, null] });
    renderWindow();
    startDrag({ code: "000660", name: "SK하이닉스" });
    fireEvent.dragOver(cellEl(0));
    expect(within(cellEl(0)).getByTestId("tape-drop-label").textContent).toBe("삼성전자 대신 SK하이닉스");
    fireEvent.dragOver(cellEl(1));
    expect(within(cellEl(1)).getByTestId("tape-drop-label").textContent).toBe("SK하이닉스 넣기");
    act(() => useSymbolDragStore.getState().end());
    expect(screen.queryAllByTestId("tape-drop-label")).toHaveLength(0);
  });
});

const VI_STATES: Record<ViMarket, ViState> = {
  krx: { symbol: "005930", market: "krx", active: true, direction: null, triggerPrice: null, base: null, triggeredAt: 1_794_186_000, releasedAt: null },
  nxt: { symbol: "005930", market: "nxt", active: true, direction: null, triggerPrice: null, base: null, triggeredAt: 1_794_186_000, releasedAt: null },
};

function quoteOf(code: string, price: number, change: number, changeRate: number, venue: Venue): Quote {
  return { symbol: code, price, change, changeRate, volume: 1000, t: 1_794_186_000, source: "realtime", venue };
}

function seedVenueQuotes() {
  const set = (code: string, venue: Venue, quote: Quote) => watchQuotes.set(`${code}:${venue}`, { quote, limited: false, stale: false });
  set("005930", "combined", quoteOf("005930", 70_000, 1000, 1.45, "combined"));
  set("005930", "krx", quoteOf("005930", 70_100, 1100, 1.59, "krx"));
  set("005930", "nxt", quoteOf("005930", 69_900, 900, 1.3, "nxt"));
  feeds.set("005930:combined", idleFeed({ book: bookOf(70_000, 10, 100), lastPrice: 70_000, previousClose: 69_000 }));
  feeds.set("005930:krx", idleFeed({ book: bookOf(70_100, 10, 300), lastPrice: 70_100, previousClose: 69_000 }));
  feeds.set("005930:nxt", idleFeed({ book: bookOf(69_900, 10, 500), lastPrice: 69_900, previousClose: 69_000 }));
  feeds.set("035420:combined", idleFeed({ book: bookOf(200_000, 10, 70), lastPrice: 200_000, previousClose: 198_000 }));
}

const nearestAskQuantity = (el: HTMLElement) => el.querySelectorAll(".tm-lvl")[9]?.querySelector(".tm-qty")?.textContent;
const nearestBidQuantity = (el: HTMLElement) => el.querySelectorAll(".tm-lvl")[10]?.querySelector(".tm-qty")?.textContent;
const headOf = (index: number) => ({
  venue: within(cellEl(index)).getByTestId(`tape-venue-${index}`).textContent,
  price: within(cellEl(index)).queryByTestId(`tape-price-${index}`)?.textContent,
  rate: within(cellEl(index)).queryByTestId(`tape-rate-${index}`)?.textContent ?? null,
});

describe("칸별 거래소", () => {
  const cells = [
    { symbol: "005930" },
    { symbol: "005930", venue: "krx" as const },
    { symbol: "005930", venue: "nxt" as const },
    { symbol: "005930", venue: "combined" as const },
    { symbol: "035420", venue: "nxt" as const },
    { symbol: "000660" },
  ];

  beforeEach(() => {
    seedVenueQuotes();
    feeds.set("000660:combined", idleFeed({ book: bookOf(190_000, 10, 40), lastPrice: 190_000, previousClose: 189_000 }));
    feeds.set("000660:krx", idleFeed({ book: bookOf(190_500, 10, 40), lastPrice: 190_500, previousClose: 189_000 }));
    watchQuotes.set("000660:combined", { quote: quoteOf("000660", 190_000, 1000, 0.53, "combined"), limited: false, stale: false });
    watchQuotes.set("000660:krx", { quote: quoteOf("000660", 190_500, 1500, 0.79, "krx"), limited: false, stale: false });
    seedWindow({ cols: 3, rows: 2, cells });
  });

  it("같은 종목이어도 칸 거래소마다 호가·잔량·현재가·등락률이 그 거래소의 합성 시세다", () => {
    renderWindow();
    expect(headOf(0)).toEqual({ venue: "통합", price: "70,000", rate: "+1.45%" });
    expect(headOf(1)).toEqual({ venue: "KRX", price: "70,100", rate: "+1.59%" });
    expect(headOf(2)).toEqual({ venue: "NXT", price: "69,900", rate: "+1.30%" });
    expect(headOf(3)).toEqual({ venue: "통합", price: "70,000", rate: "+1.45%" });
    expect([0, 1, 2].map((index) => [nearestAskQuantity(cellEl(index)), nearestBidQuantity(cellEl(index))])).toEqual([
      ["100", "200"],
      ["300", "600"],
      ["500", "1,000"],
    ]);
    const asked = new Map(feedCalls.map((call) => [`${call.code}:${call.venue}`, call]));
    expect([...asked.keys()].filter((key) => key.startsWith("005930")).sort()).toEqual(["005930:combined", "005930:krx", "005930:nxt"]);
  });

  it("호가 구독은 칸이 보이는 거래소로 열고 앱 거래소를 따르는 칸만 앱 시세를 구독한다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "000660", venue: "krx" }, { symbol: "005930" }] });
    renderWindow();
    const callsOf = (code: string) => feedCalls.filter((call) => call.code === code);
    expect(new Set(callsOf("000660").map((call) => call.venue))).toEqual(new Set(["krx"]));
    expect(callsOf("000660").every((call) => call.summary === true)).toBe(true);
    expect(new Set(callsOf("005930").map((call) => call.venue))).toEqual(new Set(["combined"]));
    expect(callsOf("005930").every((call) => call.summary === false)).toBe(true);
    const leased = vi.mocked(quoteBook.lease).mock.calls.flatMap(([codes]) => [...codes]);
    expect(leased).toContain("005930");
    expect(leased).not.toContain("000660");
  });

  describe("VI는 칸이 보이는 거래소의 상태를 쓴다", () => {
    const viOf = (active: ViMarket[]) =>
      vi.spyOn(viBook, "get").mockImplementation((code, market) => (code === "005930" && active.includes(market) ? VI_STATES[market] : null));
    const hasVi = (index: number) => screen.queryByTestId(`tape-badge-${index}`)?.textContent === "VI" && screen.queryByTestId(`tape-expected-${index}`)?.textContent === "VI 발동";

    it("KRX만 VI이면 KRX 칸과 앱 전체 따름 칸에 보이고 NXT 칸에는 보이지 않는다", () => {
      viOf(["krx"]);
      renderWindow();
      expect([0, 1, 2, 3].map(hasVi)).toEqual([true, true, false, true]);
    });

    it("NXT만 VI이면 NXT 칸에만 보이고 KRX 칸에는 보이지 않는다", () => {
      viOf(["nxt"]);
      renderWindow();
      expect([1, 2].map(hasVi)).toEqual([false, true]);
    });

    const kst = (clock: string) => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);

    const recordKrxCloseFill = (fillClock: string, asOfClock: string) => {
      const fillAt = kst(fillClock);
      expectedHistoryStore.applyDay({
        symbol: "005930",
        day: "2026-11-09",
        asOf: kst(asOfClock),
        sessions: [
          {
            id: "005930:krx:2026-11-09:closing",
            symbol: "005930",
            market: "krx",
            kind: "closing",
            vi: null,
            startedAt: kst("15:20:00"),
            endedAt: fillAt,
            outcome: { t: fillAt, price: 70_000, qty: 500 },
            points: [],
          },
        ],
      });
    };

    const mockNxtViAt = (triggeredClock: string) => {
      const state: ViState = { ...VI_STATES.nxt, triggeredAt: kst(triggeredClock), releasedAt: null };
      return vi.spyOn(viBook, "get").mockImplementation((code, market) => (code === "005930" && market === "nxt" ? state : null));
    };

    it("통합 칸은 KRX 종가 체결 전에는 NXT VI를 숨기고 체결 후 프레임이면 VI를 보인다", () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(Date.parse("2026-11-09T15:30:20+09:00"));
      feeds.set("005930:combined", idleFeed({ book: bookOf(70_000, 10, 100, kst("15:30:20")), lastPrice: 70_000, previousClose: 69_000 }));
      mockNxtViAt("15:29:30");

      renderWindow();
      expect(screen.queryByTestId("tape-badge-0")).toBeNull();

      act(() => recordKrxCloseFill("15:30:10", "15:30:20"));
      expect(screen.getByTestId("tape-badge-0").textContent).toBe("VI");
      expect(screen.getByTestId("tape-expected-0").textContent).toContain("VI 발동");
    });

    it("통합 칸은 KRX 종가 체결이 기록되어도 체결 전 시각의 오래된 프레임이면 NXT VI를 숨긴다", () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(Date.parse("2026-11-09T15:30:20+09:00"));
      feeds.set("005930:combined", idleFeed({ book: bookOf(70_000, 10, 100, kst("15:30:05")), lastPrice: 70_000, previousClose: 69_000 }));
      mockNxtViAt("15:29:30");
      recordKrxCloseFill("15:30:10", "15:30:20");

      renderWindow();
      expect(screen.queryByTestId("tape-badge-0")).toBeNull();
    });
  });

  it("앱 거래소를 바꾸면 앱 전체 따름 칸만 바뀐다", () => {
    renderWindow();
    const before = [1, 2, 3, 4].map((index) => cellEl(index).textContent);
    expect(headOf(0).venue).toBe("통합");
    expect(headOf(5)).toEqual({ venue: "통합", price: "190,000", rate: "+0.53%" });
    act(() => useUiStore.getState().setVenue("krx"));
    expect(headOf(0)).toEqual({ venue: "KRX", price: "70,100", rate: "+1.59%" });
    expect(nearestAskQuantity(cellEl(0))).toBe("300");
    expect(headOf(5)).toEqual({ venue: "KRX", price: "190,500", rate: "+0.79%" });
    expect([1, 2, 3, 4].map((index) => cellEl(index).textContent)).toEqual(before);
    expect(cellEl(0).dataset.venue).toBe("krx");
    expect(cellEl(1).dataset.venue).toBe("krx");
    expect(cellEl(3).dataset.venue).toBe("combined");
  });

  it("NXT에서 거래되지 않는 종목을 NXT로 정한 칸은 통합 시세와 통합 표시를 보인다", () => {
    renderWindow();
    expect(cellEl(4).dataset.venueChosen).toBe("nxt");
    expect(cellEl(4).dataset.venue).toBe("combined");
    expect(headOf(4)).toEqual({ venue: "통합", price: "200,000", rate: "+1.01%" });
    expect(screen.getByTestId("tape-venue-4").title).toBe("이 칸의 거래소: NXT 고정 (NXT 거래 없음, 통합으로 표시)");
    expect(nearestAskQuantity(cellEl(4))).toBe("70");
    expect(feedCalls.filter((call) => call.code === "035420").every((call) => call.venue === "combined")).toBe(true);
  });

  it("칸 메뉴는 앱 전체 따름·통합·KRX·NXT를 고르게 하고 NXT 거래가 없는 종목은 NXT를 고를 수 없다", async () => {
    renderWindow();
    fireEvent.click(screen.getByTestId("tape-venue-1"));
    const menu = await screen.findByRole("menu", { name: "이 칸의 거래소" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["앱 전체 따름지금 통합", "통합KRX+NXT", "KRX", "NXT"]);
    expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false"]);
    expect((items[3] as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(items[3]!);
    expect(cellsOf()[1]).toEqual({ symbol: "005930", venue: "nxt" });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByTestId("tape-venue-4"));
    const naverMenu = await screen.findByRole("menu", { name: "이 칸의 거래소" });
    const naver = within(naverMenu).getAllByRole("menuitemradio");
    expect((naver[3] as HTMLButtonElement).disabled).toBe(true);
    expect(naver[3]!.textContent).toContain("NXT에서 거래되지 않는 종목");
    fireEvent.click(naver[3]!);
    expect(cellsOf()[4]).toEqual({ symbol: "035420", venue: "nxt" });
    fireEvent.click(naver[0]!);
    expect(cellsOf()[4]).toEqual({ symbol: "035420" });
  });

  it("칸 거래소를 바꿔도 이전 거래소의 현재가와 등락률이 머리에 남지 않는다", async () => {
    renderWindow();
    expect(headOf(1)).toEqual({ venue: "KRX", price: "70,100", rate: "+1.59%" });
    feeds.set("005930:nxt", idleFeed());
    fireEvent.click(screen.getByTestId("tape-venue-1"));
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: /^NXT/ }));
    expect(headOf(1)).toEqual({ venue: "NXT", price: "—", rate: null });
    fireEvent.click(screen.getByTestId("tape-venue-1"));
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: /^앱 전체 따름/ }));
    expect(headOf(1)).toEqual({ venue: "통합", price: "70,000", rate: "+1.45%" });
  });

  it("다른 거래소가 만든 앱 시세는 따르는 칸의 머리에 쓰이지 않고 그 칸의 호가 피드 값이 쓰인다", () => {
    watchQuotes.set("005930:combined", { quote: quoteOf("005930", 99_999, 5000, 5.5, "krx"), limited: false, stale: false });
    renderWindow();
    expect(headOf(0)).toEqual({ venue: "통합", price: "70,000", rate: "+1.45%" });
  });

  it("칸 거래소가 앱 거래소와 다르면 앱 시세 대신 그 거래소의 요약과 체결을 쓴다", () => {
    watchQuotes.set("005930:combined", { quote: quoteOf("005930", 99_999, 5000, 5.5, "combined"), limited: false, stale: false });
    renderWindow();
    expect(headOf(0)).toEqual({ venue: "통합", price: "99,999", rate: "+5.50%" });
    expect(headOf(1)).toEqual({ venue: "KRX", price: "70,100", rate: "+1.59%" });
    const krxCall = feedCalls.findLast((call) => call.code === "005930" && call.venue === "krx");
    expect(krxCall).toMatchObject({ summary: true, enabled: true });
    const followCall = feedCalls.findLast((call) => call.code === "005930" && call.venue === "combined");
    expect(followCall).toMatchObject({ summary: false, lastTrade: null });
  });
});

describe("칸 상태 표시", () => {
  it("스냅숏 실패·구독 거절·대기 상태를 구분해 표시하고 끊김은 표시하지 않는다", () => {
    const retry = vi.fn();
    const base = idleFeed({ retry });
    feeds.set("005930", { ...base, snapshotFailed: true });
    feeds.set("000660", { ...base, connected: false });
    feeds.set("035420", { ...base, rejected: "unknown_symbol" });
    seedWindow({ cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }, { symbol: "012450" }] });
    renderWindow();
    expect(cellEl(0).textContent).toContain("받지 못했습니다");
    fireEvent.click(cellEl(0).querySelector("button.btn")!);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(cellEl(1).textContent).not.toContain("끊김");
    expect(cellEl(2).textContent).toContain("조회할 수 없는 종목입니다");
    expect(cellEl(3).textContent).toContain("호가 대기 중");
  });

  it("끊겨도 받은 호가를 흐리거나 다른 문구로 바꾸지 않는다", () => {
    feeds.set("005930", idleFeed({ book: bookOf(70_000), connected: false }));
    seedWindow({ cols: 1, rows: 1, cells: [{ symbol: "005930" }] });
    renderWindow();
    expect(cellEl(0).hasAttribute("data-stale")).toBe(false);
    expect(cellEl(0).textContent).not.toContain("끊김");
    expect(screen.getByTestId("tape-totals-0")).toBeTruthy();
  });

  it("실시간 자리를 못 받은 칸에만 한도 초과를 표시한다", () => {
    feeds.set("000660", idleFeed({ rejected: "realtime_limit" }));
    seedWindow({ cols: 3, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }] });
    renderWindow();
    expect(screen.getAllByTestId(/^tape-limit-/).map((el) => el.dataset.testid)).toEqual(["tape-limit-1"]);
    expect(screen.getByTestId("tape-limit-1").textContent).toBe("실시간 슬롯 한도 초과로 갱신이 제한됩니다");
  });

  it("VI 발동과 예상체결은 표시 설정이 켜진 칸에만 띠로 보이고, 동시호가가 끝나면 지난 예상체결을 지운다", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.parse("2026-11-09T08:59:50+09:00"));
    const live = bookOf(70_000, 10, 100, Date.parse("2026-11-09T08:59:49+09:00") / 1000);
    if (live.phase !== "live") throw new Error("seed book is not live");
    const withExpected = idleFeed({ book: { phase: "live", view: { ...live.view, expected: { price: 70_300, qty: 1200 } } }, previousClose: 69_000 });
    feeds.set("005930", withExpected);
    seedWindow({ cols: 1, rows: 1, cells: [{ symbol: "005930" }] });
    renderWindow();
    expect(screen.getByTestId("tape-expected-0").textContent).toContain("예상체결 70,300");
    expect(screen.getByTestId("tape-badge-0").textContent).toBe("예상");
    const showVi = (shown: boolean) => act(() => useLayoutStore.getState().setWindowTapeMatrix(winId, { show: { rate: true, bars: true, totals: true, vi: shown, skip: false, divider: true } }));
    showVi(false);
    expect(screen.queryByTestId("tape-expected-0")).toBeNull();
    showVi(true);
    expect(screen.getByTestId("tape-expected-0")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(screen.queryByTestId("tape-expected-0")).toBeNull();
  });

  it("종목이 든 칸이 연동 그룹의 현재 종목이면 선택 표시가 붙는다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] }, undefined, "a");
    renderWindow();
    act(() => useLayoutStore.setState({ groupSymbols: { a: "000660" } }));
    expect(cellEl(1).hasAttribute("data-selected")).toBe(true);
    expect(cellEl(0).hasAttribute("data-selected")).toBe(false);
  });
});

describe("화면 밖 칸 구독", () => {
  const fiftyCodes = Array.from({ length: 50 }, (_, i) => String(100_000 + i * 10).padStart(6, "0"));
  const codeOfElement = (element: Element) => (element as HTMLElement).dataset.code ?? "";

  function watchedTrades() {
    return vi.mocked(marketSocket.subscribeFeed).mock.calls.map(([sub]) => `${sub.symbol}:${sub.kind}:${sub.venue ?? ""}`);
  }

  const leasedCodes = () => new Set(vi.mocked(quoteBook.lease).mock.calls.flatMap(([codes]) => [...codes]));
  const lastEnabled = (code: string) => feedCalls.findLast((call) => call.code === code)?.enabled;

  beforeEach(() => {
    vi.spyOn(marketSocket, "subscribeFeed").mockImplementation(() => () => {});
    seedWindow({ cols: 10, rows: 5, cells: fiftyCodes.map((symbol) => ({ symbol })) });
  });

  it("처음 붙는 순간에는 관찰 결과가 오기 전까지 어떤 칸도 구독하지 않는다", () => {
    intersection = { visible: () => true, deliver: "manual" };
    renderWindow();
    expect(allCells()).toHaveLength(50);
    expect(feedCalls.length).toBeGreaterThan(0);
    expect(feedCalls.every((call) => call.enabled === false)).toBe(true);
    expect(leasedCodes().size).toBe(0);
    deliverIntersections();
    expect(fiftyCodes.every((code) => lastEnabled(code) === true)).toBe(true);
    expect(leasedCodes().size).toBe(50);
  });

  it("서로 다른 50종목 10×5에서 화면에 보이는 칸만 구독하고 가려진 칸은 구독 목록에 없다", () => {
    const visibleCodes = new Set(fiftyCodes.slice(0, 12));
    intersection = { visible: (element) => visibleCodes.has(codeOfElement(element)), deliver: "now" };
    renderWindow();
    expect(new Set(fiftyCodes.filter((code) => lastEnabled(code) === true))).toEqual(visibleCodes);
    expect(leasedCodes()).toEqual(visibleCodes);
    expect(fiftyCodes.filter((code) => lastEnabled(code) === false)).toHaveLength(38);
    expect(watchedTrades()).toEqual([]);
  });

  it("스크롤로 화면에 들어온 칸은 구독하고 벗어난 칸은 구독을 거둔다", () => {
    const visibleCodes = new Set(fiftyCodes.slice(0, 10));
    intersection = { visible: (element) => visibleCodes.has(codeOfElement(element)), deliver: "manual" };
    renderWindow();
    deliverIntersections();
    expect(leasedCodes()).toEqual(visibleCodes);
    visibleCodes.clear();
    for (const code of fiftyCodes.slice(40)) visibleCodes.add(code);
    deliverIntersections();
    expect(fiftyCodes.filter((code) => lastEnabled(code) === true).sort()).toEqual(fiftyCodes.slice(40));
  });

  it("실시간 자리를 못 받은 칸에만 한도 초과 표시가 붙고 받은 칸에는 붙지 않는다", () => {
    const refused = new Set(fiftyCodes.slice(44));
    for (const code of fiftyCodes) feeds.set(code, idleFeed(refused.has(code) ? { rejected: "realtime_limit" } : { book: bookOf(70_000) }));
    renderWindow();
    const marked = screen.getAllByTestId(/^tape-limit-/).map((el) => Number(el.dataset.testid?.replace("tape-limit-", "")));
    expect(marked).toEqual([44, 45, 46, 47, 48, 49]);
    expect(filledCells().filter((el) => !el.querySelector('[data-testid^="tape-limit-"]'))).toHaveLength(44);
  });

  it("거래소를 따로 정한 칸의 체결 구독은 보이는 칸만 열고 앱 거래소를 따르는 칸은 열지 않는다", () => {
    const visibleCodes = new Set(fiftyCodes.slice(0, 5));
    useLayoutStore.getState().setWindowTapeMatrix(winId, { grid: { cols: 10, rows: 5, cells: fiftyCodes.map((symbol, i) => (i < 2 ? { symbol, venue: "krx" as const } : { symbol })) } });
    intersection = { visible: (element) => visibleCodes.has(codeOfElement(element)), deliver: "now" };
    renderWindow();
    expect(watchedTrades().sort()).toEqual([`${fiftyCodes[0]}:trades:krx`, `${fiftyCodes[1]}:trades:krx`]);
  });
});

describe("동시호가의 예상체결가", () => {
  const AT = Date.parse("2026-11-27T08:55:00+09:00");
  const TRADED_AT = Date.parse("2026-11-27T08:49:59+09:00") / 1000;
  const lastTradeOf = (venue: Venue): Quote => ({ ...quoteOf("005930", 70_000, 1000, 1.45, venue), t: TRADED_AT });
  const open = new Map<(event: HubEvent) => void, StreamRef>();
  const send = (channel: "quote" | "expected", data: unknown, venue?: Venue) => act(() => {
    for (const [handler, stream] of [...open]) {
      if (stream.channel === channel && (venue === undefined || stream.venue === venue)) handler({ type: "frame", stream, frame: { kind: "delta", venue: stream.venue, symbol: 0, sequence: 1, body: { channel, data } } } as HubEvent);
    }
  });
  const currentRow = (index: number) => cellEl(index).querySelector(".tm-lvl[data-current] .tm-px-val")?.textContent;

  beforeEach(() => {
    vi.useFakeTimers({ now: AT, toFake: ["Date"] });
    open.clear();
    liveExpected.route({
      subscribe: (ref, handler) => {
        open.set(handler, ref);
        return () => void open.delete(handler);
      },
    });
    seedVenueQuotes();
  });

  afterEach(() => liveExpected.route(null));

  it("앱 거래소를 따르는 칸은 머리만 예상체결가와 *로 바꾸고 현재가 줄은 마지막 체결가를 가리킨다", () => {
    const traded = lastTradeOf("combined");
    watchQuotes.set("005930:combined", { quote: { ...traded, price: 70_200, change: 1200, changeRate: 1.74, source: "expected" }, lastTrade: traded, limited: false, stale: false } as never);
    seedWindow({ cols: 1, rows: 1, cells: [{ symbol: "005930" }] });
    renderWindow();
    expect(headOf(0)).toEqual({ venue: "통합", price: "70,200*", rate: "+1.74%" });
    expect(within(cellEl(0)).getByTitle("예상체결가").getAttribute("aria-hidden")).toBe("true");
    expect(within(cellEl(0)).getByText("예상체결")).toBeTruthy();
    expect(currentRow(0)).toBe("70,000");
  });

  it("거래소를 정한 KRX 칸은 따로 구독한 예상체결가를 보이고 첫 체결에 체결가로 돌아가며, NXT 칸은 시세만 구독한다", async () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "nxt" }] });
    renderWindow();
    expect([...open.values()].map((ref) => `${ref.channel}:${ref.venue}`).sort()).toEqual(["expected:combined", "quote:krx", "quote:nxt"]);
    send("quote", { atMs: TRADED_AT * 1000, price: 70_100, previousClose: 69_000, open: 0, high: 0, low: 0, volume: 1000, tradedWon: 0 }, "krx");
    send("expected", { atMs: AT + 1_000, price: 70_300, previousClose: 0 });
    expect(headOf(0)).toEqual({ venue: "KRX", price: "70,300*", rate: "+0.29%" });
    expect(headOf(1)).toEqual({ venue: "NXT", price: "69,900", rate: "+1.30%" });
    expect(currentRow(0)).toBe("70,100");
    vi.setSystemTime(Date.parse("2026-11-27T09:00:20+09:00"));
    send("quote", { atMs: Date.now(), price: 70_200, previousClose: 69_000, open: 0, high: 0, low: 0, volume: 1001, tradedWon: 0 }, "krx");
    expect(headOf(0)).toEqual({ venue: "KRX", price: "70,200", rate: "+1.74%" });
    expect(currentRow(0)).toBe("70,200");
    expect(headOf(1)).toEqual({ venue: "NXT", price: "69,900", rate: "+1.30%" });
  });

  const expectedBook = (price: number) => {
    const live = bookOf(70_000, 10, 100, AT / 1000);
    if (live.phase !== "live") throw new Error("seed book is not live");
    return idleFeed({ book: { phase: "live", view: { ...live.view, expected: { price, qty: 1200 } } }, previousClose: 69_000 });
  };
  const strip = (index: number) => screen.getByTestId(`tape-expected-${index}`).textContent;

  it("앱 거래소를 따르는 칸의 예상체결 띠는 머리와 같은 전일 종가 기준 등락률을 보인다", () => {
    const traded = lastTradeOf("combined");
    watchQuotes.set("005930:combined", { quote: { ...traded, price: 70_200, change: 700, changeRate: (700 / 69_500) * 100, source: "expected" }, lastTrade: traded, limited: false, stale: false } as never);
    feeds.set("005930:combined", expectedBook(70_200));
    seedWindow({ cols: 1, rows: 1, cells: [{ symbol: "005930" }] });
    renderWindow();
    expect(headOf(0).rate).toBe("+1.01%");
    expect(strip(0)).toContain("예상체결 70,200 +1.01%");
  });

  it("거래소를 정한 칸의 예상체결 띠도 머리와 같은 전일 종가 기준 등락률을 보인다", () => {
    feeds.set("000660:krx", expectedBook(70_300));
    seedWindow({ cols: 1, rows: 1, cells: [{ symbol: "000660", venue: "krx" }] });
    renderWindow();
    send("quote", { atMs: TRADED_AT * 1000, price: 70_100, previousClose: 69_000, open: 0, high: 0, low: 0, volume: 1000, tradedWon: 0 }, "krx");
    send("expected", { atMs: AT + 1_000, price: 70_300, previousClose: 69_500 });
    expect(headOf(0).rate).toBe("+1.15%");
    expect(strip(0)).toContain("예상체결 70,300 +1.15%");
  });

  it("거래소를 정한 칸은 그 거래소의 직결 체결로 머리 가격과 그 시세의 전일 종가 기준 등락률을 바꾼다", () => {
    seedWindow({ cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, { symbol: "005930", venue: "nxt" }] });
    renderWindow();
    const krxBefore = headOf(0);
    send("quote", { atMs: AT, price: 70_200, previousClose: 68_000, open: 0, high: 0, low: 0, volume: 0, tradedWon: 0 }, "nxt");
    expect(headOf(1)).toEqual({ venue: "NXT", price: "70,200", rate: "+3.24%" });
    expect(headOf(0)).toEqual(krxBefore);
  });
});
