// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDrawingSession } from "../../stores/drawingSession";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneLiveProvider, type PhoneScreenProps, usePhoneShellStore } from "../phone-shell";
import { PHONE_STOCK_CELL_ID } from "./PhoneStockChart";
import PhoneStockScreen from "./screen";

vi.mock("./PhoneStockChart", () => ({
  PHONE_STOCK_CELL_ID: "phone-stock-chart",
  PhoneStockChart: ({
    symbol,
    period,
    active,
    liveActive,
    drawingEditable,
  }: {
    symbol: string;
    period: string;
    active: boolean;
    liveActive: boolean;
    drawingEditable: boolean;
  }) => (
    <div
      data-testid="mock-stock-chart"
      data-symbol={symbol}
      data-period={period}
      data-active={active ? "true" : "false"}
      data-live-active={liveActive ? "true" : "false"}
      data-drawing-editable={drawingEditable ? "true" : "false"}
    />
  ),
}));

vi.mock("./StockBookSection", () => ({
  StockBookSection: ({
    initialShowAllTrades,
    previousClose,
    onBackFromTrades,
    onLivePrice,
  }: {
    initialShowAllTrades?: boolean;
    previousClose?: number | null;
    onBackFromTrades?: () => void;
    onLivePrice?: (price: number, previousClose: number | null) => void;
  }) => (
    <div
      data-testid="mock-book-section"
      data-show-all-trades={initialShowAllTrades ? "true" : "false"}
      data-previous-close={previousClose === null || previousClose === undefined ? "" : String(previousClose)}
    >
      호가 구획
      {onBackFromTrades && (
        <button type="button" data-testid="mock-back-from-trades" onClick={onBackFromTrades}>
          호가로
        </button>
      )}
      {onLivePrice && (
        <button type="button" data-testid="mock-emit-live-price" onClick={() => onLivePrice(73_500, 70_000)}>
          실시간가
        </button>
      )}
    </div>
  ),
}));

vi.mock("./StockFlowSection", () => ({
  StockFlowSection: () => <div data-testid="mock-flow-section">수급 구획</div>,
}));

vi.mock("./StockInfoSection", () => ({
  StockInfoSection: () => <div data-testid="mock-info-section">정보 구획</div>,
}));

function makeProps(overrides: Partial<PhoneScreenProps> = {}): PhoneScreenProps {
  return {
    active: true,
    liveActive: true,
    scrollRef: createRef<HTMLDivElement | null>(),
    symbol: "005930",
    section: "chart",
    stockContext: { previewName: "삼성전자", previewPrice: 72_000, previewChangeRate: 1.41 },
    menuOpen: false,
    onOpenStock: vi.fn(),
    onSelectStockSymbol: vi.fn(),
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
  client.setQueryData(["symbol", "000660"], {
    code: "000660",
    name: "SK하이닉스",
    market: "kospi",
    kind: "common",
    nxtEnabled: true,
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/?screen=stock&code=${props.symbol}&section=${props.section ?? "chart"}`]}>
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

describe("PhoneStockScreen 5탭 하단 바와 단일 행 종목 헤더", () => {
  it("차트 탭은 한 줄 사이트 헤더, 범례 띠, 차트 하단 도구 줄, 5개 하단 탭을 렌더링한다", () => {
    const props = makeProps({ section: "chart" });
    renderStock(props);

    const header = screen.getByTestId("phone-stock-header");
    expect(within(header).getByTestId("phone-site-header")).toBeTruthy();
    expect(within(header).queryByRole("button", { name: "뒤로" })).toBeNull();
    expect(screen.getByTestId("phone-stock-name").textContent).toBe("삼성전자");
    expect(screen.getByTestId("phone-stock-star")).toBeTruthy();
    expect(screen.getByTestId("phone-stock-alert-btn")).toBeTruthy();
    expect(screen.getByTestId("phone-stock-indicator-btn")).toBeTruthy();
    expect(screen.getByTestId("phone-chart-legend-bar")).toBeTruthy();
    expect(screen.getByTestId("phone-chart-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("phone-stock-action-bar")).toBeNull();
    expect(screen.queryByTestId("phone-stock-chart-handle")).toBeNull();

    const bottomBar = screen.getByTestId("phone-bottom-bar");
    const tabs = within(bottomBar).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["차트", "호가", "수급", "정보", "의견"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(header).getByTestId("phone-menu-button"));
    expect(props.onOpenMenu).toHaveBeenCalledTimes(1);

    const toolbar = screen.getByTestId("phone-chart-toolbar");
    fireEvent.click(within(toolbar).getByRole("button", { name: "5분" }));
    expect(usePhoneShellStore.getState().period).toBe("5m");
    expect(screen.getByTestId("mock-stock-chart").getAttribute("data-period")).toBe("5m");

    const drawBtn = within(toolbar).getByRole("button", { name: "그리기" });
    expect(drawBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(drawBtn);
    expect(drawBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("mock-stock-chart").getAttribute("data-drawing-editable")).toBe("true");

    fireEvent.click(within(bottomBar).getByRole("tab", { name: "호가" }));
    expect(props.onSetSection).toHaveBeenCalledWith("book");
  });

  it("종목 이름을 누르면 종목 바꾸기 판이 열리고 최근 본 종목 선택과 시세 전환을 처리한다", () => {
    useUiStore.getState().pushRecent("000660");
    useUiStore.getState().pushRecent("005930");
    const props = makeProps({ section: "chart" });
    renderStock(props);

    fireEvent.click(screen.getByTestId("phone-stock-picker"));
    const sheet = screen.getByTestId("phone-symbol-switch-sheet");
    expect(sheet.getAttribute("role")).toBe("dialog");

    const krxBtn = within(sheet).getByRole("button", { name: "KRX" });
    fireEvent.click(krxBtn);
    expect(useUiStore.getState().prefs.venue).toBe("krx");

    const hynixRow = sheet.querySelector<HTMLButtonElement>('[data-recent-symbol="000660"]')!;
    fireEvent.click(hynixRow);
    expect(props.onSelectStockSymbol).toHaveBeenCalledWith("000660");
    expect(screen.queryByTestId("phone-symbol-switch-sheet")).toBeNull();
  });

  it("레거시 section=trades는 호가 탭을 활성화하고 체결 전체 보기를 초기 상태로 열며 호가로 복귀 시 section=book으로 정규화한다", () => {
    const props = makeProps({ section: "trades" });
    renderStock(props);

    const bookTab = within(screen.getByTestId("phone-bottom-bar")).getByRole("tab", { name: "호가" });
    expect(bookTab.getAttribute("aria-selected")).toBe("true");
    expect(bookTab.getAttribute("id")).toBe("phone-stock-tab-tab-book");
    expect(bookTab.getAttribute("aria-controls")).toBe("phone-stock-tab-panel-book");

    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("id")).toBe("phone-stock-tab-panel-book");
    expect(panel.getAttribute("aria-labelledby")).toBe("phone-stock-tab-tab-book");

    expect(screen.getByTestId("mock-book-section").getAttribute("data-show-all-trades")).toBe("true");
    expect(screen.queryByTestId("mock-stock-chart")).toBeNull();
    expect(screen.queryByTestId("phone-stock-alert-btn")).toBeNull();

    fireEvent.click(screen.getByTestId("mock-back-from-trades"));
    expect(props.onSetSection).toHaveBeenCalledWith("book");
  });

  it("차트 탭의 하단 바 탭과 차트 패널이 idPrefix 기반 ARIA 계약으로 연결된다", () => {
    const props = makeProps({ section: "chart" });
    renderStock(props);

    const chartTab = within(screen.getByTestId("phone-bottom-bar")).getByRole("tab", { name: "차트" });
    expect(chartTab.getAttribute("id")).toBe("phone-stock-tab-tab-chart");
    expect(chartTab.getAttribute("aria-controls")).toBe("phone-stock-tab-panel-chart");

    const chartPane = screen.getByTestId("phone-stock-chart-pane");
    expect(chartPane.getAttribute("role")).toBe("tabpanel");
    expect(chartPane.getAttribute("id")).toBe("phone-stock-tab-panel-chart");
    expect(chartPane.getAttribute("aria-labelledby")).toBe("phone-stock-tab-tab-chart");
  });

  it("호가 탭의 실시간 호가 가격이 종목 헤더 가격을 갱신한다", () => {
    const props = makeProps({ section: "book" });
    renderStock(props);

    expect(screen.getByTestId("phone-stock-price").textContent).toBe("72,000");
    fireEvent.click(screen.getByTestId("mock-emit-live-price"));
    expect(screen.getByTestId("phone-stock-price").textContent).toBe("73,500");
    expect(screen.getByTestId("phone-stock-change").textContent).toContain("+5.00%");
  });

  it("종목 바꾸기 시트는 캡처 단계 Escape로 닫히고 이전 포커스를 복원한다", () => {
    const props = makeProps({ section: "chart" });
    renderStock(props);

    const picker = screen.getByTestId("phone-stock-picker");
    picker.focus();
    fireEvent.click(picker);
    expect(screen.getByTestId("phone-symbol-switch-sheet")).toBeTruthy();

    const bubbleSpy = vi.fn();
    window.addEventListener("keydown", bubbleSpy);
    fireEvent.keyDown(window, { key: "Escape" });
    window.removeEventListener("keydown", bubbleSpy);

    expect(screen.queryByTestId("phone-symbol-switch-sheet")).toBeNull();
    expect(bubbleSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(picker);
  });
});
