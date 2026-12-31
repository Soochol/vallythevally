// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { WhaleFlowPage } from "../../api/generated/WhaleFlowPage";
import type { WhaleSocketEvent } from "../../feed/marketSocket";
import { createWhaleLossGate } from "../../feed/lossGate";
import type { WindowId } from "../../layout/kinds";
import { whaleEventOf, whaleSampleOf, whaleSummaryOf } from "../../test/whaleSummary";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const NO_QUOTE = vi.hoisted(() => ({ quote: undefined, limited: false, stale: false }));

const hoisted = vi.hoisted(() => ({
  emitWhale: null as ((event: WhaleSocketEvent) => void) | null,
  requestedInfoBatches: [] as (readonly string[])[],
  feedLink: null as KiwoomLinkStatus | null,
  flow: { earlierDays: [], stocks: [] } as WhaleFlowPage,
}));

vi.mock("../../stores/realtime", async () => {
  const { WhaleBook } = await import("../../stores/whaleBook");
  const { create } = await import("zustand");
  return {
    useRealtimeStore: create(() => ({ connection: { socket: "closed" as const } })),
    quoteBook: { lease: () => () => {}, subscribe: () => () => {}, get: () => NO_QUOTE },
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

vi.mock("../../api/whales", () => ({
  fetchWhaleFlow: () => Promise.resolve(hoisted.flow),
  fetchWhaleLines: () => new Promise(() => {}),
}));

vi.mock("../../stores/kiwoomLink", () => ({
  useFeedLink: () => hoisted.feedLink,
}));

vi.mock("../../api/queries", () => ({
  symbolInfoQuery: (code: string) => ({ queryKey: ["symbol", code] }),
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
}));

import { resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { useUiStore } from "../../stores/ui";
import { whaleBook } from "../../stores/realtime";
import { KEY_ORDER_HOLD_MS } from "./whaleKeys";
import { WhaleWindow } from "./WhaleWindow";

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  installDomShims();
  whaleBook.clear();
  resetActiveWindow();
  hoisted.requestedInfoBatches = [];
  hoisted.feedLink = null;
  hoisted.flow = { earlierDays: [], stocks: [] };
  useUiStore.getState().setWhaleMinWon(50_000_000);
});

resetDomAfterEach();

const AT = 1_764_205_200;

function renderWindows(...ids: string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      {ids.map((id) => <WhaleWindow key={id} id={id as WindowId} />)}
    </QueryClientProvider>,
  );
}

const emit = (event: WhaleSocketEvent) => act(() => hoisted.emitWhale?.(event));
const rowSymbols = (table = screen.getByTestId("whale-table")) =>
  Array.from(table.querySelectorAll("tbody tr[data-symbol]"), (row) => row.getAttribute("data-symbol"));

const selectedSymbols = () =>
  Array.from(screen.getByTestId("whale-table").querySelectorAll("tbody tr[data-selected]"), (row) => row.getAttribute("data-symbol"));

test("초기 로딩·감시 종목 없음·조건에 맞는 행 없음을 공용 상태 판으로 구분한다", () => {
  renderWindows("whale-states");
  expect(screen.getByRole("status", { name: "고래 체결을 불러오는 중" })).toBeTruthy();

  emit({ type: "whale_snapshot", watchedCount: 0, events: [], summaries: [] });
  expect(screen.getByText("감시 중인 종목이 없습니다")).toBeTruthy();

  emit({ type: "whale_snapshot", watchedCount: 5, events: [], summaries: [] });
  expect(screen.getByText("아직 고래 체결이 없습니다")).toBeTruthy();

  emit({ type: "whale_snapshot", watchedCount: 5, ...whaleSampleOf({ "005930": [{ at: AT, signedWon: 60_000_000 }] }) });
  expect(rowSymbols()).toEqual(["005930"]);

  fireEvent.click(screen.getByRole("radio", { name: "순매도" }));
  expect(screen.getByText("순매도 종목이 없습니다")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "체결" }));
  fireEvent.click(screen.getByRole("button", { name: "고래 기준 금액" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "1억 이상" }));
  expect(screen.getByText("1억 이상 체결이 없습니다")).toBeTruthy();
});

test("종목명을 모르면 코드 대신 줄표를 보이고 행을 누르거나 Enter를 치면 그 종목을 고른다", () => {
  renderWindows("whale-names");
  emit({
    type: "whale_snapshot",
    watchedCount: 5,
    ...whaleSampleOf({ "005930": [{ at: AT, signedWon: 90_000_000 }], "999001": [{ at: AT, signedWon: 60_000_000 }] }),
  });
  const rows = screen.getByTestId("whale-table").querySelectorAll("tbody tr");
  expect(rows[0]!.querySelector(".wh-name")!.textContent).toBe("삼성전자");
  expect(rows[1]!.querySelector(".wh-name")!.textContent).toBe("—");

  fireEvent.click(rows[0]!);
  expect(selectedSymbols()).toEqual(["005930"]);
  fireEvent.keyDown(rows[1]!, { key: "Enter" });
  expect(selectedSymbols()).toEqual(["999001"]);
});

test("방향키를 쓰는 동안 순서를 잡아 두고 마지막 키에서 3초가 지나면 다시 세운다", () => {
  vi.useFakeTimers();
  renderWindows("whale-key-hold");
  const samsung = [{ at: AT, signedWon: 60_000_000 }];
  emit({
    type: "whale_snapshot",
    watchedCount: 5,
    ...whaleSampleOf({ "000660": [{ at: AT, signedWon: 300_000_000 }], "035420": [{ at: AT, signedWon: 100_000_000 }], "005930": samsung }),
  });
  act(() => touchWindow("whale-key-hold" as WindowId));

  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(selectedSymbols()).toEqual(["000660"]);
  const trade = { at: AT + 1, signedWon: 900_000_000 };
  samsung.push(trade);
  emit({ type: "whale_tick", watchedCount: 5, event: whaleEventOf(10, "005930", trade), summary: whaleSummaryOf("005930", samsung) });
  act(() => vi.advanceTimersByTime(KEY_ORDER_HOLD_MS - 100));
  expect(rowSymbols()).toEqual(["000660", "035420", "005930"]);

  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(selectedSymbols()).toEqual(["035420"]);
  expect(document.activeElement?.getAttribute("data-symbol")).toBe("035420");
  act(() => vi.advanceTimersByTime(KEY_ORDER_HOLD_MS - 100));
  expect(rowSymbols()).toEqual(["000660", "035420", "005930"]);
  act(() => vi.advanceTimersByTime(100));
  expect(rowSymbols()).toEqual(["005930", "000660", "035420"]);
  expect(selectedSymbols()).toEqual(["035420"]);
});

test("기준 금액은 열린 모든 고래 창에 함께 적용된다", () => {
  renderWindows("whale-1", "whale-2");
  emit({
    type: "whale_snapshot",
    watchedCount: 5,
    ...whaleSampleOf({ "005930": [{ at: AT, signedWon: 60_000_000 }], "000660": [{ at: AT, signedWon: 300_000_000 }] }),
  });
  expect(screen.getAllByTestId("whale-table").map(rowSymbols)).toEqual([["000660", "005930"], ["000660", "005930"]]);

  fireEvent.click(screen.getAllByRole("button", { name: "고래 기준 금액" })[0]!);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "3억 이상" }));
  expect(screen.getAllByTestId("whale-table").map(rowSymbols)).toEqual([["000660"], ["000660"]]);
});

test("마우스를 올린 동안만 순서를 잡아 두고 터치는 순서를 잡지 않는다", () => {
  vi.useFakeTimers();
  renderWindows("whale-hold");
  const hynix = [{ at: AT, signedWon: 100_000_000 }];
  const samsung = [{ at: AT, signedWon: 60_000_000 }];
  emit({ type: "whale_snapshot", watchedCount: 5, ...whaleSampleOf({ "000660": hynix, "005930": samsung }) });
  const buyMore = (id: number, symbol: string, trades: { at: number; signedWon: number }[], signedWon: number) => {
    const trade = { at: AT + id, signedWon };
    trades.push(trade);
    emit({ type: "whale_tick", watchedCount: 5, event: whaleEventOf(id, symbol, trade), summary: whaleSummaryOf(symbol, trades) });
    act(() => vi.advanceTimersByTime(32));
  };
  const body = screen.getByTestId("whale-table").querySelector("tbody")!;

  fireEvent.pointerEnter(body, { pointerType: "mouse" });
  buyMore(10, "005930", samsung, 200_000_000);
  expect(rowSymbols()).toEqual(["000660", "005930"]);
  expect(body.querySelector('tr[data-symbol="005930"] [data-testid="whale-net"]')!.textContent).toBe("+2.6억");
  fireEvent.pointerLeave(body, { pointerType: "mouse" });
  expect(rowSymbols()).toEqual(["005930", "000660"]);

  fireEvent.pointerEnter(body, { pointerType: "touch" });
  buyMore(11, "000660", hynix, 500_000_000);
  expect(rowSymbols()).toEqual(["000660", "005930"]);
});

test("공용·복원 데이터가 있으면 개인 키움 미연결 상태에서도 고래 표를 가리지 않는다", () => {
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
  renderWindows("whale-nokey");

  emit({ type: "whale_snapshot", watchedCount: 1_900, ...whaleSampleOf({ "005930": [{ at: AT, signedWon: 156_800_000 }] }) });

  expect(screen.getByTestId("whale-table").querySelectorAll("tbody tr")).toHaveLength(1);
});

test("기간을 고르면 최근에 산 순서로 서고 이어진 종목만 남길 수 있다", async () => {
  hoisted.flow = {
    earlierDays: ["2025-11-25", "2025-11-26"],
    stocks: [
      { symbol: "000660", earlierNetWon: [10_000_000, 90_000_000], hourNetWon: 20_000_000, tenMinutesNetWon: -70_000_000 },
      { symbol: "005930", earlierNetWon: [-10_000_000, 90_000_000], hourNetWon: 50_000_000, tenMinutesNetWon: 0 },
      { symbol: "035420", earlierNetWon: [0, 0], hourNetWon: 80_000_000, tenMinutesNetWon: 60_000_000 },
    ],
  };
  renderWindows("whale-period");
  emit({
    type: "whale_snapshot",
    watchedCount: 5,
    ...whaleSampleOf({ "000660": [{ at: AT, signedWon: 300_000_000 }], "005930": [{ at: AT, signedWon: 200_000_000 }], "035420": [{ at: AT, signedWon: -90_000_000 }] }),
  });
  const notes = () => screen.getAllByTestId("whale-note").map((note) => note.textContent);
  await vi.waitFor(() => expect(notes()).toEqual(["3일째", "1건"]));

  fireEvent.click(screen.getByRole("radio", { name: "1시간" }));
  expect(rowSymbols()).toEqual(["035420", "005930", "000660"]);
  expect(notes()).toEqual(["하루 −9,000만", "하루 +2.0억", "하루 +3.0억"]);
  expect(screen.getAllByTestId("whale-note")[0]!.title).toBe("하루로는 순매도인데 최근에는 반대입니다");

  fireEvent.click(screen.getByRole("button", { name: "이어진 종목" }));
  expect(rowSymbols()).toEqual(["000660"]);
  fireEvent.click(screen.getByRole("radio", { name: "순매도" }));
  expect(screen.getByText("3일 이상 이어진 종목이 없습니다")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "체결" }));
  expect(screen.queryByRole("radio", { name: "1시간" })).toBeNull();
});

test("종목이 500개여도 화면에 보이는 종목의 이름만 조회한다", () => {
  renderWindows("whale-fetch-scope");
  const trades = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [String(100_000 + index), [{ at: AT, signedWon: 60_000_000 + index }]]));
  emit({ type: "whale_snapshot", watchedCount: 1_900, ...whaleSampleOf(trades) });
  const requested = hoisted.requestedInfoBatches.at(-1)!;
  expect(requested.length).toBeLessThan(60);
  expect(requested).toEqual(rowSymbols());
});

test("가용성 4종(signed_out·no_source·ready 빈 요약·interrupted 행 유지)에서 Skeleton 대신 정해진 문구와 배지를 보인다", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  renderWindows("whale-availability");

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

  act(() => {
    hoisted.emitWhale?.({
      type: "whale_snapshot",
      watchedCount: 2_731,
      events: [
        { id: 1, at: 1_764_205_210, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      ],
      summaries: [whaleSummaryOf("005930", [{ at: AT, signedWon: 156_000_000 }])],
    });
  });
  expect(screen.queryByTestId("whale-status-badge")).toBeNull();
  expect(screen.getByTestId("whale-table").querySelectorAll("tbody tr")).toHaveLength(1);

  act(() => {
    hoisted.emitWhale?.({ type: "whale_unavailable", reason: "interrupted" });
  });
  expect(screen.queryByRole("status", { name: "고래 체결을 불러오는 중" })).toBeNull();
  expect(screen.getByTestId("whale-status-badge").textContent).toContain("자료 끊김");
  expect(screen.getByTestId("whale-table").querySelectorAll("tbody tr")).toHaveLength(1);

  act(() => {
    hoisted.emitWhale?.({ type: "whale_restored" });
  });
  expect(screen.queryByTestId("whale-status-badge")).toBeNull();
  expect(screen.getByTestId("whale-table").querySelectorAll("tbody tr")).toHaveLength(1);
});

test("장 마감 뒤 수집이 쉬는 동안에는 자료 끊김 배지를 보이지 않는다", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-09T21:15:00+09:00"));
  renderWindows("whale-off-hours");
  const loss = createWhaleLossGate((event) => hoisted.emitWhale?.(event));
  act(() => {
    loss.receive({ type: "whale_snapshot", watchedCount: 2_731, events: [], summaries: [] });
    loss.receive({ type: "whale_unavailable", reason: "interrupted" });
  });
  expect(screen.queryByTestId("whale-status-badge")).toBeNull();
  loss.dispose();
});
