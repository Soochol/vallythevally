// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, DEFAULT_LAYOUT, isWindowLocked, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { InlineSymbolInput } from "./InlineSymbolInput";

const SAMSUNG: SymbolInfo = { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true };
const HYNIX: SymbolInfo = { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true };
const NAVER: SymbolInfo = { code: "035420", name: "NAVER", market: "kospi", kind: "common", nxtEnabled: false };
const KOSPI: SymbolInfo = { code: "IDX:001", name: "코스피", market: "kospi", kind: "index", nxtEnabled: false };
const CATALOG: readonly SymbolInfo[] = [SAMSUNG, HYNIX, NAVER, KOSPI];

function createClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  for (const info of CATALOG) {
    client.setQueryData(["symbol", info.code], info);
  }
  return client;
}

function mockSymbolFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/symbols") {
        const q = (url.searchParams.get("q") ?? "").toUpperCase();
        const rows = CATALOG.filter(
          (info) => info.code.toUpperCase().includes(q) || info.name.toUpperCase().includes(q),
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
        return new Response(JSON.stringify({ message: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    }),
  );
}

function seedLayout() {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, recentSymbols: ["035420"] }, {});
  useWatchlistStore.getState().load([
    { id: "w1", name: "관심종목", symbols: ["005930", "000660", "IDX:001"], groups: [] },
  ]);
  useLayoutStore.getState().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: DEFAULT_CHART_SETTINGS },
      { id: windowId("cell-1"), link: "a", kind: "chart", symbol: "005930", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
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
  vi.restoreAllMocks();
});

describe("InlineSymbolInput", () => {
  it("클릭 시 전체 선택 입력으로 전환하고 연동 그룹 배너와 관심·최근 종목을 보이며 선택 확정 시 그룹을 함께 이동한다", () => {
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("book")} code="005930" name="삼성전자" testId="market-symbol-name" />
      </QueryClientProvider>,
    );

    const trigger = screen.getByTestId("market-symbol-name");
    expect(trigger.textContent).toBe("삼성전자");
    fireEvent.click(trigger);

    const input = screen.getByTestId("market-symbol-name-input") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("삼성전자");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("삼성전자".length);

    expect(screen.getByTestId("inline-symbol-scope").textContent).toBe("A그룹 · 3개 창 함께 이동");
    expect(screen.queryByRole("option", { name: /IDX:001/ })).toBeNull();

    const hynixOption = screen.getByRole("option", { name: /SK하이닉스/ });
    fireEvent.mouseDown(hynixOption);
    fireEvent.click(hynixOption);

    expect(screen.queryByTestId("market-symbol-name-input")).toBeNull();
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("000660");
    expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-1")).symbol).toBe("000660");
    expect(useLayoutStore.getState().groupSymbols.a).toBe("000660");
    expect(useUiStore.getState().prefs.recentSymbols[0]).toBe("000660");
  });

  it("6자리 코드 입력 직후 Enter를 누르면 디바운스를 기다리지 않고 즉시 조회해 확정한다", async () => {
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

    await waitFor(() => {
      expect(chartWindow(useLayoutStore.getState().layout, windowId("cell-0")).symbol).toBe("000660");
    });
    expect(client.getQueryData(["symbol", "000660"])).toEqual(HYNIX);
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
    expect(screen.getByTestId("inline-symbol-scope").textContent).toBe("고정됨 · 이 창만 변경");
    expect(screen.getByRole("option", { name: /IDX:001/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: /NAVER/ }));
    const state = useLayoutStore.getState();
    expect(isWindowLocked(chartWindow(state.layout, windowId("cell-1")), state.lockedWindows)).toBe(true);
    expect(chartWindow(state.layout, windowId("cell-1")).symbol).toBe("035420");
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
    expect(state.groupSymbols.a).toBe("005930");
  });

  it("미연동 주문 창은 미연동 배너를 보이고 활성 차트를 건드리지 않은 채 독립 종목만 바꾼다", () => {
    const client = createClient();
    render(
      <QueryClientProvider client={client}>
        <InlineSymbolInput windowId={windowId("order")} code="005930" name="삼성전자" testId="order-symbol-name" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("order-symbol-name"));
    expect(screen.getByTestId("inline-symbol-scope").textContent).toBe("미연동 · 이 창만 변경");

    fireEvent.click(screen.getByRole("option", { name: /NAVER/ }));
    const state = useLayoutStore.getState();
    const orderWin = state.layout.windows.find((w) => w.id === "order")!;
    expect(orderWin.kind === "order" ? orderWin.symbol : undefined).toBe("035420");
    expect(chartWindow(state.layout, windowId("cell-0")).symbol).toBe("005930");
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
});
