// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { screensQuery } from "../../api/screener";
import { windowId } from "../../layout/kinds";
import { resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { chartWindow, DEFAULT_LAYOUT, isWindowLocked, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { registerPhoneSurface } from "../surface/surfacePort";
import { SearchDialog } from "./SearchDialog";

const SAMSUNG: SymbolInfo = { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true };
const HYNIX: SymbolInfo = { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true };
const NAVER: SymbolInfo = { code: "035420", name: "NAVER", market: "kospi", kind: "common", nxtEnabled: false };
const CATALOG: readonly SymbolInfo[] = [SAMSUNG, HYNIX, NAVER];

function renderSearchOnPhone(client = createTestQueryClient()) {
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SearchDialog />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

function stubSearchFetch() {
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/symbols") {
      const q = (url.searchParams.get("q") ?? "").toUpperCase();
      return {
        body: CATALOG.filter(
          (info) => info.code.toUpperCase().includes(q) || info.name.toUpperCase().includes(q),
        ),
      };
    }
    if (pathname.startsWith("/api/symbols/")) {
      const code = pathname.slice("/api/symbols/".length);
      const found = CATALOG.find((info) => info.code === code);
      return found ? { body: found } : { status: 404, body: { error: "not found" } };
    }
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/screens") return { body: { screens: [], revision: 1 } };
    return { body: [] };
  });
}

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

function resetStores() {
  useLayoutStore.setState({
    layout: structuredClone(DEFAULT_LAYOUT),
    lockedWindows: [],
    lastUsedLink: "a",
    groupSymbols: { a: "005930" },
  });
  useSelectionStore.setState({ activeCell: windowId("cell-0"), dialog: null, toast: null });
  useUiStore.getState().setHotkeys({});
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  resetActiveWindow();
  touchWindow(windowId("cell-0"));
}

describe("SearchDialog", () => {
  beforeEach(() => {
    resetStores();
    stubSearchFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  resetDomAfterEach();

  it("변경 대상 바 없이 현재 활성 창의 기본 대상(연동 그룹)에 종목을 연다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: s.layout.windows.map((w) => (w.id === "cell-0" && w.kind === "chart" ? { ...w, link: "b" } : w)),
      },
      groupSymbols: { ...s.groupSymbols, b: "005930" },
    }));
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    expect(screen.queryByTestId("search-target-bar")).toBeNull();

    const input = screen.getByRole("combobox", { name: "종목 검색" });
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
    fireEvent.change(input, { target: { value: "000660" } });

    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("000660");
    expect(state.groupSymbols.b).toBe("000660");
    client.clear();
  });

  it("미연동 활성 창이면 해당 창만 변경한다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: [
          ...s.layout.windows,
          { id: windowId("cell-1"), link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: chartWindow(s.layout, windowId("cell-0")).chartSettings },
        ],
      },
    }));
    touchWindow(windowId("cell-1"));
    useSelectionStore.setState({ activeCell: windowId("cell-1") });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "035420" } });

    await waitFor(() => {
      const option = screen.getByRole("option", { name: /035420/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /035420/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-1")).symbol).toBe("035420");
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    client.clear();
  });

  it("종목 고정 상태인 활성 창에서는 잠금 경고 배너를 보이고 고정 해제 후 변경하면 잠금을 풀고 종목을 연다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: [
          ...s.layout.windows.map((w) => (w.id === "cell-0" && w.kind === "chart" ? { ...w, link: "a" as const, symbol: "005930" } : w)),
          { id: windowId("cell-1"), link: "a", kind: "chart", symbol: "035420", venue: "combined", period: "D", chartSettings: chartWindow(s.layout, windowId("cell-0")).chartSettings },
        ],
      },
      lockedWindows: [windowId("cell-1")],
    }));
    touchWindow(windowId("cell-1"));
    useSelectionStore.setState({ activeCell: windowId("cell-1") });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    const warning = screen.getByTestId("search-lock-warning");
    expect(warning.textContent).toContain("종목 고정 상태입니다");

    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.click(screen.getByRole("button", { name: "고정 해제 후 변경" }));
    expect(screen.queryByTestId("search-lock-warning")).toBeNull();
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(isWindowLocked(chartWindow(state.layout, windowId("cell-1")), state.lockedWindows)).toBe(false);
    expect(chartWindow(state.layout, windowId("cell-1")).symbol).toBe("000660");
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("000660");
    client.clear();
  });

  it("F15: 잠긴 연동 그룹 단독 창에서 고정 해제 없이 종목 선택 시 groupSymbols를 오염시키지 않고 잠금 안내 토스트를 표시한다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: s.layout.windows.map((w) => (w.id === "cell-0" && w.kind === "chart" ? { ...w, link: "a" as const, symbol: "005930" } : w)),
      },
      lockedWindows: [windowId("cell-0")],
      groupSymbols: { a: "005930" },
    }));
    touchWindow(windowId("cell-0"));
    useSelectionStore.setState({ activeCell: windowId("cell-0"), toast: null });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    expect(screen.getByTestId("search-lock-warning")).toBeTruthy();

    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    expect(state.groupSymbols.a).toBe("005930");
    expect(useSelectionStore.getState().toast?.text).toBe("종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.");
    client.clear();
  });

  it("F27: lastUsedLink가 null이고 미연동 비추종 창이 활성일 때 기본 색(a)에 비차트 창만 있으면 실제 미잠금 차트 그룹에 연다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: [
          { ...chartWindow(s.layout, windowId("cell-0")), link: "b", symbol: "005930" },
          { id: windowId("trades"), link: "a", kind: "trades" },
          { id: windowId("watchlist"), link: null, kind: "watchlist" },
        ],
      },
      lastUsedLink: null,
      lockedWindows: [],
      groupSymbols: { a: "005930", b: "005930" },
    }));
    touchWindow(windowId("watchlist"));
    useSelectionStore.setState({ activeCell: windowId("cell-0"), toast: null });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("000660");
    expect(state.groupSymbols.b).toBe("000660");
    expect(state.groupSymbols.a).toBe("005930");
    client.clear();
  });

  it("F2: 미연동 비추종 창이 활성이고 모든 차트가 잠겨 있으면 같은 링크에 비차트 추종 창이 있어도 groupSymbols를 오염시키지 않고 잠금 안내를 띄운다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: [
          { ...chartWindow(s.layout, windowId("cell-0")), link: "a", symbol: "005930" },
          { id: windowId("trades"), link: "a", kind: "trades" },
          { id: windowId("watchlist"), link: null, kind: "watchlist" },
        ],
      },
      lastUsedLink: null,
      lockedWindows: [windowId("cell-0")],
      groupSymbols: { a: "005930" },
    }));
    touchWindow(windowId("watchlist"));
    useSelectionStore.setState({ activeCell: windowId("cell-0"), toast: null });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    expect(state.groupSymbols.a).toBe("005930");
    expect(useSelectionStore.getState().toast?.text).toBe("종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.");
    client.clear();
  });

  it("F2: 추종 창 없는 그룹에 연동된 watchlist가 활성일 때 activeCell이 잠겨 있으면 다른 미잠금 차트로 폴백한다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: [
          { ...chartWindow(s.layout, windowId("cell-0")), link: "a", symbol: "005930" },
          { ...chartWindow(s.layout, windowId("cell-0")), id: windowId("cell-1"), link: "b", symbol: "035420" },
          { id: windowId("watchlist"), link: "c", kind: "watchlist" },
        ],
      },
      lastUsedLink: null,
      lockedWindows: [windowId("cell-0")],
      groupSymbols: { a: "005930", b: "035420" },
    }));
    touchWindow(windowId("watchlist"));
    useSelectionStore.setState({ activeCell: windowId("cell-0"), toast: null });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    expect(chartWindow(state.layout, windowId("cell-1")).symbol).toBe("000660");
    expect(state.groupSymbols.a).toBe("005930");
    expect(state.groupSymbols.b).toBe("000660");
    client.clear();
  });

  it("F2: 추종 창 없는 그룹에 연동된 watchlist가 활성이고 모든 차트가 잠겨 있으면 groupSymbols를 오염시키지 않고 잠금 안내를 띄운다", async () => {
    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: [
          { ...chartWindow(s.layout, windowId("cell-0")), link: "a", symbol: "005930" },
          { id: windowId("watchlist"), link: "c", kind: "watchlist" },
        ],
      },
      lastUsedLink: null,
      lockedWindows: [windowId("cell-0")],
      groupSymbols: { a: "005930" },
    }));
    touchWindow(windowId("watchlist"));
    useSelectionStore.setState({ activeCell: windowId("cell-0"), toast: null });
    useSelectionStore.getState().openSearch("open");

    const { client } = renderWithProviders(<SearchDialog />);
    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    const state = useLayoutStore.getState();
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    expect(state.groupSymbols.a).toBe("005930");
    expect(useSelectionStore.getState().toast?.text).toBe("종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.");
    client.clear();
  });

  it("watch 목적 검색은 넣을 곳에 목록 이름만 보이고 메모 묶음은 숨기며 above 삽입 위치를 유지한다", async () => {
    useWatchlistStore.getState().load(
      [
        {
          id: "l1",
          name: "기본",
          symbols: ["005930"],
          groups: [
            { id: "g1", name: "반도체", symbols: ["005930"] },
            { id: "g2", name: "숨길메모", symbols: [] },
          ],
        },
        {
          id: "l2",
          name: "스윙",
          symbols: ["035420"],
          groups: [{ id: "g3", name: "단타메모", symbols: ["035420"] }],
        },
      ],
      1,
    );
    useSelectionStore.getState().openSearch("watch", { listId: "l1", groupId: "g1", before: "005930", above: "삼성전자" });

    const { client } = renderWithProviders(<SearchDialog />);
    const pill = screen.getByRole("button", { name: "넣을 곳: 기본 · 삼성전자 위" });
    fireEvent.click(pill);

    expect(screen.getByRole("menuitemradio", { name: /^기본/ })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: /^스윙/ })).toBeTruthy();
    expect(screen.queryByText("반도체")).toBeNull();
    expect(screen.queryByText("숨길메모")).toBeNull();
    expect(screen.queryByText("단타메모")).toBeNull();

    fireEvent.keyDown(screen.getByRole("menu", { name: "넣을 곳" }), { key: "Escape" });

    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: "000660" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });
    fireEvent.click(screen.getByRole("option", { name: /000660/ }));
    expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["000660", "005930"]);
    client.clear();
  });

  it("폰 빈 입력에서는 시장 거르기·자주 쓰는 명령·단축키 판을 숨기고 최근 본 종목과 바로 가기를 먼저 보인다", async () => {
    useWatchlistStore.getState().load(
      [{ id: "l1", name: "기본", symbols: ["035420"], groups: [{ id: "g1", name: "", symbols: ["035420"] }] }],
      1,
    );
    useUiStore.setState((s) => ({ prefs: { ...s.prefs, recentSymbols: ["005930"] } }));
    useSelectionStore.getState().openSearch("open");

    const openScreener = vi.fn();
    const unregister = registerPhoneSurface({ openStock: vi.fn(), openScreener });
    try {
      const client = createTestQueryClient();
      client.setQueryData(["symbol", "005930"], SAMSUNG);
      client.setQueryData(["symbol", "035420"], NAVER);
      client.setQueryData(screensQuery.queryKey, {
        revision: 1,
        screens: [{ id: "scr-1", name: "외국인 순매수", markets: [], conditions: [], exclude: [] }],
      });
      renderSearchOnPhone(client);

      expect(screen.queryByRole("group", { name: "시장 필터" })).toBeNull();
      expect(screen.queryByText("자주 쓰는 명령")).toBeNull();
      expect(screen.queryByText(/단축키 판/)).toBeNull();

      const listbox = screen.getByRole("listbox");
      const options = within(listbox).getAllByRole("option");
      expect(options[0]?.textContent).toContain("삼성전자");
      expect(options[1]?.textContent).toContain("NAVER");
      const listText = listbox.textContent ?? "";
      expect(listText.indexOf("최근 본 종목")).toBeLessThan(listText.indexOf("바로 가기"));
      expect(listText.indexOf("바로 가기")).toBeLessThan(listText.indexOf("관심종목"));

      const shortcuts = screen.getByRole("group", { name: "바로 가기" });
      for (const label of ["시장", "히트맵", "매매 복기", "외국인 순매수"]) {
        const button = within(shortcuts).getByRole("button", { name: label });
        expect(button.className).toContain("min-h-[var(--touch-min)]");
      }

      const closeButton = screen.getByRole("button", { name: "닫기" });
      expect(closeButton.className).toContain("min-h-[var(--touch-min)]");
      fireEvent.click(within(shortcuts).getByRole("button", { name: "외국인 순매수" }));
      expect(openScreener).toHaveBeenCalledTimes(1);
      expect(useSelectionStore.getState().dialog).toBeNull();
      client.clear();
    } finally {
      unregister();
    }
  });

  it("폰 입력 중에는 시장 거르기와 지우기 버튼이 보이고 별 버튼이 줄 오른쪽 끝에 놓인다", async () => {
    useWatchlistStore.getState().load(
      [{ id: "l1", name: "기본", symbols: [], groups: [{ id: "g1", name: "", symbols: [] }] }],
      1,
    );
    useUiStore.setState((s) => ({ prefs: { ...s.prefs, recentSymbols: [] } }));
    useSelectionStore.getState().openSearch("open");

    const { client } = renderSearchOnPhone();

    const input = screen.getByRole("combobox", { name: "종목 검색" });
    expect(input.className).toContain("min-h-[var(--touch-min)]");
    expect(input.className).toContain("text-l");

    fireEvent.change(input, { target: { value: "000660" } });

    const marketGroup = screen.getByRole("group", { name: "시장 필터" });
    for (const label of ["전체", "ETF"]) {
      const btn = within(marketGroup).getByRole("button", { name: label });
      expect(btn.className).toContain("min-h-[var(--touch-min)]");
    }

    await waitFor(() => {
      const option = screen.getByRole("option", { name: /000660/ });
      expect(option.getAttribute("aria-disabled")).toBe("false");
    });

    const option = screen.getByRole("option", { name: /000660/ });
    expect(option.className).toContain("min-h-12");
    const starButton = within(option).getByRole("button", { name: "SK하이닉스 관심종목에 넣기" });
    expect(option.lastElementChild).toBe(starButton);
    expect(starButton.className).toContain("opacity-100");
    expect(starButton.className).toContain("min-h-[var(--touch-min)]");

    fireEvent.click(starButton);
    expect(useWatchlistStore.getState().lists[0]!.symbols).toContain("000660");
    expect(useSelectionStore.getState().dialog?.kind).toBe("search");

    const clearButton = screen.getByRole("button", { name: "지우기" });
    fireEvent.click(clearButton);
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("group", { name: "시장 필터" })).toBeNull();
    expect(useSelectionStore.getState().dialog?.kind).toBe("search");

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(useSelectionStore.getState().dialog).toBeNull();
    client.clear();
  });

  it("폰 명령 모드(>)에서도 단축키 판과 PC 전용 명령이 나타나지 않는다", () => {
    useSelectionStore.getState().openSearch("open");
    const { client } = renderSearchOnPhone();

    const input = screen.getByRole("combobox", { name: "종목 검색" });
    fireEvent.change(input, { target: { value: ">" } });

    expect(screen.queryByText(/단축키 판/)).toBeNull();
    expect(screen.queryByText(/차트 이미지/)).toBeNull();
    expect(screen.queryByText(/로그 축/)).toBeNull();
    expect(screen.queryByText(/조건검색 실행/)).toBeNull();
    expect(screen.getByRole("option", { name: /시장 열기/ })).toBeTruthy();
    client.clear();
  });

  it.each(["조건검색", "스크리너"])("%s(으)로 치면 조건검색 창 더하기가 보인다", (query) => {
    useSelectionStore.getState().openSearch("open");
    const { client } = renderWithProviders(<SearchDialog />);
    fireEvent.change(screen.getByRole("combobox", { name: "종목 검색" }), { target: { value: query } });

    const windows = within(screen.getByRole("group", { name: "창 더하기" }));
    expect(windows.getByRole("option", { name: /조건검색/ })).toBeTruthy();
    client.clear();
  });

  it.each(["조건검색", "스크리너"])("명령에서 %s(으)로 치면 조건검색 실행이 보인다", (query) => {
    useSelectionStore.getState().openSearch("open");
    const { client } = renderWithProviders(<SearchDialog />);
    fireEvent.change(screen.getByRole("combobox", { name: "종목 검색" }), { target: { value: `> ${query}` } });

    expect(screen.getByRole("option", { name: /조건검색 실행/ })).toBeTruthy();
    client.clear();
  });

  it("데스크톱에서 검색어 지우기를 누르면 창을 닫지 않고 입력만 비우고 초점을 돌려준다", () => {
    useSelectionStore.getState().openSearch("open");
    const { client } = renderWithProviders(<SearchDialog />);
    const input = screen.getByRole<HTMLInputElement>("combobox", { name: "종목 검색" });
    expect(screen.queryByRole("button", { name: "검색어 지우기" })).toBeNull();

    fireEvent.change(input, { target: { value: "한진칼" } });
    fireEvent.click(screen.getByRole("button", { name: "검색어 지우기" }));

    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(useSelectionStore.getState().dialog?.kind).toBe("search");
    expect(screen.queryByRole("button", { name: "검색어 지우기" })).toBeNull();
    client.clear();
  });

  it("데스크톱 빈 입력에서는 지금 보는 종목을 뺀 최근 본 종목만 보이고 직전 종목이 골라져 있으며 창 더하기가 뒤에 온다", () => {
    useWatchlistStore.getState().load(
      [{ id: "l1", name: "기본", symbols: ["035420"], groups: [{ id: "g1", name: "", symbols: ["035420"] }] }],
      1,
    );
    useUiStore.setState((s) => ({ prefs: { ...s.prefs, recentSymbols: ["005930", "000660"] } }));
    useSelectionStore.getState().openSearch("open");

    const client = createTestQueryClient();
    for (const info of CATALOG) client.setQueryData(["symbol", info.code], info);
    renderWithProviders(<SearchDialog />, { client });

    expect(screen.getByRole("group", { name: "시장 필터" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "검색 닫기" })).toBeTruthy();
    expect(screen.queryByText("단축키 판 열기")).toBeNull();
    expect(screen.queryByRole("group", { name: "바로 가기" })).toBeNull();

    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("data-symbol"))).toEqual(["000660"]);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    const quickWindows = within(listbox).getByRole("group", { name: "창 더하기" });
    expect(options[0]!.compareDocumentPosition(quickWindows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    client.clear();
  });
});
