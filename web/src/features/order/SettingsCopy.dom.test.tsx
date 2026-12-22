// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { DEFAULT_TAPE_MATRIX_SHOW } from "../../layout/windows/tapeMatrixConfig";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { BookSettingsPopover } from "../book/BookSettingsPopover";
import { ChartSettingsSections } from "../chart-settings/ChartSettingsDialog";
import { IndexIntradaySettingsPopover } from "../index-intraday/IndexIntradaySettingsPopover";
import { AXIS_LOCKED } from "../indicator-dialog/compareForm";
import { TapeMatrixToolbar } from "../tape-matrix/TapeMatrixToolbar";
import { TradesSettingsPopover } from "../trades/TradesSettingsPopover";
import { OrderSettingsPopover } from "./OrderSettingsPopover";
import { MOCK_KRX_ONLY_TEXT } from "./statusText";

beforeEach(() => {
  installDomShims();
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});

resetDomAfterEach();

describe("창·차트 설정 팝오버 중복 문구 제거와 조건부 안내 유지", () => {
  test("호가주문 설정은 중복 곁글·설명·행 title을 없애며 단위·모의·기기 전용 문구는 유지한다", () => {
    const previousVibrate = navigator.vibrate;
    Object.defineProperty(navigator, "vibrate", { value: () => true, configurable: true });
    try {
      render(
        <OrderSettingsPopover
          settings={DEFAULT_ORDER_SETTINGS}
          venue="krx"
          routes={["combined", "krx", "nxt"]}
          mock
          nxtNotTraded={false}
          onChange={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId("order-settings-button"));
      const pop = screen.getByTestId("order-settings");

      for (const removed of [
        "모든 호가주문창",
        "10호가창에도 적용",
        "매도·매수 10단씩 채웁니다",
        "보유 종목일 때 보입니다",
      ]) {
        expect(pop.textContent).not.toContain(removed);
      }

      for (const row of pop.querySelectorAll<HTMLElement>(".pop-row")) {
        expect(row.getAttribute("title")).toBeNull();
      }

      expect(pop.textContent).toContain("금액 프리셋 (만원)");
      expect(pop.textContent).toContain("이 기기에만 적용");
      expect(within(pop).getByTestId("order-route-note").textContent).toBe(MOCK_KRX_ONLY_TEXT);
    } finally {
      Object.defineProperty(navigator, "vibrate", { value: previousVibrate, configurable: true });
    }
  });

  test("10호가·체결·호가 미니 그리드·지수 당일 설정 팝오버 4종도 중복 문구가 없다", () => {
    const book = render(<BookSettingsPopover settings={DEFAULT_ORDER_SETTINGS} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("book-settings-button"));
    const bookPop = screen.getByTestId("book-settings");
    expect(bookPop.textContent).not.toContain("호가주문창에도 적용");
    expect(bookPop.textContent).not.toContain("매도·매수 10단씩 채웁니다");
    book.unmount();

    const trades = render(<TradesSettingsPopover />);
    fireEvent.click(screen.getByTestId("trades-settings-button"));
    const tradesPop = screen.getByTestId("trades-settings");
    expect(tradesPop.textContent).not.toContain("바꾸면 바로 적용");
    expect(tradesPop.textContent).not.toContain("모든 체결창");
    expect(tradesPop.textContent).not.toContain("10호가·호가주문·체결창");
    expect(tradesPop.textContent).not.toContain("미리보기:");
    trades.unmount();

    const matrix = render(
      <TapeMatrixToolbar
        grid={{ cols: 2, rows: 2, cells: [null, null, null, null] }}
        show={DEFAULT_TAPE_MATRIX_SHOW}
        hiddenSymbols={0}
        filledCells={0}
        body={{ width: 600, height: 400 }}
        metrics={{ gridPadX: 8, gridPadY: 8, gridGap: 8, cardHeadHeight: 28, cardFootHeight: 22 }}
        onResize={vi.fn()}
        onRevealHidden={vi.fn()}
        onToggleShow={vi.fn()}
        onClearAll={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("tape-settings-btn"));
    expect(screen.getByTestId("tape-settings-popover")).toBeTruthy();
    matrix.unmount();

    const anchor = { current: document.createElement("button") };
    const idx = render(<IndexIntradaySettingsPopover windowId={DEFAULT_LAYOUT.windows[0]!.id} anchor={anchor} />);
    const idxPop = screen.getByRole("dialog", { name: "지수 당일 설정" });
    expect(idxPop.textContent).not.toContain("바꾸면 바로 적용");
    idx.unmount();
  });

  test("차트 설정은 섹션 요약과 자동 봉 수 설명을 없애고 기준가·비교 종목 축 잠금 안내는 유지한다", () => {
    const cellId = DEFAULT_LAYOUT.windows[0]!.id;
    useLayoutStore.getState().setPeriod(cellId, "1m");
    useLayoutStore.getState().addCompare(cellId, "000660");
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <ChartSettingsSections cellId={cellId} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("기준가: 전 거래일 KRX 정규장 종가(15:30)")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "축 · 눈금" }));
    expect(screen.getByText(AXIS_LOCKED)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "시간" }));
    expect(screen.queryByText("자동: 분봉은 봉 간격 3px 이상, 왼쪽 끝은 장 시작에 맞춤")).toBeNull();
  });
});
