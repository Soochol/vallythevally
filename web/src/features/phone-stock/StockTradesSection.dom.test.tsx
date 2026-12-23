// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { BookReplayMeta } from "../../api/generated/BookReplayMeta";
import type { BookReplayTradesDay } from "../../api/generated/BookReplayTradesDay";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../api/serverClock";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { attachEngineForTest, installPhoneSurfaceHooks, pointForTest, resetReplayStores, startTickForTest, unpointAllForTest } from "../../test/replayFixtures";
import { resetDomAfterEach } from "../../test/domSetup";
import { encodeHogaSpan } from "../../replay/hogaDecode";
import { ReplayEngine } from "../../replay/replayEngine";
import { buildReplaySession } from "../../replay/replayModel";
import { LandscapeBookStrip } from "./LandscapeBookStrip";
import { StockBookSection } from "./StockBookSection";
import { StockTradesSection } from "./StockTradesSection";

const CODE = "005930" as SymbolCode;
const CELL = windowId("phone-stock-chart");
const unixKst = (isoDate: string, clock: string) => Date.parse(`${isoDate}T${clock}+09:00`) / 1000;
const secAt = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const quietTrades = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ time: `10:29:${String(59 - index).padStart(2, "0")}`, price: 69_900, quantity: 1, exchange: "krx" as const }));

const CONNECTED_LINK: KiwoomLinkStatus = {
  environment: "real",
  state: "connected",
  atStart: "connects",
  keySource: "file",
  appKeyTail: "7Z2D",
  credentialId: null,
  tokenExpiresAt: null,
  message: "연결됨",
  problem: null,
  step: null,
  retryAt: null,
  needsAcknowledgement: false,
  registeredIp: null,
  realtimeRegistered: 1,
  symbolCount: 100,
};

resetDomAfterEach();
installPhoneSurfaceHooks();

afterEach(() => {
  unpointAllForTest();
  resetReplayStores();
  useServerClock.setState({ serverTimeOrigin: null });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useKiwoomLinkStore.setState({ status: null });
  marketSocket.stop();
  vi.restoreAllMocks();
});

test("F37/F42: 복기 모드에서 체결 하이라이트 기준을 minWon으로 넘겨 200건 상한 밖 큰 체결을 복원한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  useUiStore.setState({
    prefs: {
      ...DEFAULT_UI_PREFS,
      bookReplay: true,
      tradeHighlight: { enabled: true, thresholdWon: 10_000_000, sound: false },
    },
  });
  const bar = barInterval(unixKst("2026-11-09", "09:00:00"), "5m");
  pointForTest(CODE, bar, 71_000, CELL);

  const trades: BookReplayTradesDay["trades"] = [
    [secAt(9, 0, 10), 71_500, 200, 1, 1],
    ...Array.from(
      { length: 210 },
      (_, i): BookReplayTradesDay["trades"][number] => [secAt(9, 0, 11) + i, 71_000, 1, 1, 1],
    ),
  ];
  const replayDay: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    nxtEnabled: true,
    gaps: [],
    trades,
  };

  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { days: ["20261109"] } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades-day`) return { body: replayDay };
    if (call.pathname === `/api/symbols/${CODE}/trades`) return { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } };
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByTestId("phone-book-trades")).toBeTruthy();
  });
  expect(screen.queryByText("71,500")).toBeNull();

  const toggle = screen.getByRole("button", { name: "1,000만 이상만" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);

  await waitFor(() => {
    expect(screen.getByText("71,500")).toBeTruthy();
  });
  expect(screen.getByText("1,430만")).toBeTruthy();
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
});

test("F37/F42: 필터 결과가 0건이어도 토글 버튼이 남아 필터를 해제할 수 있다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [
            { time: "10:30:05", price: 70_100, quantity: 2, exchange: "krx" },
            { time: "10:30:02", price: 70_000, quantity: -1, exchange: "krx" },
          ],
          skippedRows: 0,
        },
      };
    }
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByText("70,100")).toBeTruthy();
  });

  const head = screen.getByText("체결가").parentElement!;
  expect(head.classList.contains("ui-colhead")).toBe(true);
  expect(head.getAttribute("data-surface")).toBe("phone");

  const toggle = screen.getByRole("button", { name: "3,000만 이상만" });
  fireEvent.click(toggle);

  expect(screen.getByText("3,000만원 이상 체결이 없습니다")).toBeTruthy();
  const stillMountedToggle = screen.getByRole("button", { name: "3,000만 이상만" });
  expect(stillMountedToggle.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(stillMountedToggle);
  expect(stillMountedToggle.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByText("70,100")).toBeTruthy();
});

test("F38/F39: 날짜 이동 중 tradesLoading 구간에서 이전 행을 유지하고 KRX 체결 복기에 거짓 통합 배지를 보이지 않는다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, bookReplay: true, venue: "krx" } });
  const day1Bar = barInterval(unixKst("2026-11-09", "09:05:00"), "5m");
  pointForTest(CODE, day1Bar, 71_000, CELL);

  const deferred: { resolve: ((value: Response) => void) | null } = { resolve: null };
  const day1Body: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    nxtEnabled: true,
    gaps: [],
    trades: [[secAt(9, 5, 10), 71_200, 50, 1, 1]],
  };

  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { days: ["20261109", "20261110"] } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades-day`) {
      if (call.url.searchParams.get("date") === "20261110") {
        return new Promise<Response>((resolve) => {
          deferred.resolve = resolve;
        });
      }
      return { body: day1Body };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades`) return { body: { symbol: CODE, venue: "krx", trades: [], skippedRows: 0 } };
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByText("71,200")).toBeTruthy();
  });
  expect(screen.queryByTestId("replay-venue")).toBeNull();

  const day2Bar = barInterval(unixKst("2026-11-10", "09:05:00"), "5m");
  act(() => {
    pointForTest(CODE, day2Bar, 72_000, CELL);
  });

  await waitFor(() => {
    expect(screen.getByTestId("replay-strip").textContent).toContain("체결을 불러오는 중입니다");
  });
  expect(screen.getByText("71,200")).toBeTruthy();
  expect(screen.getAllByText(/체결을 불러오는 중입니다/)).toHaveLength(1);

  deferred.resolve?.(
    new Response(
      JSON.stringify({
        symbol: CODE,
        date: "20261110",
        coverage: "collected",
        previousClose: 71_000,
        nxtEnabled: true,
        gaps: [],
        trades: [[secAt(9, 5, 12), 72_300, 30, 1, 1]],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );

  await waitFor(() => {
    expect(screen.getByText("72,300")).toBeTruthy();
  });
});

test("F44: 실시간 최근 500건에 기준 이상 체결이 없으면 필터 토글 시 /trades/older minWon 백필로 불러온다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  const olderCalls: string[] = [];
  const smallTrades = Array.from({ length: 500 }, (_, i) => ({
    time: `10:${String(Math.floor((500 - i) / 60)).padStart(2, "0")}:${String((500 - i) % 60).padStart(2, "0")}`,
    price: 70_000,
    quantity: 1,
    exchange: "krx" as const,
  }));

  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      return { body: { symbol: CODE, venue: "combined", trades: smallTrades, skippedRows: 0 } };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades/older` && !call.url.searchParams.has("collectedOnly")) {
      olderCalls.push(call.url.search);
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          coverage: "collected",
          trades: [{ time: "09:40:00", price: 70_500, quantity: 600, exchange: "krx" }],
          nextUntilSec: null,
          gaps: [],
        },
      };
    }
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByTestId("phone-book-trades")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "3,000만 이상만" }));

  await waitFor(() => {
    expect(screen.getByText("70,500")).toBeTruthy();
  });
  expect(olderCalls.some((q) => q.includes("minWon=30000000"))).toBe(true);
});

test("F48: 체결 조회 실패 시 하단 필터 버튼이 비활성화된다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) return { status: 500, body: { error: "fail" } };
    return undefined;
  });

  renderWithProviders(<StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />);

  await waitFor(() => {
    expect(screen.getByText("체결을 불러오지 못했습니다")).toBeTruthy();
  });
  const toggle = screen.getByRole<HTMLButtonElement>("button", { name: "3,000만 이상만" });
  expect(toggle.disabled).toBe(true);
});

test("F40: StockBookSection과 StockTradesSection이 tick-replay 활성 상태의 호가·체결을 렌더링한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  const date = "20261109";
  const m540 = 540 * 60_000;
  const day: BookReplayDay = {
    symbol: CODE,
    date,
    coverage: "collected",
    previousClose: 70_000,
    covered: [[540, 544]],
    books: [],
    trades: [],
  };
  const session = buildReplaySession({
    day,
    bars1m: [],
    quoteTotals: [],
    programPoints: [],
    previousClose: 70_000,
    symbolKind: "common",
  });
  const meta: BookReplayMeta = {
    symbol: CODE,
    date,
    coverage: "collected",
    resolution: "tick",
    spanMinutes: 5,
    covered: [[540, 544]],
    gapsMs: [],
    spans: [{ startMinute: 540, bookRows: 1, tradeRows: 1, programRows: 0 }],
    minutes: [
      {
        minute: 540,
        open: 71_100,
        high: 71_100,
        low: 71_100,
        close: 71_100,
        volume: 25,
        cumVol: 25,
        cumVal: 71_100 * 25,
        cumBuyQty: 25,
        cumSellQty: 0,
        dayOpen: 71_100,
        dayHigh: 71_100,
        dayLow: 71_100,
        totalAsk: 120,
        totalBid: 180,
        programNetQty: null,
        programNetAmtMillion: null,
        singlePrice: false,
      },
    ],
  };
  const spanBuf = encodeHogaSpan({
    date: 20261109,
    startMinute: 540,
    lengthMinutes: 5,
    symbol: `${CODE}_AL`,
    streams: [
      {
        kind: "book",
        columns: {
          recv_ms: [m540 + 100],
          t_s: [32_400],
          ask_px1: [71_100],
          bid_px1: [71_000],
          ask_qty1: [120],
          bid_qty1: [180],
          ask_total: [120],
          bid_total: [180],
        },
      },
      {
        kind: "trades",
        columns: {
          recv_ms: [m540 + 250],
          t_s: [32_400],
          price: [71_100],
          qty: [25],
          venue: [1],
        },
      },
    ],
  });

  const engine = new ReplayEngine({
    code: CODE,
    session,
    meta,
    spanFetcher: async () => spanBuf.slice(0),
  });
  await new Promise((r) => setTimeout(r, 0));
  engine.seekMs(m540 + 500);

  const runId = startTickForTest({
    cellId: CELL,
    symbol: CODE,
    link: null,
    date,
    start: { kind: "atSec", sec: 32_400 },
    autoPlay: false,
  });
  attachEngineForTest(runId, {
    session,
    engine,
    isArchive: false,
  });

  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { days: [date] } };
    if (call.pathname === `/api/symbols/${CODE}/fundamentals`) return { body: null };
    return undefined;
  });

  renderWithProviders(
    <>
      <StockBookSection cellId={CELL} code={CODE} info={undefined} liveActive />
      <StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />
    </>,
  );

  await waitFor(() => {
    expect(screen.getByTestId("phone-book-ladder").textContent).toContain("71,100");
    expect(screen.getByTestId("phone-book-trades").textContent).toContain("71,100");
  });
});

test("F41: LandscapeBookStrip은 /order-book 실패 시 ErrorState와 다시 시도를 표시한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  let attempts = 0;

  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) {
      attempts += 1;
      if (attempts === 1) return { status: 500, body: { error: "boom" } };
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          asks: [{ price: 71_100, quantity: 100 }],
          bids: [{ price: 71_000, quantity: 150 }],
          totalAsk: 100,
          totalBid: 150,
          previousClose: 70_000,
          lastPrice: 71_000,
          t: 1_700_000_000,
        },
      };
    }
    return undefined;
  });

  renderWithProviders(<LandscapeBookStrip code={CODE} liveActive onPriceLongPress={() => {}} />);

  await waitFor(() => {
    expect(screen.getByText("호가를 불러오지 못했습니다")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));

  await waitFor(() => {
    expect(screen.getByText("71,100")).toBeTruthy();
  });
  expect(attempts).toBe(2);
});

test("F2: highlightOnly ON 상태에서 floorWon 적재 뒤 필터를 OFF하면 /trades/older?minWon=0으로 일반 체결을 복원한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  const olderMinWons: string[] = [];

  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      const minAmount = Number(call.url.searchParams.get("min_amount") ?? "0");
      if (minAmount > 0) {
        return {
          body: {
            symbol: CODE,
            venue: "combined",
            trades: [],
            skippedRows: 0,
          },
        };
      }
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [
            { time: "10:30:05", price: 70_100, quantity: 10, exchange: "krx" },
          ],
          skippedRows: 0,
        },
      };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades/older` && !call.url.searchParams.has("collectedOnly")) {
      const minWon = call.url.searchParams.get("minWon") ?? "";
      olderMinWons.push(minWon);
      if (minWon === "0") {
        return {
          body: {
            symbol: CODE,
            venue: "combined",
            trades: [
              { time: "10:29:50", price: 70_400, quantity: 12, exchange: "krx" },
            ],
            coverage: "collected",
            nextUntilSec: null,
            gaps: [],
          },
        };
      }
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [],
          coverage: "collected",
          nextUntilSec: null,
          gaps: [],
        },
      };
    }
    return undefined;
  });

  function LiveToggleHarness() {
    const [active, setActive] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setActive((prev) => !prev)}>
          활성 전환
        </button>
        <StockTradesSection cellId={CELL} code={CODE} active={active} liveActive={active} previousClose={70_000} />
      </>
    );
  }

  renderWithProviders(<LiveToggleHarness />);

  await waitFor(() => {
    expect(screen.getByText("70,100")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: /이상만/ }));
  await waitFor(() => {
    expect(screen.getByText(/이상 체결이 없습니다/)).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "활성 전환" }));
  fireEvent.click(screen.getByRole("button", { name: "활성 전환" }));

  await waitFor(() => {
    expect(screen.getByText(/이상 체결이 없습니다/)).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: /이상만/ }));

  await waitFor(() => {
    expect(screen.getByText("70,400")).toBeTruthy();
  });
  expect(olderMinWons).toContain("0");
});

test("F4: highlightOnly ON(0건) 상태에서 복기 tradesLoading 진입 시 필터 전 소액 체결 행이 부활하지 않는다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, bookReplay: true, venue: "combined" } });

  const deferred: { resolve: ((value: Response) => void) | null } = { resolve: null };
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { days: ["20261109"] } };
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [
            { time: "10:30:05", price: 70_100, quantity: 10, exchange: "krx" },
          ],
          skippedRows: 0,
        },
      };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades/older` && !call.url.searchParams.has("collectedOnly")) {
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [],
          coverage: "collected",
          nextUntilSec: null,
          gaps: [],
        },
      };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades-day`) {
      return new Promise<Response>((resolve) => {
        deferred.resolve = resolve;
      });
    }
    return undefined;
  });

  renderWithProviders(
    <StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />,
  );

  await waitFor(() => {
    expect(screen.getByText("70,100")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: /이상만/ }));
  await waitFor(() => {
    expect(screen.getByText(/이상 체결이 없습니다/)).toBeTruthy();
  });

  const dayBar = barInterval(unixKst("2026-11-09", "09:05:00"), "5m");
  pointForTest(CODE, dayBar, 70_000, CELL);

  await waitFor(() => {
    expect(screen.getByTestId("phone-book-status-slot").textContent).toContain("불러오는 중");
  });
  expect(screen.queryByText("70,100")).toBeNull();

  const emptyDay: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    nxtEnabled: true,
    gaps: [],
    trades: [],
  };
  deferred.resolve?.(Response.json(emptyDay));
});

test("F5: highlightOnly ON에서 /trades/older 백필 실패 시 오류·다시 시도를 표시하고 재시도로 복구한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  let olderAttempts = 0;

  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [
            { time: "10:30:05", price: 70_100, quantity: 10, exchange: "krx" },
            ...quietTrades(59),
          ],
          skippedRows: 0,
        },
      };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades/older` && !call.url.searchParams.has("collectedOnly")) {
      olderAttempts += 1;
      if (olderAttempts === 1) return { status: 500, body: { error: "boom" } };
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [
            { time: "10:25:00", price: 71_500, quantity: 500, exchange: "krx" },
          ],
          coverage: "collected",
          nextUntilSec: null,
          gaps: [],
        },
      };
    }
    return undefined;
  });

  renderWithProviders(
    <StockTradesSection cellId={CELL} code={CODE} active liveActive previousClose={70_000} />,
  );

  await waitFor(() => {
    expect(screen.getByText("70,100")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: /이상만/ }));

  await waitFor(() => {
    expect(screen.getByText("체결을 불러오지 못했습니다")).toBeTruthy();
  });
  expect(screen.queryByText(/이상 체결이 없습니다/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));

  await waitFor(() => {
    expect(screen.getByText("71,500")).toBeTruthy();
  });
  expect(olderAttempts).toBe(2);
});

test("F19: highlightOnly 해제(minWon=0) 첫 /trades/older가 빈 배열과 non-null nextUntilSec를 반환해도 다음 페이지까지 백필해 일반 체결을 복원한다", async () => {
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  const zeroCalls: string[] = [];

  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/trades`) {
      const minAmount = Number(call.url.searchParams.get("min_amount") ?? "0");
      if (minAmount > 0) {
        return {
          body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 },
        };
      }
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [{ time: "10:30:05", price: 70_100, quantity: 10, exchange: "krx" }, ...quietTrades(59)],
          skippedRows: 0,
        },
      };
    }
    if (call.pathname === `/api/symbols/${CODE}/trades/older` && !call.url.searchParams.has("collectedOnly")) {
      const minWon = call.url.searchParams.get("minWon") ?? "";
      const untilSec = call.url.searchParams.get("untilSec") ?? "";
      if (minWon === "0") {
        zeroCalls.push(untilSec);
        if (zeroCalls.length === 1) {
          return {
            body: {
              symbol: CODE,
              venue: "combined",
              trades: [],
              coverage: "collected",
              nextUntilSec: 37_500,
              gaps: [],
            },
          };
        }
        return {
          body: {
            symbol: CODE,
            venue: "combined",
            trades: [{ time: "10:20:00", price: 70_800, quantity: 15, exchange: "krx" }],
            coverage: "collected",
            nextUntilSec: null,
            gaps: [],
          },
        };
      }
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          trades: [],
          coverage: "collected",
          nextUntilSec: null,
          gaps: [],
        },
      };
    }
    return undefined;
  });

  function LiveToggleHarness() {
    const [active, setActive] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setActive((prev) => !prev)}>
          활성 전환
        </button>
        <StockTradesSection cellId={CELL} code={CODE} active={active} liveActive={active} previousClose={70_000} />
      </>
    );
  }

  renderWithProviders(<LiveToggleHarness />);

  await waitFor(() => {
    expect(screen.getByText("70,100")).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: /이상만/ }));
  await waitFor(() => {
    expect(screen.getByText(/이상 체결이 없습니다/)).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: "활성 전환" }));
  fireEvent.click(screen.getByRole("button", { name: "활성 전환" }));

  await waitFor(() => {
    expect(screen.getByText(/이상 체결이 없습니다/)).toBeTruthy();
  });

  fireEvent.click(screen.getByRole("button", { name: /이상만/ }));

  await waitFor(() => {
    expect(screen.getByText("70,800")).toBeTruthy();
  });
  expect(zeroCalls).toHaveLength(2);
  expect(zeroCalls[1]).toBe("37500");
});
