// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { WhaleSocketEvent } from "../../feed/marketSocket";
import { createWhaleLossGate } from "../../feed/lossGate";
import type { WindowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const hoisted = vi.hoisted(() => ({
  emitWhale: null as ((event: WhaleSocketEvent) => void) | null,
  openResult: vi.fn(),
  requestedInfoBatches: [] as (readonly string[])[],
  feedLink: null as KiwoomLinkStatus | null,
  searchData: undefined as { q: string; rows: { code: string; name: string }[] } | undefined,
}));

vi.mock("../../stores/realtime", async () => {
  const { WhaleBook } = await import("../../stores/whaleBook");
  const { create } = await import("zustand");
  return {
    useRealtimeStore: create(() => ({ connection: { socket: "closed" as const } })),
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

vi.mock("../../stores/kiwoomLink", () => ({
  useFeedLink: () => hoisted.feedLink,
}));

vi.mock("../screener/resultActions", () => ({
  dropPendingOpen: () => {},
  openResult: (...args: unknown[]) => hoisted.openResult(...args),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfos: (codes: readonly string[]) => {
    hoisted.requestedInfoBatches.push(codes);
    const names: Record<string, string> = {
      "005930": "삼성전자",
      "000660": "SK하이닉스",
    };
    return codes
      .filter((code) => code in names)
      .map((code) => ({ code, name: names[code]! }));
  },
  useSymbolSearch: () => ({ data: hoisted.searchData }),
}));

import { whaleBook } from "../../stores/realtime";
import { WhaleWindow } from "./WhaleWindow";

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  installDomShims();
  whaleBook.clear();
  hoisted.openResult.mockReset();
  hoisted.requestedInfoBatches = [];
  hoisted.feedLink = null;
  hoisted.searchData = undefined;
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
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_210 },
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
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_210 },
      ],
    });
  });

  fireEvent.click(screen.getByRole("radio", { name: "매도" }));
  expect(screen.getByText("조건에 맞는 체결이 없습니다")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "필터 지우기" }));
  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);
});

test("단일 표는 종목명만 표시하고 미로딩 종목은 6자리 코드 대신 폴백을 보이며 1천 프리셋·당일 전량 누적·정렬 집약·종목 필터·호버 툴팁을 제공한다", () => {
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
        { symbol: "005930", buyCount: 12, sellCount: 5, buyWon: 2_450_000_000, sellWon: 910_000_000, netWon: 1_540_000_000, maxBuyWon: 250_000_000, maxSellWon: 180_000_000, lastPrice: 78_400, lastAt: 1_764_205_240 },
        { symbol: "000660", buyCount: 15, sellCount: 3, buyWon: 3_620_000_000, sellWon: 520_000_000, netWon: 3_100_000_000, maxBuyWon: 300_000_000, maxSellWon: 200_000_000, lastPrice: 198_500, lastAt: 1_764_205_230 },
        { symbol: "999001", buyCount: 1, sellCount: 0, buyWon: 14_400_000, sellWon: 0, netWon: 14_400_000, maxBuyWon: 14_400_000, maxSellWon: 0, lastPrice: 12_000, lastAt: 1_764_205_210 },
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
  expect(allRows[3]!.querySelectorAll("td")[1]!.textContent).toBe("—");
  expect(allRows[3]!.querySelectorAll("td")[1]!.textContent).not.toContain("999001");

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
  expect(screen.getByTestId("whale-sort-latest").closest("th")?.getAttribute("aria-sort")).toBe("descending");
  expect(screen.getByTestId("whale-sort-net").closest("th")?.getAttribute("aria-sort")).toBe("none");

  fireEvent.click(screen.getByTestId("whale-focus-chip"));
  expect(screen.queryByTestId("whale-focus-chip")).toBeNull();
  expect(table.querySelectorAll("tbody tr")).toHaveLength(2);

  fireEvent.click(screen.getByTestId("whale-sort-total"));
  expect(screen.getByTestId("whale-sort-total").closest("th")?.getAttribute("aria-sort")).toBe("descending");

  const hynixRow = table.querySelector('tbody tr[data-symbol="000660"]')!;
  fireEvent.click(hynixRow);
  expect(hoisted.openResult).toHaveBeenCalledTimes(1);

  const hynixCum = hynixRow.querySelector('[data-testid="whale-cum-cell"]')!;
  fireEvent.mouseEnter(hynixCum);
  const tooltip = screen.getByTestId("whale-summary-tooltip");
  expect(tooltip.textContent).toContain("SK하이닉스");
  expect(tooltip.textContent).toContain("000660");
  expect(tooltip.textContent).toContain("36.2억 (15회)");
  expect(tooltip.textContent).toContain("5.2억 (3회)");
  expect(tooltip.textContent).toContain("+31.0억");
  fireEvent.mouseLeave(hynixCum);
  expect(screen.queryByTestId("whale-summary-tooltip")).toBeNull();
});

test("수집기·복원 데이터가 있으면 개인 키움 미연결 상태에서도 고래 표를 가리지 않는다", () => {
  hoisted.feedLink = {
    environment: "real",
    keySource: "none",
    appKeyTail: null,
    credentialId: null,
    state: "noKey",
    problem: null,
    message: "키움 키가 없습니다",
    retryAt: null,
    needsAcknowledgement: false,
    step: null,
    tokenExpiresAt: null,
    realtimeRegistered: null,
    symbolCount: null,
    registeredIp: null,
    atStart: null,
  };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-nokey" as WindowId} />
    </QueryClientProvider>,
  );

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 1900,
      events: [
        { id: 1, at: 1_764_205_240, symbol: "005930", side: "buy", price: 78_400, quantity: 2_000, amountWon: 156_800_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_800_000, sellWon: 0, netWon: 156_800_000, maxBuyWon: 156_800_000, maxSellWon: 0, lastPrice: 78_400, lastAt: 1_764_205_240 },
      ],
    });
  });

  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);
});

test("필터 전 500종목이 들어와도 화면에 보이는 종목만 useSymbolInfos로 조회하고 직접 최소 금액 비움 시 프리셋으로 복귀한다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-fetch-scope" as WindowId} />
    </QueryClientProvider>,
  );

  const manyEvents = Array.from({ length: 500 }, (_, idx) => ({
    id: idx + 1,
    at: 1_764_205_000 + idx,
    symbol: String(100_000 + idx).padStart(6, "0"),
    side: "buy" as const,
    price: 15_000,
    quantity: 1_000,
    amountWon: 15_000_000,
  }));
  manyEvents.unshift({
    id: 999,
    at: 1_764_206_000,
    symbol: "005930",
    side: "buy",
    price: 78_000,
    quantity: 3_000,
    amountWon: 234_000_000,
  });

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 1900,
      events: manyEvents,
      summaries: [],
    });
  });

  const lastRequested = hoisted.requestedInfoBatches.at(-1) ?? [];
  expect(lastRequested).toEqual(["005930"]);

  const customInput = screen.getByTestId("whale-custom-min");
  fireEvent.change(customInput, { target: { value: "3억" } });
  expect(screen.queryByTestId("whale-stream-table")).toBeNull();
  expect(screen.getByText("조건에 맞는 체결이 없습니다")).toBeTruthy();

  fireEvent.change(customInput, { target: { value: "" } });
  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);
  expect(screen.getByRole("radio", { name: "1억" }).getAttribute("aria-checked")).toBe("true");
});

test("비우기 뒤 서버 재시작으로 event id가 1부터 다시 시작해도 더 늦은 시각 체결은 정상 표시된다", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-clear-restart" as WindowId} />
    </QueryClientProvider>,
  );

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 100,
      events: [
        { id: 500, at: 1_764_205_200, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_200 },
      ],
    });
  });

  fireEvent.click(screen.getByTestId("whale-clear"));
  expect(screen.queryByTestId("whale-stream-table")).toBeNull();

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 100,
      events: [
        { id: 1, at: 1_764_205_210, symbol: "000660", side: "sell", price: 200_000, quantity: 1_000, amountWon: 200_000_000 },
        { id: 900, at: 1_764_205_100, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      ],
      summaries: [],
    });
  });

  const rows = screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.getAttribute("data-symbol")).toBe("000660");
});

test("비우기 직전 동시각 체결은 세션 내 후속 whale_snapshot으로 부활하지 않는다", () => {
  vi.useFakeTimers();
  try {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <WhaleWindow id={"whale-clear-same-session" as WindowId} />
      </QueryClientProvider>,
    );

    const eventAtCutoff = { id: 500, at: 1_764_205_200, symbol: "005930", side: "buy" as const, price: 78_000, quantity: 2_000, amountWon: 156_000_000 };
    const summary = { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_200 };

    act(() => {
      hoisted.emitWhale?.({ type: "whale_snapshot", watchedCount: 100, events: [eventAtCutoff], summaries: [summary] });
    });
    fireEvent.click(screen.getByTestId("whale-clear"));
    expect(screen.queryByTestId("whale-stream-table")).toBeNull();

    act(() => {
      hoisted.emitWhale?.({ type: "whale_snapshot", watchedCount: 120, events: [eventAtCutoff], summaries: [summary] });
    });
    expect(screen.queryByTestId("whale-stream-table")).toBeNull();

    act(() => {
      hoisted.emitWhale?.({
        type: "whale_tick",
        watchedCount: 120,
        event: { id: 501, at: 1_764_205_200, symbol: "000660", side: "sell", price: 200_000, quantity: 1_000, amountWon: 200_000_000 },
        summary: { symbol: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 200_000_000, netWon: -200_000_000, maxBuyWon: 0, maxSellWon: 200_000_000, lastPrice: 200_000, lastAt: 1_764_205_200 },
      });
      vi.advanceTimersByTime(32);
    });
    const rows = screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute("data-symbol")).toBe("000660");
  } finally {
    vi.useRealTimers();
  }
});

test("useSymbolSearch가 이전 검색어 결과를 유지하는 동안 새 검색어 필터에 구 결과가 섞이지 않는다", () => {
  hoisted.searchData = { q: "삼성", rows: [{ code: "005930", name: "삼성전자" }] };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-stale-search" as WindowId} />
    </QueryClientProvider>,
  );

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 100,
      events: [
        { id: 2, at: 1_764_205_220, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
        { id: 1, at: 1_764_205_210, symbol: "000660", side: "buy", price: 200_000, quantity: 1_000, amountWon: 200_000_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_220 },
        { symbol: "000660", buyCount: 1, sellCount: 0, buyWon: 200_000_000, sellWon: 0, netWon: 200_000_000, maxBuyWon: 200_000_000, maxSellWon: 0, lastPrice: 200_000, lastAt: 1_764_205_210 },
      ],
    });
  });

  const searchInput = screen.getByTestId("whale-search");
  fireEvent.change(searchInput, { target: { value: "하이닉스" } });
  const rows = screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr");
  expect(Array.from(rows, (r) => r.getAttribute("data-symbol"))).toEqual(["000660"]);
});

test("가용성 4종(signed_out·no_source·ready 빈 요약·interrupted 행 유지)에서 Skeleton 대신 정해진 문구와 배지를 보인다", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-availability" as WindowId} />
    </QueryClientProvider>,
  );

  act(() => {
    hoisted.emitWhale?.({ type: "whale_unavailable", reason: "signed_out" });
  });
  expect(screen.queryByRole("status", { name: "고래 체결을 불러오는 중" })).toBeNull();
  expect(screen.getByText("로그인하면 고래 체결을 볼 수 있습니다")).toBeTruthy();

  act(() => {
    hoisted.emitWhale?.({ type: "whale_unavailable", reason: "no_source" });
  });
  expect(screen.queryByRole("status", { name: "고래 체결을 불러오는 중" })).toBeNull();
  expect(screen.getByText("고래 체결 원천이 연결되지 않았습니다")).toBeTruthy();

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 2_731,
      events: [],
      summaries: [],
    });
  });
  expect(screen.queryByRole("status", { name: "고래 체결을 불러오는 중" })).toBeNull();
  expect(screen.getByText("아직 고래 체결이 없습니다")).toBeTruthy();
  expect(screen.getByTestId("whale-watched-count").textContent).toContain("2,731");

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 2_731,
      events: [
        { id: 1, at: 1_764_205_210, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      ],
      summaries: [
        { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_210 },
      ],
    });
  });
  expect(screen.queryByTestId("whale-status-badge")).toBeNull();
  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);

  act(() => {
    hoisted.emitWhale?.({ type: "whale_unavailable", reason: "interrupted" });
  });
  expect(screen.queryByRole("status", { name: "고래 체결을 불러오는 중" })).toBeNull();
  expect(screen.getByTestId("whale-status-badge").textContent).toContain("수집 끊김");
  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);

  act(() => {
    hoisted.emitWhale?.({ type: "whale_restored" });
  });
  expect(screen.queryByTestId("whale-status-badge")).toBeNull();
  expect(screen.getByTestId("whale-stream-table").querySelectorAll("tbody tr")).toHaveLength(1);
});

test("장 마감 뒤 수집이 쉬는 동안에는 수집 끊김 배지를 보이지 않는다", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-09T21:15:00+09:00"));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WhaleWindow id={"whale-off-hours" as WindowId} />
    </QueryClientProvider>,
  );
  const loss = createWhaleLossGate((event) => hoisted.emitWhale?.(event));
  act(() => {
    loss.receive({ type: "whale_snapshot", watchedCount: 2_731, events: [], summaries: [] });
    loss.receive({ type: "whale_unavailable", reason: "interrupted" });
  });
  expect(screen.queryByTestId("whale-status-badge")).toBeNull();
  loss.dispose();
  expect(screen.getByTestId("whale-watched-count").textContent).toContain("2,731");
});
