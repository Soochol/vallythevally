// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { WhaleSocketEvent } from "../../api/socket";
import type { WindowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const hoisted = vi.hoisted(() => ({
  emitWhale: null as ((event: WhaleSocketEvent) => void) | null,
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

vi.mock("../../api/queries", () => ({
  useSymbolInfos: (codes: readonly string[]) => codes.map((code) => ({ code, name: code === "005930" ? "삼성전자" : code })),
}));

import { whaleBook } from "../../stores/realtime";
import { WhaleWindow } from "./WhaleWindow";

beforeEach(() => {
  installDomShims();
  whaleBook.clear();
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
