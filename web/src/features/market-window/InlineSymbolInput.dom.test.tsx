// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, DEFAULT_LAYOUT, isWindowLocked, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { SYMBOL_DRAG_MIME, useSymbolDragStore } from "../../stores/symbolDrag";
import { hasBlockingLayer } from "../../ui/topLayer";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { InlineSymbolInput } from "./InlineSymbolInput";

const SAMSUNG: SymbolInfo = { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true };
const HYNIX: SymbolInfo = { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true };
const NAVER: SymbolInfo = { code: "035420", name: "NAVER", market: "kospi", kind: "common", nxtEnabled: false };
const KODEX: SymbolInfo = { code: "069500", name: "KODEX 200", market: "kospi", kind: "etf", nxtEnabled: false };
const KOSPI: SymbolInfo = { code: "IDX:001", name: "코스피", market: "kospi", kind: "index", nxtEnabled: false };
const CATALOG: readonly SymbolInfo[] = [SAMSUNG, HYNIX, NAVER, KODEX, KOSPI];

const HELD_CLOCK = { interval: 0 } as const;

function createClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  for (const info of CATALOG) {
    client.setQueryData(["symbol", info.code], info);
  }
  return client;
}

function mockSymbolFetch(override?: (url: URL) => Promise<Response> | Response | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const custom = override ? await override(url) : null;
      if (custom) return custom;
      if (url.pathname === "/api/symbols") {
        const q = (url.searchParams.get("q") ?? "").toUpperCase();
        const rows = CATALOG.filter(
          (info) =>
            info.code.toUpperCase().includes(q)
            || info.name.replace(/\s+/g, "").toUpperCase().includes(q),
        );
        return new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const match = /^\/api\/symbols\/([^/]+)$/.exec(url.pathname);
      if (match) {
        const code = decodeURIComponent(match[1]!);
        const info = CATALOG.find((item) => item.code === code);
        if (info) {
          return new Response(JSON.stringify(info), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(
          JSON.stringify({ error: { code: "unknown_symbol", message: "not found" } }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }),
  );
}

function seedLayout() {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, recentSymbols: ["035420", "069500"] }, {});
  useWatchlistStore.getState().load([
    { id: "w1", name: "관심종목", symbols: ["005930", "000660", "IDX:001"], groups: [] },
  ]);
  useLayoutStore.getState().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: windowId("cell-1"), link: "a", kind: "chart", symbol: "005930", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: windowId("book"), link: "a", kind: "book" },
      { id: windowId("order"), link: null, kind: "order", venue: "combined" },
    ],
  });
  useSelectionStore.setState({ activeCell: windowId("cell-0"), toast: null });
}

beforeEach(() => {
  installDomShims();
  mockSymbolFetch();
  seedLayout();
});

resetDomAfterEach();
afterEach(() => {
  useSymbolDragStore.getState().end();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("InlineSymbolInput", () => {
  it("클릭 시 전체 선택 입력으로 전환하고 팝오버를 body 포털과 data-chart-control로 띄우며 ETF 라벨과 그룹 이동을 처리한다", () => {
    const client = createClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("book")} code="005930" name="삼성전자" testId="market-symbol-name" />
      </QueryClientProvider>,
    );

    const trigger = screen.getByTestId("market-symbol-name");
    expect(trigger.textContent).toBe("삼성전자");
    expect(trigger.hasAttribute("data-chart-control")).toBe(true);
    fireEvent.click(trigger);

    const input = screen.getByTestId("market-symbol-name-input") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("삼성전자");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("삼성전자".length);

    const popover = screen.getByTestId("inline-symbol-popover");
    expect(popover.hasAttribute("data-chart-control")).toBe(true);
    expect(container.contains(popover)).toBe(false);
    expect(screen.queryByTestId("inline-symbol-scope")).toBeNull();
    expect(popover.textContent).not.toContain("함께 이동");
    expect(screen.getByPlaceholderText("종목 이름이나 코드")).toBe(input);
    expect(screen.queryByRole("option", { name: /IDX:001/ })).toBeNull();
    expect(screen.getByRole("option", { name: /KODEX 200.*ETF/ })).toBeTruthy();

    const hynixOption = screen.getByRole("option", { name: /SK하이닉스/ });
    fireEvent.mouseDown(hynixOption);
    fireEvent.click(hynixOption);

    expect(screen.queryByTestId("market-symbol-name-input")).toBeNull();
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("000660");
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-1")).symbol).toBe("000660");
    expect(useLayoutStore.getState().groupSymbols.a).toBe("000660");
    expect(useUiStore.getState().prefs.recentSymbols[0]).toBe("000660");
  });

  it("관심종목을 읽지 못해 보일 종목이 없으면 그렇게 알린다", () => {
    useUiStore.getState().load({ ...DEFAULT_UI_PREFS, recentSymbols: [] }, {});
    useWatchlistStore.getState().load([{ id: "w1", name: "관심종목", symbols: [], groups: [] }]);
    usePersistStore.setState({ phase: { kind: "offline", message: "" } });
    render(
      <QueryClientProvider client={createClient()}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" testId="chart-sym" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("chart-sym"));
    fireEvent.change(screen.getByTestId("chart-sym-input"), { target: { value: "" } });
    expect(screen.getByRole("listbox").textContent).toBe("관심종목을 불러오지 못했습니다");

    act(() => usePersistStore.getState().setPhase({ kind: "ready" }));
    expect(screen.getByRole("listbox").textContent).toBe("관심종목이나 최근 본 종목이 없습니다");
  });

  it("6자리 코드 및 6자 영숫자 종목명(KODEX 2) 빠른 Enter는 코드 404 시 검색 API로 폴백해 확정한다", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.change(input, { target: { value: "KODEX 2" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("069500");
    });
    expect(client.getQueryData(["symbol", "069500"])).toEqual(KODEX);
  });

  it("빠른 Enter 조회 도중 다시 입력하면 이전 지연 응답을 무시한다", async () => {
    let resolveSlow: ((response: Response) => void) | null = null;
    mockSymbolFetch((url) => {
      if (url.pathname === "/api/symbols/000660") {
        return new Promise<Response>((resolve) => {
          resolveSlow = resolve;
        });
      }
      return null;
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.change(input, { target: { value: "000660" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(resolveSlow).not.toBeNull());

    fireEvent.change(input, { target: { value: "035420" } });
    await act(async () => {
      resolveSlow!(new Response(JSON.stringify(HYNIX), { status: 200, headers: { "Content-Type": "application/json" } }));
      await Promise.resolve();
    });
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("005930");
    expect(screen.getByTestId("chart-sym-input")).toBeTruthy();
  });

  it("입력을 비우고 Enter를 누르면 취소되고, 마우스 호버 뒤 Enter는 호버한 항목을 확정한다", () => {
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("chart-sym-input")).toBeNull();
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("005930");

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input2 = screen.getByTestId("chart-sym-input");
    fireEvent.mouseEnter(screen.getByRole("option", { name: /NAVER/ }));
    fireEvent.keyDown(input2, { key: "Enter" });
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("035420");
  });

  it("팝오버 비행 영역 클릭 시 입력 포커스를 유지하고, 검색 오류와 stale 행 클릭을 안전하게 막는다", async () => {
    mockSymbolFetch((url) => {
      if (url.pathname === "/api/symbols" && url.searchParams.get("q") === "실패") {
        return new Response(JSON.stringify({ message: "boom" }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
      return null;
    });
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.mouseDown(screen.getByRole("listbox", { name: "종목 목록" }));
    fireEvent.focus(screen.getByTestId("inline-symbol-popover"));
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "실패" } });
    await waitFor(() => {
      expect(screen.getByText("종목 검색에 실패했습니다")).toBeTruthy();
    });

    fireEvent.change(input, { target: { value: "삼성" } });
    expect(screen.queryByText("종목 검색에 실패했습니다")).toBeNull();

    fireEvent.change(input, { target: { value: "실패" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByTestId("inline-symbol-error").textContent).toBe("종목을 찾지 못했습니다");
    });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("500 오류 시 검색 폴백을 시도하지 않고, 조회 중 중복 Enter와 Tab 동기 언마운트를 막는다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const requested: string[] = [];
    let resolveSlow: ((response: Response) => void) | null = null;
    mockSymbolFetch((url) => {
      requested.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/api/symbols/999999") {
        return new Response(
          JSON.stringify({ error: { code: "internal", message: "server error" } }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.pathname === "/api/symbols/000660") {
        return new Promise<Response>((resolve) => {
          resolveSlow = resolve;
        });
      }
      return null;
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.change(input, { target: { value: "999999" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => {
      expect(screen.getByTestId("inline-symbol-error").textContent).toBe("종목을 찾지 못했습니다");
    }, HELD_CLOCK);
    expect(requested.filter((path) => path.startsWith("/api/symbols?q=999999"))).toHaveLength(0);

    fireEvent.change(input, { target: { value: "000660" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(resolveSlow).not.toBeNull(), HELD_CLOCK);
    expect(requested.filter((path) => path === "/api/symbols/000660")).toHaveLength(1);

    fireEvent.keyDown(input, { key: "Tab" });
    expect(screen.getByTestId("chart-sym-input")).toBeTruthy();
    await act(async () => {
      resolveSlow!(new Response(JSON.stringify(HYNIX), { status: 200, headers: { "Content-Type": "application/json" } }));
      await Promise.resolve();
    });
  });

  it("Esc와 한글 조합 중 Enter는 잘못 확정하지 않고 취소·유지한다", () => {
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.change(input, { target: { value: "하이닉스" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(screen.getByTestId("chart-sym-input")).toBeTruthy();
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("005930");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("chart-sym-input")).toBeNull();
    expect(screen.getByTestId("chart-sym").textContent).toBe("삼성전자");
  });

  it("종목 고정된 창은 고정 배너를 보이고 고정을 유지한 채 해당 창만 변경한다", () => {
    useLayoutStore.getState().toggleWindowLock(windowId("cell-1"), windowId("cell-0"));
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-1")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    expect(screen.getByTestId("inline-symbol-popover").textContent).not.toContain("이 창만 변경");
    expect(screen.getByRole("option", { name: /IDX:001/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: /NAVER/ }));
    const state = useLayoutStore.getState();
    expect(isWindowLocked(chartWindow(state.layout, windowId("cell-1")), state.lockedWindows)).toBe(true);
    expect(chartWindow(state.layout, windowId("cell-1")).symbol).toBe("035420");
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    expect(state.groupSymbols.a).toBe("005930");
  });

  it("미연동 주문 창은 1회 변경 뒤에도 2회차에 미연동 배너를 유지하고 key 리마운트 뒤 포커스를 복구한다", async () => {
    const client = createClient();
    function RemountingHost() {
      const symbol = useLayoutStore((s) => {
        const win = s.layout.windows.find((w) => w.id === "order");
        return (win && win.kind === "order" ? win.symbol : undefined) ?? "005930";
      });
      const info = CATALOG.find((item) => item.code === symbol) ?? SAMSUNG;
      return (
        <InlineSymbolInput
          key={symbol}
          windowId={windowId("order")}
          code={symbol}
          name={info.name}
          testId="order-symbol-name"
        />
      );
    }

    render(
      <QueryClientProvider client={client}>
        <RemountingHost />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("order-symbol-name"));
    expect(screen.getByTestId("inline-symbol-popover").textContent).not.toContain("이 창만 변경");

    fireEvent.click(screen.getByRole("option", { name: /NAVER/ }));
    await waitFor(() => {
      expect(screen.getByTestId("order-symbol-name").textContent).toBe("NAVER");
      expect(document.activeElement).toBe(screen.getByTestId("order-symbol-name"));
    });
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("005930");

    fireEvent.click(screen.getByTestId("order-symbol-name"));
    expect(screen.getByTestId("inline-symbol-popover").textContent).not.toContain("이 창만 변경");
    expect(screen.getByTestId("order-symbol-name-input")).toBeTruthy();
  });

  it("포커스가 바깥으로 빠지면 변경 없이 닫힌다", () => {
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
        <button type="button">바깥</button>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    const outside = screen.getByRole("button", { name: "바깥" });
    act(() => {
      fireEvent.blur(input, { relatedTarget: outside });
    });
    expect(screen.queryByTestId("chart-sym-input")).toBeNull();
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("005930");
  });

  it("검색 결과 행 드래그 시 SYMBOL_DRAG_MIME과 스토어를 설정하고 드래그 중 팝오버를 유지하다가 dragEnd에 닫는다", () => {
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
        <button type="button">바깥</button>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    const popover = screen.getByTestId("inline-symbol-popover");
    const hynixOption = screen.getByRole("option", { name: /SK하이닉스/ });
    expect(hynixOption.getAttribute("draggable")).toBe("true");

    const mouseDownEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    hynixOption.dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(false);

    const stored = new Map<string, string>();
    const setDragImage = vi.fn();
    const dataTransfer = {
      effectAllowed: "",
      setData: (type: string, value: string) => { stored.set(type, value); },
      setDragImage,
    };
    fireEvent.dragStart(hynixOption, { dataTransfer });

    expect(JSON.parse(stored.get(SYMBOL_DRAG_MIME) ?? "null")).toEqual({
      code: "000660",
      name: "SK하이닉스",
      sourceWindow: windowId("cell-0"),
    });
    expect(setDragImage).toHaveBeenCalledTimes(1);
    expect(useSymbolDragStore.getState().payload).toEqual({
      code: "000660",
      name: "SK하이닉스",
      sourceWindow: windowId("cell-0"),
    });
    expect(popover.hasAttribute("data-dragging")).toBe(true);

    const outside = screen.getByRole("button", { name: "바깥" });
    act(() => {
      fireEvent.blur(input, { relatedTarget: outside });
      fireEvent.pointerDown(outside);
    });
    expect(screen.getByTestId("inline-symbol-popover")).toBe(popover);
    expect(screen.getByRole("option", { name: /SK하이닉스/ })).toBe(hynixOption);

    act(() => {
      fireEvent.dragEnd(hynixOption);
    });
    expect(screen.queryByTestId("inline-symbol-popover")).toBeNull();
    expect(screen.queryByTestId("chart-sym-input")).toBeNull();
    expect(useSymbolDragStore.getState().payload).toBeNull();
    expect(document.activeElement).not.toBe(screen.getByTestId("chart-sym"));
  });

  it("stale 상태(!selectable) 행에서는 draggable을 비활성화하고 mousedown 기본 동작을 막는다", async () => {
    let resolvePending: ((response: Response) => void) | null = null;
    mockSymbolFetch((url) => {
      if (url.pathname === "/api/symbols" && url.searchParams.get("q") === "NAVER") {
        return new Promise<Response>((resolve) => {
          resolvePending = resolve;
        });
      }
      return null;
    });
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    const input = screen.getByTestId("chart-sym-input");
    fireEvent.change(input, { target: { value: "삼성" } });
    await waitFor(() => {
      const option = screen.getByRole("option", { name: /005930/ });
      expect(option.hasAttribute("data-stale")).toBe(false);
    });

    fireEvent.change(input, { target: { value: "NAVER" } });
    await waitFor(() => expect(resolvePending).not.toBeNull());

    const staleOption = screen.getByRole("option", { name: /005930/ });
    expect(staleOption.hasAttribute("data-stale")).toBe(true);
    expect(staleOption.hasAttribute("draggable")).toBe(false);

    const mouseDownEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    staleOption.dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);

    await act(async () => {
      resolvePending!(new Response(JSON.stringify([NAVER]), { status: 200, headers: { "Content-Type": "application/json" } }));
      await Promise.resolve();
    });
  });

  it("종목명 버튼은 종목이 있든 없든 창을 잡는 자리이고 종목을 끌지 않는다", () => {
    const client = createClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" testId="chart-sym" />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chart-sym").hasAttribute("data-window-grab")).toBe(true);
    expect(screen.getByTestId("chart-sym").hasAttribute("draggable")).toBe(false);

    rerender(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code={null} name={null} placeholder="종목 미선택" testId="chart-sym" />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chart-sym").hasAttribute("data-window-grab")).toBe(true);
  });

  it("F2: 최근 본 종목 행을 활성 관심종목으로 드롭해 그룹이 바뀌고 dragend 없이 drop이 끝나도 팝오버와 topLayer가 즉시 정리된다", () => {
    const client = createClient();
    client.setQueryData(["symbol", "005930"], SAMSUNG);
    client.setQueryData(["symbol", "000660"], HYNIX);
    client.setQueryData(["symbol", "035420"], NAVER);
    useWatchlistStore.setState({
      lists: [{ id: "all", name: "관심", symbols: ["005930"], groups: [] }],
    });
    useUiStore.setState((s) => ({
      prefs: { ...s.prefs, recentSymbols: ["035420"] },
    }));

    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("cell-0")} code="005930" name="삼성전자" allowIndex testId="chart-sym" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("chart-sym"));
    expect(hasBlockingLayer()).toBe(true);
    const naverOption = screen.getByRole("option", { name: /NAVER/ });

    const dataTransfer = { effectAllowed: "", setData: vi.fn(), setDragImage: vi.fn() };
    fireEvent.dragStart(naverOption, { dataTransfer });
    expect(screen.getByTestId("inline-symbol-popover").hasAttribute("data-dragging")).toBe(true);

    act(() => {
      useWatchlistStore.getState().addAll("all", ["035420"]);
      useSymbolDragStore.getState().end();
    });

    expect(screen.queryByTestId("inline-symbol-popover")).toBeNull();
    expect(screen.queryByTestId("chart-sym-input")).toBeNull();
    expect(hasBlockingLayer()).toBe(false);
  });
});
