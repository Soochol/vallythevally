// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../stores/serverClock";
import { DEFAULT_PLAYBACK_PREFS, useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { REPLAY_REASON } from "../book-replay/replay";
import { NO_SYMBOL_DATA_EDGE } from "../history-edge/historyEdge";
import { ProgramWindow } from "../program/ProgramWindow";
import { TickReplayHost } from "./TickReplayHost";

const SYMBOL = "005930" as SymbolCode;
const DATE = "20261125";

function prepareWorkspaceLayout() {
  const layout = useLayoutStore.getState().layout;
  const firstChart = chartWindows(layout)[0];
  if (!firstChart) throw new Error("차트 창이 없습니다");
  useLayoutStore.getState().setSymbol(firstChart.id, { code: SYMBOL });
  useLayoutStore.getState().setPeriod(firstChart.id, "1m");
  return firstChart;
}

function collectedMeta(date: string) {
  return {
    symbol: SYMBOL,
    date,
    coverage: "collected" as const,
    resolution: "tick" as const,
    spanMinutes: 5,
    previousClose: 70_000,
    covered: [[540, 545]] as [number, number][],
    gapsMs: [] as [number, number][],
    spans: [{ startMin: 540, endMin: 545, bookCount: 1, tradeCount: 0, firstMs: 32_400_000, lastMs: 32_400_000 }],
    minutes: [{ minute: 540, open: 70_000, high: 70_000, low: 70_000, close: 70_000, volume: 0, buyVol: 0, sellVol: 0 }],
  };
}

resetDomAfterEach();

beforeEach(() => {
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useUiStore.getState().setBookReplay(false);
  useSelectionStore.setState({ dialog: null });
});

afterEach(() => {
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useUiStore.getState().setBookReplay(false);
  useServerClock.setState({ serverTimeOrigin: null });
});

describe("TickReplayHost 히스토리 경계와 useReplayData 조회 계약", () => {
  test("미수집 과거일에 edge와 programEdge를 담아 호가 창이 제목과 보조 줄을 함께 그린다", async () => {
    const requestedPaths: string[] = [];
    stubFetch((call) => {
      requestedPaths.push(call.pathname);
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [DATE] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          status: 500,
          body: { error: { code: "internal", message: "fallback failed", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: {} };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-26T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    const bookId = useLayoutStore.getState().openWindow("book", undefined, { link: chart.link })!;
    useSelectionStore.setState({ activeCell: chart.id });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261124",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const view = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
      </>,
    );

    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind).toBe("active");
        if (state.kind !== "active") return;
        expect(state.load).toEqual({
          kind: "empty",
          edge: {
            kind: "before_earliest",
            title: "이 날짜 이전 자료는 없습니다",
            detail: "11/25부터 있습니다",
          },
          programEdge: {
            kind: "before_earliest",
            title: "이 날짜 이전 자료는 없습니다",
            detail: "11/25부터 있습니다",
          },
        });
      });

      const bookWin = screen.getByTestId("book-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(bookWin.querySelector(".ui-state-body")?.textContent).toBe("11/25부터 있습니다");
      expect(requestedPaths.filter((p) => p.endsWith("/book-replay/meta"))).toHaveLength(0);
      expect(requestedPaths.filter((p) => p.includes("/bars") || p.includes("/jump") || p.includes("/program-series"))).toHaveLength(0);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("프로그램 창 edge 계산에서 archiveDays를 제외해 첫 프로그램 수집일, 중간 빈 날 힌트, 아카이브 전용 종목을 맞춘다", async () => {
    let daysReply: { symbol: SymbolCode; days: string[]; archiveDays?: string[] } = {
      symbol: SYMBOL,
      days: ["20261102", "20261106"],
      archiveDays: ["20261102"],
    };
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) return { body: daysReply };
      if (call.pathname === `/api/symbols/${SYMBOL}/program-trades`) {
        return { body: { symbol: SYMBOL, skippedRows: 0, points: [] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: {} };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-09T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    const bookId = useLayoutStore.getState().openWindow("book", undefined, { link: chart.link })!;
    const programId = useLayoutStore.getState().openWindow("program", undefined, { link: chart.link })!;
    useSelectionStore.setState({ activeCell: chart.id });

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261101",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const beforeView = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
        <ProgramWindow id={programId} />
      </>,
    );
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const bookWin = screen.getByTestId("book-window");
      const programWin = screen.getByTestId("program-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(bookWin.querySelector(".ui-state-body")?.textContent).toBe("11/02부터 있습니다");
      expect(programWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(programWin.querySelector(".ui-state-body")?.textContent).toBe("11/06부터 있습니다");
      expect(programWin.querySelector('[data-testid="replay-strip"]')?.textContent).toBe(
        "이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다",
      );
    } finally {
      beforeView.unmount();
      beforeView.client.clear();
    }

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261104",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const betweenView = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
        <ProgramWindow id={programId} />
      </>,
    );
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const bookWin = screen.getByTestId("book-window");
      const programWin = screen.getByTestId("program-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날은 자료가 없습니다");
      expect(bookWin.querySelector(".ui-state-body")).toBeNull();
      expect(programWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(programWin.querySelector(".ui-state-body")?.textContent).toBe("11/06부터 있습니다");
    } finally {
      betweenView.unmount();
      betweenView.client.clear();
    }

    daysReply = { symbol: SYMBOL, days: ["20261102"], archiveDays: ["20261102"] };
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261101",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const archiveOnlyView = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
        <ProgramWindow id={programId} />
      </>,
    );
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const bookWin = screen.getByTestId("book-window");
      const programWin = screen.getByTestId("program-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(bookWin.querySelector(".ui-state-body")?.textContent).toBe("11/02부터 있습니다");
      expect(programWin.querySelector(".ui-state-title")?.textContent).toBe("이 종목은 자료가 없습니다");
      expect(programWin.querySelector(".ui-state-body")).toBeNull();
    } finally {
      archiveOnlyView.unmount();
      archiveOnlyView.client.clear();
    }
  });

  test("days=[] 종목의 과거일은 meta를 조회하지 않고 no_symbol_data로 판정한다", async () => {
    let metaCalls = 0;
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        metaCalls += 1;
        return {
          status: 500,
          body: { error: { code: "internal", message: "boom", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      return { body: {} };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-26T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261124",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const view = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind).toBe("active");
        if (state.kind !== "active") return;
        expect(state.load).toEqual({
          kind: "empty",
          edge: NO_SYMBOL_DATA_EDGE,
          programEdge: NO_SYMBOL_DATA_EDGE,
        });
      });
      expect(metaCalls).toBe(0);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("캐시된 days에 당일이 없어도 당일 meta를 조회해 엔진을 붙이고 지연된 구 days 응답이 ready를 덮어쓰지 않는다", async () => {
    let resolveDelayedDays: ((reply: { body: { symbol: SymbolCode; days: string[] } }) => void) | null = null;
    const requestedMetaDates: string[] = [];

    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return new Promise((resolve) => {
          resolveDelayedDays = resolve;
        });
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        const date = call.url.searchParams.get("date") ?? "";
        requestedMetaDates.push(date);
        return { body: collectedMeta(date) };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: { bars: [], points: [] } };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-25T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();

    const cachedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    cachedClient.setQueryData(["book-replay", "days", SYMBOL], { symbol: SYMBOL, days: ["20261124"] });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const cachedView = renderWithProviders(<TickReplayHost />, { client: cachedClient });
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "ready").toBe(true);
      });
      expect(requestedMetaDates).toContain(DATE);
    } finally {
      cachedView.unmount();
      cachedView.client.clear();
    }

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const delayedView = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "ready").toBe(true);
      });
      await waitFor(() => expect(resolveDelayedDays).not.toBeNull());
      await act(async () => {
        resolveDelayedDays!({ body: { symbol: SYMBOL, days: ["20261124"] } });
      });
      const state = useTickReplayStore.getState().state;
      expect(state.kind).toBe("active");
      if (state.kind === "active") {
        expect(state.load).toEqual({ kind: "ready" });
      }
    } finally {
      delayedView.unmount();
      delayedView.client.clear();
    }
  });

  test("당일 /days 지연·실패 상태에서 /meta가 미수집·실패를 반환해도 무한 setLoad 루프 없이 1회만 상태를 전이한다", async () => {
    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-25T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();

    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return new Promise(() => {});
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          body: {
            symbol: SYMBOL,
            date: DATE,
            coverage: "day_not_collected",
            resolution: "tick",
            spanMinutes: 5,
            previousClose: null,
            covered: [],
            gapsMs: [],
            spans: [],
            minutes: [],
          },
        };
      }
      return { body: {} };
    });

    let pendingEmissions = 0;
    const unsubPending = useTickReplayStore.subscribe(() => {
      pendingEmissions += 1;
    });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const pendingView = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      expect(pendingEmissions).toBeLessThanOrEqual(3);
      const state = useTickReplayStore.getState().state;
      expect(state.kind === "active" && state.control.buffering).toBe(false);
    } finally {
      unsubPending();
      pendingView.unmount();
      pendingView.client.clear();
    }

    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return {
          status: 500,
          body: { error: { code: "internal", message: "days failed", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          status: 500,
          body: { error: { code: "internal", message: "meta failed", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      return { body: {} };
    });

    let failedEmissions = 0;
    const unsubFailed = useTickReplayStore.subscribe(() => {
      failedEmissions += 1;
    });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const failedView = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "error").toBe(true);
      });
      expect(failedEmissions).toBeLessThanOrEqual(3);
      const state = useTickReplayStore.getState().state;
      expect(state.kind).toBe("active");
      if (state.kind === "active") {
        expect(state.load).toEqual({ kind: "error", message: REPLAY_REASON.failed });
        expect(state.control.buffering).toBe(false);
      }
    } finally {
      unsubFailed();
      failedView.unmount();
      failedView.client.clear();
    }
  });

  test("F12: 당일 days=[]이고 meta가 day_not_collected이면 호가 창과 프로그램 창 모두 missing_day를 보인다", async () => {
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          body: {
            symbol: SYMBOL,
            date: DATE,
            coverage: "day_not_collected",
            resolution: "tick",
            spanMinutes: 5,
            previousClose: null,
            covered: [],
            gapsMs: [],
            spans: [],
            minutes: [],
          },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: { symbol: SYMBOL, skippedRows: 0, points: [] } };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-25T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    const bookId = useLayoutStore.getState().openWindow("book", undefined, { link: chart.link })!;
    const programId = useLayoutStore.getState().openWindow("program", undefined, { link: chart.link })!;
    useSelectionStore.setState({ activeCell: chart.id });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const view = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
        <ProgramWindow id={programId} />
      </>,
    );
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const state = useTickReplayStore.getState().state;
      expect(state.kind).toBe("active");
      if (state.kind !== "active" || state.load.kind !== "empty") return;
      expect(state.load.edge).toEqual({
        kind: "missing_day",
        title: "이 날은 자료가 없습니다",
        detail: null,
      });
      expect(state.load.programEdge).toEqual({
        kind: "missing_day",
        title: "이 날은 자료가 없습니다",
        detail: null,
      });
      expect(screen.getByTestId("book-window").querySelector(".ui-state-title")?.textContent).toBe("이 날은 자료가 없습니다");
      expect(screen.getByTestId("program-window").querySelector(".ui-state-title")?.textContent).toBe("이 날은 자료가 없습니다");
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("F16: meta가 minute_only 폴백을 지시했는데 book-replay가 미수집을 반환하면 loading에 고정되지 않고 empty로 전이한다", async () => {
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [DATE] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          body: {
            symbol: SYMBOL,
            date: DATE,
            coverage: "collected",
            resolution: "minute_only",
            spanMinutes: 5,
            previousClose: 70_000,
            covered: [[540, 545]],
            gapsMs: [],
            spans: [],
            minutes: [],
          },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay`) {
        return {
          body: {
            symbol: SYMBOL,
            date: DATE,
            coverage: "day_not_collected",
            previousClose: null,
            covered: [],
            books: [],
            trades: [],
          },
        };
      }
      return { body: { bars: [], points: [] } };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-26T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const view = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const state = useTickReplayStore.getState().state;
      expect(state.kind).toBe("active");
      if (state.kind === "active") {
        expect(state.load).toEqual({
          kind: "empty",
          edge: { kind: "missing_day", title: "이 날은 자료가 없습니다", detail: null },
          programEdge: { kind: "missing_day", title: "이 날은 자료가 없습니다", detail: null },
        });
      }
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("F18: access 실패·비활성이나 지수 종목으로 시작해도 loading에 고정되지 않고 error·empty로 전이한다", async () => {
    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-26T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();

    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") {
        return {
          status: 500,
          body: { error: { code: "internal", message: "access failed", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      return { body: {} };
    });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const accessErrView = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "error").toBe(true);
      });
    } finally {
      accessErrView.unmount();
      accessErrView.client.clear();
    }

    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: false } };
      return { body: {} };
    });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const unavailableView = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "error").toBe(true);
      });
    } finally {
      unavailableView.unmount();
      unavailableView.client.clear();
    }

    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      return { body: {} };
    });
    const indexSymbol = "IDX:001" as SymbolCode;
    useLayoutStore.getState().setSymbol(chart.id, { code: indexSymbol });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: indexSymbol,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const indexView = renderWithProviders(<TickReplayHost />);
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const state = useTickReplayStore.getState().state;
      if (state.kind === "active") {
        expect(state.load).toEqual({
          kind: "empty",
          edge: NO_SYMBOL_DATA_EDGE,
          programEdge: NO_SYMBOL_DATA_EDGE,
        });
      }
    } finally {
      indexView.unmount();
      indexView.client.clear();
    }
  });

  test("F1: 20초 이내 당일 day_not_collected 캐시가 있어도 meta가 minute_only collected를 반환하면 1회 refetch해 ready 또는 empty로 수렴한다", async () => {
    const nowMs = Date.parse("2026-11-25T10:00:00+09:00");
    useServerClock.setState({ serverTimeOrigin: nowMs - performance.now() });
    const chart = prepareWorkspaceLayout();

    let dayFetchCount = 0;
    let dayCoverage: "collected" | "day_not_collected" = "collected";
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [DATE] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          body: {
            symbol: SYMBOL,
            date: DATE,
            coverage: "collected",
            resolution: "minute_only",
            spanMinutes: 5,
            previousClose: 70_000,
            covered: [[540, 545]],
            gapsMs: [],
            spans: [],
            minutes: [{ minute: 540, open: 70_000, high: 70_000, low: 70_000, close: 70_000, volume: 0, buyVol: 0, sellVol: 0 }],
          },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay`) {
        dayFetchCount += 1;
        if (dayCoverage === "collected") {
          return {
            body: {
              symbol: SYMBOL,
              date: DATE,
              coverage: "collected",
              previousClose: 70_000,
              covered: [[540, 545]],
              books: [{ minute: 540, asks: [[70_100, 10]], bids: [[70_000, 10]], totalAsk: 10, totalBid: 10 }],
              trades: [],
            },
          };
        }
        return {
          body: {
            symbol: SYMBOL,
            date: DATE,
            coverage: "day_not_collected",
            previousClose: null,
            covered: [],
            books: [],
            trades: [],
          },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: { bars: [], points: [] } };
    });

    const recoveredClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    recoveredClient.setQueryData(
      ["book-replay", "day", SYMBOL, DATE],
      {
        symbol: SYMBOL,
        date: DATE,
        coverage: "day_not_collected",
        previousClose: null,
        covered: [],
        books: [],
        trades: [],
      },
      { updatedAt: Date.now() - 5_000 },
    );

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const seenLoadKinds: string[] = [];
    const unsubSeen = useTickReplayStore.subscribe((store) => {
      if (store.state.kind === "active") seenLoadKinds.push(store.state.load.kind);
    });
    const recoveredView = renderWithProviders(<TickReplayHost />, { client: recoveredClient });
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "ready").toBe(true);
      });
      expect(dayFetchCount).toBe(1);
      expect(seenLoadKinds).not.toContain("empty");
    } finally {
      unsubSeen();
      recoveredView.unmount();
      recoveredView.client.clear();
    }

    dayFetchCount = 0;
    dayCoverage = "day_not_collected";
    const stillEmptyClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stillEmptyClient.setQueryData(
      ["book-replay", "day", SYMBOL, DATE],
      {
        symbol: SYMBOL,
        date: DATE,
        coverage: "day_not_collected",
        previousClose: null,
        covered: [],
        books: [],
        trades: [],
      },
      { updatedAt: Date.now() - 5_000 },
    );

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: DATE,
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const stillEmptyView = renderWithProviders(<TickReplayHost />, { client: stillEmptyClient });
    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      expect(dayFetchCount).toBe(1);
    } finally {
      stillEmptyView.unmount();
      stillEmptyView.client.clear();
    }
  });
});
