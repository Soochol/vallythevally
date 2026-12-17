// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import type { TapeGrid } from "../../layout/windows/tapeMatrixConfig";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { EMPTY_BOOK } from "../book/bookModel";
import { SearchDialog } from "../search/SearchDialog";
import { useHotkeys } from "../useHotkeys";
import { TapeMatrixWindow } from "./TapeMatrixWindow";

vi.mock("../book/useBookFeed", () => ({
  useBookFeed: () => ({
    book: EMPTY_BOOK,
    closingDepth: null,
    afterHours: null,
    lastPrice: null,
    lastPriceAt: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: true,
    downReason: null,
    rejected: null,
    snapshotFailed: false,
    retry: () => {},
  }),
}));

const winId = windowId("tm-search");
const otherId = windowId("tm-other");
const SAMSUNG: SymbolInfo = { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true };
const HYNIX: SymbolInfo = { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true };
const NAVER: SymbolInfo = { code: "035420", name: "NAVER", market: "kospi", kind: "common", nxtEnabled: false };
const KOSPI: SymbolInfo = { code: "IDX:001", name: "코스피", market: "index", kind: "index", nxtEnabled: false } as unknown as SymbolInfo;
const CATALOG: readonly SymbolInfo[] = [SAMSUNG, HYNIX, NAVER, KOSPI];

const CONNECTED_LINK: KiwoomLinkStatus = {
  environment: "mock",
  keySource: "file",
  appKeyTail: null,
  credentialId: null,
  state: "connected",
  problem: null,
  message: "",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: null,
  symbolCount: null,
  registeredIp: null,
  atStart: null,
};

function Harness() {
  useHotkeys(true);
  return (
    <>
      <TapeMatrixWindow id={winId} />
      <SearchDialog />
    </>
  );
}

function seed(grid?: TapeGrid) {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: winId, link: null, kind: "tape_matrix", ...(grid ? { grid } : {}) },
      { id: otherId, link: null, kind: "tape_matrix" },
    ],
  });
}

const cellsOf = () => {
  const win = useLayoutStore.getState().layout.windows.find((w) => w.id === winId);
  return win?.kind === "tape_matrix" ? (win.grid?.cells ?? []) : [];
};

const dialog = () => useSelectionStore.getState().dialog;
const tapeTarget = () => {
  const open = dialog();
  return open !== null && open.kind === "search" && open.purpose === "tape-cell" ? open.target : null;
};

const searchFor = async (query: string) => {
  const input = await screen.findByRole("combobox", { name: "종목 검색" });
  fireEvent.change(input, { target: { value: query } });
  return input;
};

const chooseResult = async (code: string) => {
  const option = await screen.findByRole("option", { name: new RegExp(code) });
  await waitFor(() => expect(option.getAttribute("aria-disabled")).toBe("false"));
  fireEvent.click(option);
};

const pressSlash = () => fireEvent.keyDown(window, { key: "/", code: "Slash" });

beforeEach(() => {
  installDomShims();
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/symbols") {
      const q = (url.searchParams.get("q") ?? "").toUpperCase();
      return { body: CATALOG.filter((info) => info.code.toUpperCase().includes(q) || info.name.toUpperCase().includes(q)) };
    }
    const single = /^\/api\/symbols\/([^/]+)$/.exec(pathname);
    const info = single ? CATALOG.find((item) => item.code === single[1]) : undefined;
    if (info) return { body: info };
    return { body: [] };
  });
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  useSelectionStore.setState({ activeCell: windowId("cell-0"), dialog: null, toast: null });
  resetActiveWindow();
});

afterEach(() => vi.unstubAllGlobals());

resetDomAfterEach();

describe("칸 종목검색", () => {
  it("빈 칸을 눌러 열면 그 칸에 종목을 넣고 다음 빈 칸으로 대상을 옮기며 창을 열어 둔다", async () => {
    seed();
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-1"));
    expect(tapeTarget()).toEqual({ windowId: winId, index: 1 });
    expect(screen.getByTestId("tape-search-target").textContent).toBe("넣을 칸 2번");

    await searchFor("005930");
    await chooseResult("005930");
    expect(cellsOf()).toEqual([null, { symbol: "005930" }]);
    expect(tapeTarget()).toEqual({ windowId: winId, index: 2 });
    expect(screen.getByTestId("tape-search-target").textContent).toBe("넣을 칸 3번");
    expect(screen.getByRole("combobox", { name: "종목 검색" })).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "종목 검색" }) as HTMLInputElement).value).toBe("");
  });

  it("남은 빈 칸이 없어지면 마지막 종목을 넣고 닫는다", async () => {
    seed({ cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-3"));
    await searchFor("000660");
    await chooseResult("000660");
    expect(cellsOf()).toEqual([{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }, { symbol: "000660" }]);
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it("비어 있는 칸 사이를 건너뛰어 다음 빈 칸으로 가고 끝에서는 앞쪽 빈 칸으로 돌아온다", async () => {
    seed({ cols: 3, rows: 1, cells: [null, { symbol: "000660" }, null] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-2"));
    await searchFor("005930");
    await chooseResult("005930");
    expect(tapeTarget()).toEqual({ windowId: winId, index: 0 });
  });

  it("찬 칸을 바꾸기로 열면 그 칸만 바꾸고 바로 닫는다", async () => {
    seed({ cols: 2, rows: 1, cells: [{ symbol: "005930", venue: "krx" }, { symbol: "000660" }] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-change-0"));
    await waitFor(() => expect(screen.getByTestId("tape-search-target").textContent).toBe("넣을 칸 1번 · 삼성전자 대신"));
    await searchFor("035420");
    await chooseResult("035420");
    expect(cellsOf()).toEqual([{ symbol: "035420", venue: "krx" }, { symbol: "000660" }]);
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it("검색 결과는 주식만이고 지수와 명령은 없다", async () => {
    seed();
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-0"));
    await searchFor("코스피");
    await waitFor(() => expect(screen.queryAllByRole("option")).toHaveLength(0));
    await searchFor("0");
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    expect(screen.queryByRole("option", { name: /IDX:001/ })).toBeNull();
    expect(screen.getAllByRole("option").every((option) => /\d{6}/.test(option.textContent ?? ""))).toBe(true);
  });

  it("명령을 찾을 수 없으므로 명령 안내를 보이지 않는다", async () => {
    seed({ cols: 2, rows: 1, cells: [] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /1번 칸에 종목 넣기/ }));
    await searchFor("없는종목");
    expect(await screen.findByText("종목 이름·코드·초성을 입력하세요.")).toBeTruthy();
    expect(screen.queryByText(/명령/)).toBeNull();
  });

  it("이미 보이는 칸에 있는 종목에는 몇 번 칸에 있는지 붙고 가려진 칸과 없는 종목에는 붙지 않는다", async () => {
    seed({ cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "005930", venue: "krx" }, null, { symbol: "035420" }] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-3"));
    await searchFor("0");
    await waitFor(() => expect(screen.getAllByRole("option").length).toBe(3));
    const held = (code: string) => within(document.querySelector<HTMLElement>(`[data-symbol="${code}"]`)!).queryByTestId("tape-search-held")?.textContent ?? null;
    expect(held("005930")).toBe("1·3번 칸에 있음");
    expect(held("000660")).toBe("2번 칸에 있음");
    expect(held("035420")).toBeNull();
  });

  it("네 칸 이상에 있는 종목은 앞 세 칸 번호 뒤에 나머지 수를 붙인다", async () => {
    seed({ cols: 3, rows: 2, cells: [{ symbol: "005930" }, { symbol: "005930" }, { symbol: "005930" }, { symbol: "005930" }, { symbol: "005930" }] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-5"));
    await searchFor("005930");
    const option = await screen.findByRole("option", { name: /005930/ });
    expect(within(option).getByTestId("tape-search-held").textContent).toBe("1·2·3번 외 2 칸에 있음");
  });

  it.each([
    ["Esc", () => fireEvent.keyDown(screen.getByRole("combobox", { name: "종목 검색" }), { key: "Escape" })],
    ["닫기 단추", () => fireEvent.click(screen.getByRole("button", { name: "검색 닫기" }))],
  ])("칸을 채운 뒤 %s로 닫으면 넣을 칸이던 칸에 초점이 간다", async (_name, close) => {
    seed({ cols: 3, rows: 1, cells: [] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-0"));
    await searchFor("005930");
    await chooseResult("005930");
    expect(tapeTarget()).toEqual({ windowId: winId, index: 1 });
    close();
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("tape-cell-1")));
  });

  it("바닥에 칸 지도가 있어 칸 번호를 누르면 넣을 칸이 바뀐다", async () => {
    seed({ cols: 3, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] });
    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByTestId("tape-cell-1"));
    const footer = screen.getByTestId("tape-search-footer");
    expect(within(footer).getAllByRole("button", { name: /번 칸/ })).toHaveLength(6);
    expect(within(footer).getByTestId("tape-search-map-1").dataset.state).toBe("target");
    expect(within(footer).getByTestId("tape-search-map-0").dataset.state).toBe("filled");
    expect(within(footer).getByTestId("tape-search-map-3").dataset.state).toBe("empty");
    fireEvent.click(within(footer).getByTestId("tape-search-map-4"));
    expect(tapeTarget()).toEqual({ windowId: winId, index: 4 });
    expect(screen.getByTestId("tape-search-target").textContent).toBe("넣을 칸 5번");
    fireEvent.click(within(footer).getByTestId("tape-search-map-0"));
    await waitFor(() => expect(screen.getByTestId("tape-search-target").textContent).toBe("넣을 칸 1번 · 삼성전자 대신"));
  });
});

describe("/ 단축키", () => {
  it("이 미니 그리드 창이 활성이고 칸에 초점이 없으면 첫 빈 칸을 대상으로 연다", () => {
    seed({ cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWithProviders(<Harness />);
    touchWindow(winId);
    pressSlash();
    expect(tapeTarget()).toEqual({ windowId: winId, index: 2 });
  });

  it("초점이 있는 칸이 있으면 그 칸을 대상으로 연다", async () => {
    seed({ cols: 2, rows: 2, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWithProviders(<Harness />);
    touchWindow(winId);
    screen.getByTestId("tape-cell-1").focus();
    pressSlash();
    expect(tapeTarget()).toEqual({ windowId: winId, index: 1 });
    await waitFor(() => expect(screen.getByTestId("tape-search-target").textContent).toBe("넣을 칸 2번 · SK하이닉스 대신"));
  });

  it("빈 칸이 하나도 없고 초점도 없으면 1번 칸을 대상으로 연다", () => {
    seed({ cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] });
    renderWithProviders(<Harness />);
    touchWindow(winId);
    pressSlash();
    expect(tapeTarget()).toEqual({ windowId: winId, index: 0 });
  });

  it("다른 미니 그리드 창에 초점이 있어도 활성 창의 칸을 대상으로 한다", () => {
    seed({ cols: 2, rows: 1, cells: [{ symbol: "005930" }] });
    renderWithProviders(
      <>
        <Harness />
        <TapeMatrixWindow id={otherId} />
      </>,
    );
    touchWindow(winId);
    pressSlash();
    expect(tapeTarget()?.windowId).toBe(winId);
  });

  it("다른 창이 활성이면 예전처럼 종목 검색을 연다", () => {
    seed();
    renderWithProviders(<Harness />);
    touchWindow(windowId("cell-0"));
    pressSlash();
    expect(dialog()).toMatchObject({ kind: "search" });
    expect(tapeTarget()).toBeNull();
  });

  it("칸 검색을 끝낸 뒤 / 로 다시 열면 새 빈 칸이 대상이 된다", async () => {
    seed({ cols: 2, rows: 1, cells: [] });
    renderWithProviders(<Harness />);
    touchWindow(winId);
    pressSlash();
    await searchFor("005930");
    await chooseResult("005930");
    expect(tapeTarget()).toEqual({ windowId: winId, index: 1 });
    await searchFor("000660");
    await chooseResult("000660");
    await waitFor(() => expect(dialog()).toBeNull());
    expect(cellsOf()).toEqual([{ symbol: "005930" }, { symbol: "000660" }]);
  });
});
