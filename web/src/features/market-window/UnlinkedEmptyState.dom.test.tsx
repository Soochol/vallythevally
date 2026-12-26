// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { activeWindowId, resetActiveWindow } from "../../stores/activeWindow";
import { DEFAULT_LAYOUT, linkedWindowSymbol, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { UnlinkedEmptyState } from "./MarketWindowGate";

function mount(queryClient: QueryClient, id = windowId("order")) {
  return render(
    <QueryClientProvider client={queryClient}>
      <UnlinkedEmptyState id={id} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetActiveWindow();
  useSelectionStore.setState({ activeCell: windowId("cell-0"), dialog: null });
  useLayoutStore.getState().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: windowId("order"), link: "b", kind: "order", venue: "krx" },
    ],
  });
});

afterEach(() => {
  cleanup();
});

test("연동 종목이 없는 창에서 종목 검색과 활성 차트 종목 가져오기로 바로 복구할 수 있다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["symbol", "005930"], { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock" });
  mount(qc);

  expect(screen.getByText("연동된 종목이 없습니다")).toBeTruthy();
  expect(screen.getByText("그룹 2에 연결된 종목이 없습니다.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "종목 검색" }));
  expect(activeWindowId()).toBe("order");
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "search", purpose: "open" });

  fireEvent.click(screen.getByRole("button", { name: "활성 차트 종목 가져오기 (삼성전자)" }));
  expect(useLayoutStore.getState().groupSymbols.b).toBe("005930");
  expect(linkedWindowSymbol(useLayoutStore.getState().layout, windowId("order"), windowId("cell-0"), useLayoutStore.getState().groupSymbols)).toBe("005930");
});

test("활성 차트가 지수이면 활성 차트 종목 가져오기 버튼을 숨긴다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useLayoutStore.getState().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "IDX:001", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: windowId("order"), link: "b", kind: "order", venue: "krx" },
    ],
  });
  mount(qc);

  expect(screen.getByRole("button", { name: "종목 검색" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /활성 차트 종목 가져오기/ })).toBeNull();
});
