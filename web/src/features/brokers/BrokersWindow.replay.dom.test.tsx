// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BrokerDay } from "../../api/generated/BrokerDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { useUiStore } from "../../stores/ui";
import { installMockWebSocket, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { attachEngineForTest, pointForTest, resetReplayStores, setLoadForTest, startTickForTest, unpointAllForTest } from "../../test/replayFixtures";
import { REPLAY_REASON } from "../book-replay/replay";
import type { ReplayEngine } from "../../replay/replayEngine";
import type { ReplaySession } from "../../replay/replayModel";
import { BrokersWindow } from "./BrokersWindow";

const CODE = "005930" as SymbolCode;
const TODAY = "20261123";
const PAST_A = "20261120";
const PAST_B = "20261119";
const PAST_C = "20261118";

const unixKst = (isoDate: string, clock: string) => Date.parse(`${isoDate}T${clock}+09:00`) / 1000;
const secAt = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;

function setupBrokersReplay(bookReplay: boolean) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-23T10:00:00+09:00") - performance.now() });
  useUiStore.setState({
    prefs: {
      ...DEFAULT_UI_PREFS,
      bookReplay,
    },
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("brokers-0"), link: "a", kind: "brokers" },
      ],
    },
  }));
  installMockWebSocket(marketSocket, { serverTime: unixKst("2026-11-23", "10:00:00") });
}

function sampleSnapshot(isoDate: string, clock = "09:04:00") {
  return {
    t: unixKst(isoDate, clock),
    buys: [{ code: "151", name: "키움", qty: 500, qtyChange: 500 }],
    sells: [{ code: "141", name: "삼성", qty: 200, qtyChange: 200 }],
  };
}

function attachFakeArchiveTickReplay(date: string) {
  const runId = startTickForTest({
    cellId: windowId("cell-0"),
    symbol: CODE,
    link: "a",
    date,
    start: { kind: "atSec", sec: secAt(9, 4, 0) },
    autoPlay: false,
  });
  const fakeEngine = {
    dispose: vi.fn(),
    subscribeControl: () => () => {},
    subscribeFrame: () => () => {},
    getFrame: () => ({ price: 71_000 }),
    getControlState: () => ({
      playing: false,
      buffering: false,
      mode: { kind: "time" as const, speed: 1 as const, skipIdleMs: null },
      activeSecond: secAt(9, 4, 0),
      loadedSpanCount: 1,
    }),
  } as unknown as ReplayEngine;
  attachEngineForTest(runId, {
    session: { date, dayStartUnix: unixKst("2026-11-20", "00:00:00") } as unknown as ReplaySession,
    engine: fakeEngine,
    isArchive: true,
  });
  return runId;
}

afterEach(() => {
  vi.useRealTimers();
  unpointAllForTest();
  resetReplayStores();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
});

resetDomAfterEach();

test("BrokersWindow shows loading across past-day switches, hides cards with EmptyState during gap, and uses BrokerDay.coverage", async () => {
  setupBrokersReplay(true);

  let resolvePastB: ((reply: { body: BrokerDay }) => void) | null = null;
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const date = url.searchParams.get("date");
      if (date === PAST_A) {
        const body: BrokerDay = {
          symbol: CODE,
          date: PAST_A,
          source: "store",
          coverage: "collected",
          snapshots: [sampleSnapshot("2026-11-20")],
          gaps: [[unixKst("2026-11-20", "09:20:00"), unixKst("2026-11-20", "09:26:00")]],
          live: false,
          cursor: "s:0",
          reset: true,
        };
        return { body };
      }
      if (date === PAST_B) {
        return new Promise<{ body: BrokerDay }>((resolve) => {
          resolvePastB = resolve;
        });
      }
      if (date === PAST_C) {
        const body: BrokerDay = {
          symbol: CODE,
          date: PAST_C,
          source: "none",
          coverage: "day_not_collected",
          snapshots: [],
          gaps: [],
          live: false,
          cursor: "",
          reset: true,
        };
        return { body };
      }
    }
    return { body: {} };
  });

  pointForTest(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);

  await waitFor(() => expect(screen.getByTestId("brokers-window").getAttribute("data-replay")).toBe("past"));
  expect(screen.getAllByTestId("broker-card").length).toBeGreaterThan(0);

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-20", "09:20:00"), "5m"), 71_300);
  });
  await waitFor(() => expect(screen.getByTestId("brokers-window").getAttribute("data-replay")).toBe("none"));
  expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.gap);
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  expect(screen.getAllByText(REPLAY_REASON.gap).length).toBeGreaterThanOrEqual(2);

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-19", "09:00:00"), "5m"), 70_900);
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.loading));
  expect(screen.getByRole("status", { name: "거래원 불러오는 중" })).toBeTruthy();
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  await waitFor(() => expect(resolvePastB).not.toBeNull());
  await act(async () => {
    resolvePastB!({
      body: {
        symbol: CODE,
        date: PAST_B,
        source: "none",
        coverage: "symbol_not_collected",
        snapshots: [],
        gaps: [],
        live: false,
        cursor: "",
        reset: true,
      },
    });
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.symbolNotCollected));
  expect(screen.getAllByText(REPLAY_REASON.symbolNotCollected).length).toBeGreaterThanOrEqual(2);

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-18", "09:00:00"), "5m"), 70_500);
    vi.advanceTimersByTime(150);
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.dayNotCollected));
  expect(screen.getAllByText(REPLAY_REASON.dayNotCollected).length).toBeGreaterThanOrEqual(2);
  view.client.clear();
});

test("BrokersWindow renders TickReplay empty and error states in the body matching the top strip", async () => {
  setupBrokersReplay(false);

  stubFetch(({ pathname }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: [PAST_A] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const body: BrokerDay = {
        symbol: CODE,
        date: PAST_A,
        source: "store",
        coverage: "collected",
        snapshots: [sampleSnapshot("2026-11-20")],
        gaps: [],
        live: false,
        cursor: "s:0",
        reset: true,
      };
      return { body };
    }
    return { body: {} };
  });

  const runId = startTickForTest({
    cellId: windowId("cell-0"),
    symbol: CODE,
    link: "a",
    date: PAST_A,
    start: { kind: "atSec", sec: secAt(9, 4, 0) },
    autoPlay: false,
  });

  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);
  await waitFor(() => expect(screen.getAllByTestId("broker-card").length).toBeGreaterThan(0));

  const tickEdge = {
    kind: "before_earliest" as const,
    title: "이 날짜 이전 자료는 없습니다" as const,
    detail: "11/21부터 있습니다",
  };
  await act(async () => {
    setLoadForTest(runId, {
      kind: "empty",
      edge: tickEdge,
      programEdge: tickEdge,
    });
  });

  const brokersWin = screen.getByTestId("brokers-window");
  await waitFor(() => expect(brokersWin.getAttribute("data-replay")).toBe("none"));
  expect(screen.getByTestId("replay-strip").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/21부터 있습니다");
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
  expect(brokersWin.querySelector(".ui-state-body")?.textContent).toBe("11/21부터 있습니다");
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    setLoadForTest(runId, {
      kind: "error",
      message: REPLAY_REASON.failed,
    });
  });

  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.failed));
  expect(brokersWin.getAttribute("data-replay")).toBe("none");
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe(REPLAY_REASON.failed);
  expect(brokersWin.querySelector(".ui-state")?.getAttribute("data-kind")).toBe("failed");
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  view.client.clear();
});

test("BrokersWindow drops past strip to none when grid.times is empty despite source !== none", async () => {
  setupBrokersReplay(true);

  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: ["20261121", "20261122"] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const date = url.searchParams.get("date") ?? TODAY;
      const body: BrokerDay = {
        symbol: CODE,
        date,
        source: "store",
        coverage: "collected",
        snapshots: [],
        gaps: [],
        live: false,
        cursor: "s:0",
        reset: true,
      };
      return { body };
    }
    return { body: {} };
  });

  pointForTest(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);

  const brokersWin = screen.getByTestId("brokers-window");
  await waitFor(() => {
    expect(brokersWin.getAttribute("data-replay")).toBe("none");
    expect(screen.getByTestId("replay-strip").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/21부터 있습니다");
  });
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
  expect(brokersWin.querySelector(".ui-state-body")?.textContent).toBe("11/21부터 있습니다");
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-23", "09:00:00"), "5m"), 71_500);
  });

  await waitFor(() => {
    expect(brokersWin.getAttribute("data-replay")).toBe("none");
    expect(screen.getByTestId("replay-strip").textContent).toBe("거래원 스냅샷을 기다리는 중입니다");
  });
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe("거래원 스냅샷을 기다리는 중입니다");
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");
  view.client.clear();
});

test("BrokersWindow prioritizes gap over empty snapshots for both past day and today", async () => {
  setupBrokersReplay(true);

  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: [PAST_A, TODAY] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const date = url.searchParams.get("date") ?? TODAY;
      const isoDate = date === PAST_A ? "2026-11-20" : "2026-11-23";
      const body: BrokerDay = {
        symbol: CODE,
        date,
        source: "store",
        coverage: "collected",
        snapshots: [],
        gaps: [[unixKst(isoDate, "09:00:00"), unixKst(isoDate, "09:10:00")]],
        live: false,
        cursor: "s:0",
        reset: true,
      };
      return { body };
    }
    return { body: {} };
  });

  pointForTest(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);

  const brokersWin = screen.getByTestId("brokers-window");
  await waitFor(() => {
    expect(brokersWin.getAttribute("data-replay")).toBe("none");
    expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.gap);
  });
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe(REPLAY_REASON.gap);
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-23", "09:00:00"), "5m"), 71_500);
  });

  await waitFor(() => {
    expect(brokersWin.getAttribute("data-replay")).toBe("none");
    expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.gap);
  });
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe(REPLAY_REASON.gap);
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");
  view.client.clear();
});

test("BrokersWindow hides KRX 단독 badge and header time/price whenever strip is none", async () => {
  setupBrokersReplay(true);

  let resolveNormalDay: ((reply: { body: BrokerDay }) => void) | null = null;
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: [PAST_A, PAST_B] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const date = url.searchParams.get("date");
      if (date === PAST_C) {
        const body: BrokerDay = {
          symbol: CODE,
          date: PAST_C,
          source: "store",
          coverage: "collected",
          venueScope: "krx_archive",
          snapshots: [],
          gaps: [],
          live: false,
          cursor: "s:0",
          reset: true,
        };
        return { body };
      }
      if (date === PAST_A) {
        const body: BrokerDay = {
          symbol: CODE,
          date: PAST_A,
          source: "store",
          coverage: "collected",
          venueScope: "krx_archive",
          snapshots: [sampleSnapshot("2026-11-20")],
          gaps: [],
          live: false,
          cursor: "s:0",
          reset: true,
        };
        return { body };
      }
      if (date === PAST_B) {
        return new Promise<{ body: BrokerDay }>((resolve) => {
          resolveNormalDay = resolve;
        });
      }
    }
    return { body: {} };
  });

  pointForTest(CODE, barInterval(unixKst("2026-11-18", "09:00:00"), "5m"), 70_500);
  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);
  const brokersWin = screen.getByTestId("brokers-window");

  await waitFor(() => expect(brokersWin.getAttribute("data-replay")).toBe("none"));
  expect(screen.queryByTestId("brokers-archive-badge")).toBeNull();
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
    vi.advanceTimersByTime(150);
  });
  await waitFor(() => expect(brokersWin.getAttribute("data-replay")).toBe("past"));
  expect(screen.getByTestId("brokers-archive-badge").textContent).toBe("KRX 단독");
  expect(screen.getByTestId("brokers-time").textContent).toBe("09:04");
  expect(screen.getByTestId("brokers-price").textContent).toBe("71,200");

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-19", "09:00:00"), "5m"), 70_900);
    vi.advanceTimersByTime(150);
  });
  await waitFor(() => expect(resolveNormalDay).not.toBeNull());
  expect(brokersWin.getAttribute("data-replay")).toBe("none");
  expect(screen.queryByTestId("brokers-archive-badge")).toBeNull();
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");
  view.unmount();
  view.client.clear();

  let brokerMode: "error" | "none" = "error";
  stubFetch(({ pathname }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: ["20261121"] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      if (brokerMode === "error") {
        return {
          status: 500,
          body: { error: { code: "internal", message: "boom", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      const body: BrokerDay = {
        symbol: CODE,
        date: PAST_A,
        source: "none",
        coverage: "day_not_collected",
        snapshots: [],
        gaps: [],
        live: false,
        cursor: "",
        reset: true,
      };
      return { body };
    }
    return { body: {} };
  });

  attachFakeArchiveTickReplay(PAST_A);
  const errView = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);
  const errWin = screen.getByTestId("brokers-window");
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.failed));
  expect(errWin.getAttribute("data-replay")).toBe("none");
  expect(screen.queryByTestId("brokers-archive-badge")).toBeNull();
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");
  errView.unmount();
  errView.client.clear();

  brokerMode = "none";
  const noneView = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);
  const noneWin = screen.getByTestId("brokers-window");
  await waitFor(() =>
    expect(screen.getByTestId("replay-strip").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/21부터 있습니다"),
  );
  expect(noneWin.getAttribute("data-replay")).toBe("none");
  expect(screen.queryByTestId("brokers-archive-badge")).toBeNull();
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");
  noneView.unmount();
  noneView.client.clear();
});

test("F14: BrokersWindow skips /brokers/days request while tickLoadOverride is empty or error", async () => {
  setupBrokersReplay(false);

  let brokerDaysCalls = 0;
  stubFetch(({ pathname }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      brokerDaysCalls += 1;
      return { body: { symbol: CODE, days: [PAST_A] } };
    }
    return { body: {} };
  });

  const runId = startTickForTest({
    cellId: windowId("cell-0"),
    symbol: CODE,
    link: "a",
    date: PAST_A,
    start: { kind: "atSec", sec: secAt(9, 4, 0) },
    autoPlay: false,
  });
  const tickEdge = {
    kind: "missing_day" as const,
    title: "이 날은 자료가 없습니다" as const,
    detail: null,
  };
  setLoadForTest(runId, { kind: "empty", edge: tickEdge, programEdge: tickEdge });

  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe("이 날은 자료가 없습니다"));
  expect(brokerDaysCalls).toBe(0);

  await act(async () => {
    setLoadForTest(runId, { kind: "error", message: REPLAY_REASON.failed });
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.failed));
  expect(brokerDaysCalls).toBe(0);
  view.unmount();
  view.client.clear();
});

test("개장 지연일에는 BrokersWindow 축 시작 시각이 10:00을 따른다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-19T17:00:00+09:00"));
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-19T17:00:00+09:00") - performance.now() });
  useServerCalendarStore.setState({
    closedDays: [],
    openOverrides: [],
    tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("brokers-0"), link: "a", kind: "brokers" },
      ],
    },
  }));
  installMockWebSocket(marketSocket, { serverTime: unixKst("2026-11-19", "17:00:00") });
  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const body: BrokerDay = {
        symbol: CODE,
        date: "20261119",
        source: "store",
        coverage: "collected",
        snapshots: [sampleSnapshot("2026-11-19", "10:05:00"), sampleSnapshot("2026-11-19", "16:25:00")],
        gaps: [],
        live: false,
        cursor: "s:0",
        reset: true,
      };
      return { body };
    }
    if (pathname === `/api/symbols/${CODE}/bars`) {
      return { body: { symbol: CODE, venue: "combined", period: "1m", bars: [], current: null, nextBefore: null, seq: null } };
    }
    return { body: {} };
  });

  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);
  try {
    await waitFor(() => expect(screen.getAllByTestId("broker-time-axis").length).toBeGreaterThan(0));
    expect(screen.getAllByTestId("broker-time-axis")[0]!.textContent).toBe("10:00");
  } finally {
    useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    view.unmount();
    view.client.clear();
  }
});
