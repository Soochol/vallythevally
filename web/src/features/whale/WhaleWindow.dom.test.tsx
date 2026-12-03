// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { WhaleSocketEvent } from "../../api/socket";
import type { WindowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const hoisted = vi.hoisted(() => ({
  emitWhale: null as ((event: WhaleSocketEvent) => void) | null,
  openResult: vi.fn(),
}));

vi.mock("../../stores/realtime", async () => {
  const { WhaleBook } = await import("../../stores/whaleBook");
  return {
    whaleBook: new WhaleBook({
      subscribeWhales: (cb) => {
        hoisted.emitWhale = cb;
        return () => {
          hoisted.emitWhale = null;
        };
      },
    }),
  };
});

vi.mock("../screener/resultActions", () => ({
  dropPendingOpen: () => {},
  openResult: (...args: unknown[]) => hoisted.openResult(...args),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfos: (codes: readonly string[]) => {
    const names: Record<string, string> = {
      "005930": "삼성전자",
      "000660": "SK하이닉스",
    };
    return codes
      .filter((code) => code in names)
      .map((code) => ({ code, name: names[code]! }));
  },
}));

import { whaleBook } from "../../stores/realtime";
import { WhaleWindow } from "./WhaleWindow";

beforeEach(() => {
  installDomShims();
  whaleBook.clear();
  hoisted.openResult.mockReset();
});

resetDomAfterEach();

test("고래 창 하나를 비워도 다른 고래 창의 목록은 유지된다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-1" as WindowId} />
      <WhaleWindow id={"whale-2" as WindowId} />
    </QueryClientProvider>,
  );

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 5,
      events: [
        { id: 10, at: 1_764_205_210, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, lastPrice: 78_000, lastAt: 1_764_205_210 },
      ],
    });
  });

  const windows = screen.getAllByTestId("whale-window");
  expect(windows[0]!.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(windows[1]!.querySelectorAll("tbody tr")).toHaveLength(1);

  fireEvent.click(screen.getAllByTestId("whale-clear")[0]!);

  expect(windows[0]!.querySelectorAll("tbody tr")).toHaveLength(0);
  expect(windows[1]!.querySelectorAll("tbody tr")).toHaveLength(1);
});

test("초기 로딩·감시 종목 없음·필터 결과 없음 세 상태를 공용 상태 판으로 구분한다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-states" as WindowId} />
    </QueryClientProvider>,
  );

  expect(screen.getByRole("status", { name: "고래 체결을 불러오는 중" })).toBeTruthy();

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 0,
      events: [],
      summaries: [],
    });
  });
  expect(screen.getByText("감시 중인 종목이 없습니다")).toBeTruthy();

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 5,
      events: [
        { id: 1, at: 1_764_205_210, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, lastPrice: 78_000, lastAt: 1_764_205_210 },
      ],
    });
  });

  fireEvent.click(screen.getByRole("radio", { name: "매도" }));
  expect(screen.getByText("조건에 맞는 체결이 없습니다")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "필터 지우기" }));
  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);
});

test("단일 표는 종목명만 표시하고 미로딩 종목만 코드 폴백하며 1천 프리셋·당일 전량 누적·정렬 집약·종목 필터·호버 툴팁을 제공한다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-unified" as WindowId} />
    </QueryClientProvider>,
  );

  expect(screen.queryByRole("radiogroup", { name: "뷰 모드" })).toBeNull();

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 1900,
      events: [
        { id: 4, at: 1_764_205_240, symbol: "005930", side: "buy", price: 78_400, quantity: 2_000, amountWon: 156_800_000 },
        { id: 3, at: 1_764_205_230, symbol: "000660", side: "buy", price: 198_500, quantity: 1_500, amountWon: 297_750_000 },
        { id: 2, at: 1_764_205_220, symbol: "005930", side: "sell", price: 78_200, quantity: 1_500, amountWon: 117_300_000 },
        { id: 1, at: 1_764_205_210, symbol: "999001", side: "buy", price: 12_000, quantity: 1_200, amountWon: 14_400_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 12, sellCount: 5, buyWon: 2_450_000_000, sellWon: 910_000_000, netWon: 1_540_000_000, lastPrice: 78_400, lastAt: 1_764_205_240 },
        { symbol: "000660", buyCount: 15, sellCount: 3, buyWon: 3_620_000_000, sellWon: 520_000_000, netWon: 3_100_000_000, lastPrice: 198_500, lastAt: 1_764_205_230 },
        { symbol: "999001", buyCount: 1, sellCount: 0, buyWon: 14_400_000, sellWon: 0, netWon: 14_400_000, lastPrice: 12_000, lastAt: 1_764_205_210 },
      ],
    });
  });

  const table = screen.getByTestId("whale-stream-table");
  const initialRows = table.querySelectorAll("tbody tr");
  expect(initialRows).toHaveLength(3);

  const firstStockCell = initialRows[0]!.querySelectorAll("td")[1]!;
  expect(firstStockCell.textContent).toBe("삼성전자");
  expect(firstStockCell.textContent).not.toContain("005930");

  const firstCumCell = initialRows[0]!.querySelector('[data-testid="whale-cum-cell"]')!;
  expect(firstCumCell.textContent).toContain("+15.4억");
  expect(firstCumCell.querySelector(".wh-ratio-track")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "1천" }));
  const allRows = table.querySelectorAll("tbody tr");
  expect(allRows).toHaveLength(4);
  expect(allRows[3]!.querySelectorAll("td")[1]!.textContent).toBe("999001");

  fireEvent.click(screen.getByRole("radio", { name: "1억" }));
  fireEvent.click(screen.getByRole("radio", { name: "순매수" }));
  expect(screen.getByTestId("whale-sort-banner")).toBeTruthy();
  const rankedRows = table.querySelectorAll("tbody tr");
  expect(Array.from(rankedRows, (r) => r.getAttribute("data-symbol"))).toEqual(["000660", "005930"]);

  const samsungPin = rankedRows[1]!.querySelector('[data-testid="whale-pin-btn"]')!;
  fireEvent.click(samsungPin);
  expect(hoisted.openResult).not.toHaveBeenCalled();
  expect(screen.getByTestId("whale-focus-chip").textContent).toContain("삼성전자");
  expect(screen.queryByTestId("whale-sort-banner")).toBeNull();
  expect(table.querySelectorAll("tbody tr")).toHaveLength(2);

  fireEvent.click(screen.getByTestId("whale-focus-chip"));
  expect(screen.queryByTestId("whale-focus-chip")).toBeNull();
  expect(table.querySelectorAll("tbody tr")).toHaveLength(2);

  const hynixRow = table.querySelector('tbody tr[data-symbol="000660"]')!;
  fireEvent.click(hynixRow);
  expect(hoisted.openResult).toHaveBeenCalledTimes(1);

  const hynixCum = hynixRow.querySelector('[data-testid="whale-cum-cell"]')!;
  fireEvent.mouseEnter(hynixCum);
  const tooltip = screen.getByTestId("whale-summary-tooltip");
  expect(tooltip.textContent).toContain("SK하이닉스");
  expect(tooltip.textContent).toContain("000660");
  expect(tooltip.textContent).toContain("36.2억 (15회)");
  expect(tooltip.textContent).toContain("5.20억 (3회)");
  expect(tooltip.textContent).toContain("+31.0억");
  fireEvent.mouseLeave(hynixCum);
  expect(screen.queryByTestId("whale-summary-tooltip")).toBeNull();
});
