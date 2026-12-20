// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDrawingSession } from "../../stores/drawingSession";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneLiveProvider, type PhoneScreenProps, usePhoneShellStore } from "../phone-shell";
import { PHONE_STOCK_CELL_ID } from "./PhoneStockChart";
import PhoneStockScreen from "./screen";

vi.mock("./PhoneStockChart", () => ({
  PHONE_STOCK_CELL_ID: "phone-stock-chart",
  PhoneStockChart: ({ symbol, period, drawingEditable }: { symbol: string; period: string; drawingEditable: boolean }) => (
    <div
      data-testid="mock-stock-chart"
      data-symbol={symbol}
      data-period={period}
      data-drawing-editable={drawingEditable ? "true" : "false"}
    />
  ),
}));

vi.mock("./StockBookSection", () => ({
  StockBookSection: () => <div data-testid="mock-book-section">호가 구획</div>,
}));

function makeProps(overrides: Partial<PhoneScreenProps> = {}): PhoneScreenProps {
  return {
    active: true,
    liveActive: true,
    scrollRef: createRef<HTMLDivElement | null>(),
    symbol: "005930",
    section: "book",
    stockContext: { previewName: "삼성전자", previewPrice: 72_000, previewChangeRate: 1.41 },
    mode: "page",
    onOpenStock: vi.fn(),
    onOpenChart: vi.fn(),
    onCloseChart: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onOpenMenu: vi.fn(),
    onSetSection: vi.fn(),
    onBack: vi.fn(),
    onOpenSearch: vi.fn(),
    ...overrides,
  };
}

function renderStock(props: PhoneScreenProps) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["symbol", "005930"], {
    code: "005930",
    name: "삼성전자",
    market: "kospi",
    kind: "common",
    nxtEnabled: true,
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/?screen=${props.mode === "chart" ? "chart" : "stock"}&code=${props.symbol}`]}>
        <PhoneLiveProvider active={props.active} visible={props.liveActive} resumeCount={0}>
          <PhoneStockScreen {...props} />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  installDomShims();
  usePhoneShellStore.setState({ symbol: "005930", period: "D", lastMinute: "5m" });
  useDrawingSession.getState().setTool(PHONE_STOCK_CELL_ID, null);
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});

resetDomAfterEach();

afterEach(() => {
  useDrawingSession.getState().setTool(PHONE_STOCK_CELL_ID, null);
});

describe("PhoneStockScreen 종목 페이지와 전체 차트 분리", () => {
  it("종목 페이지는 뒤로 버튼 없는 헤더와 전체 차트 버튼, 하단 구획을 렌더링한다", () => {
    const props = makeProps({ mode: "page" });
    renderStock(props);

    const header = screen.getByTestId("phone-stock-header");
    expect(within(header).queryByRole("button", { name: "뒤로" })).toBeNull();
    expect(screen.getByTestId("phone-stock-name").textContent).toBe("삼성전자");
    expect(screen.getByTestId("mock-book-section")).toBeTruthy();
    expect(screen.queryByTestId("phone-full-chart-head")).toBeNull();

    const fullChartBtn = screen.getByTestId("phone-open-full-chart");
    expect(fullChartBtn.textContent).toContain("전체 차트");
    fireEvent.click(fullChartBtn);
    expect(props.onOpenChart).toHaveBeenCalledWith("005930");
  });

  it("전체 차트 모드는 상단 도구 줄 1줄만 보이고 구획을 언마운트하며 메뉴·종목·주기·지표·그리기·닫기를 제어한다", () => {
    const props = makeProps({ mode: "chart" });
    renderStock(props);

    expect(screen.queryByTestId("phone-stock-header")).toBeNull();
    expect(screen.queryByTestId("phone-open-full-chart")).toBeNull();
    expect(screen.queryByTestId("mock-book-section")).toBeNull();

    const head = screen.getByTestId("phone-full-chart-head");
    fireEvent.click(within(head).getByRole("button", { name: "메뉴" }));
    expect(props.onOpenMenu).toHaveBeenCalledTimes(1);

    const symbolBtn = screen.getByTestId("phone-full-chart-symbol");
    expect(symbolBtn.textContent).toContain("삼성전자");
    fireEvent.click(symbolBtn);
    expect(props.onOpenSearch).toHaveBeenCalledTimes(1);

    const periodBtn = screen.getByTestId("phone-full-chart-period");
    expect(periodBtn.textContent).toContain("일");
    fireEvent.click(periodBtn);
    const periodMenu = screen.getByRole("menu", { name: "봉 주기" });
    fireEvent.click(within(periodMenu).getByRole("menuitemradio", { name: "5분" }));
    expect(usePhoneShellStore.getState().period).toBe("5m");
    expect(screen.getByTestId("mock-stock-chart").getAttribute("data-period")).toBe("5m");

    const drawBtn = within(head).getByRole("button", { name: "그리기" });
    expect(drawBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(drawBtn);
    expect(drawBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("mock-stock-chart").getAttribute("data-drawing-editable")).toBe("true");

    fireEvent.click(within(head).getByRole("button", { name: "전체 차트 닫기" }));
    expect(props.onCloseChart).toHaveBeenCalledTimes(1);
  });
});
