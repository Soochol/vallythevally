// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../public-mode/serverMode";
import { startServerModeMidnightRefresh } from "../../public-mode/serverModeLoad";
import { useRealtimeStore } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { resetDomAfterEach } from "../../test/domSetup";
import { DataAgeNote, STALE_NOTE } from "../data-age/DataAgeNote";
import { resolveMarketFreshnessView } from "../market-page/MarketPage";
import { Freshness } from "../pages/Freshness";
import { TopbarClock } from "../topbar/TopbarClock";
import { MarketClock } from "./MarketClock";
import { resolveServerClosedToday } from "./marketClosed";

const kstSec = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
const renderWithQuery = (ui: ReactElement) => {
  const client = new QueryClient();
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return {
    ...view,
    rerenderWithQuery: (next: ReactElement) => view.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>),
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useRealtimeStore.setState({ connection: { socket: "closed" } });
});

afterEach(() => {
  vi.useRealTimers();
});

resetDomAfterEach();

describe("F3·F14: 서버 휴장 판정 단일화 및 자정 재조회", () => {
  test("WS 값이 있으면 serverMode보다 우선하고, 없으면 serverMode의 명시적 bool을 그대로 따른다", () => {
    expect(resolveServerClosedToday(false, true)).toBe(false);
    expect(resolveServerClosedToday(true, false)).toBe(true);
    expect(resolveServerClosedToday(undefined, true)).toBe(true);
    expect(resolveServerClosedToday(undefined, false)).toBe(false);
    expect(resolveServerClosedToday(undefined, null)).toBeUndefined();
  });

  test("자정 넘어 영업일에 WS가 marketClosedToday=false를 내리면 DataAgeNote·Freshness 지연 경고가 정상 동작한다", () => {
    const monMs = Date.parse("2026-12-07T09:10:00+09:00");
    vi.setSystemTime(monMs);
    const monSec = Math.floor(monMs / 1000);
    useServerModeStore.setState({ kind: "local", marketClosedToday: true });
    useRealtimeStore.setState({
      connection: { socket: "open", status: { realtime: "live", since: monSec, backfilling: false, marketClosedToday: false } },
    });

    render(
      <>
        <DataAgeNote recordedAt={monSec - 600} cadence="marketOverview" />
        <Freshness clock={{ receivedAt: monSec - 120 }}>
          <span>정규장</span>
        </Freshness>
      </>,
    );
    expect(screen.getByTestId("data-age").textContent).toContain(STALE_NOTE);
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });

  test("F14: 공개 모드 탭이 KST 자정을 넘어 평일 공휴일에 진입하면 server-mode 재조회 후 휴장을 유지하고 phase=closed를 정규장으로 덮어쓰지 않는다", async () => {
    const sun235950 = Date.parse("2026-11-08T23:59:50+09:00");
    vi.setSystemTime(sun235950);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    const stop = startServerModeMidnightRefresh(async () => ({ mode: "public", marketClosedToday: true }));
    try {
      const { rerenderWithQuery } = renderWithQuery(
        <>
          <TopbarClock />
          <MarketClock />
        </>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(useServerModeStore.getState().marketClosedToday).toBe(true);

      const holiday1000 = kstSec("2026-11-09T10:00:00");
      vi.setSystemTime(holiday1000 * 1000);
      rerenderWithQuery(
        <>
          <TopbarClock />
          <MarketClock />
        </>,
      );
      expect(screen.getByTestId("topbar-clock").textContent).toContain("휴장");
      expect(screen.getByLabelText("장 상태").textContent).toBe("휴장");

      const fridayClose = kstSec("2026-11-06T19:59:47");
      const closedResolved = { phase: "closed" as const, receivedAt: fridayClose, failed: false };
      expect(resolveMarketFreshnessView(closedResolved, holiday1000, true)).toEqual({
        kind: "closed",
        text: "휴장 · 11/06 마감 기준",
      });
      expect(resolveMarketFreshnessView(closedResolved, holiday1000, undefined)).toEqual({
        kind: "closed",
        text: "장 마감 · 11/06 마감 기준",
      });
    } finally {
      stop();
    }
  });
});

describe("F14·F11: 주말 open override(스냅샷 전·금요일 시각·20시 이후)와 초기 로딩", () => {
  test("주말 open override(marketClosedToday=false)는 스냅샷 전과 금요일 시각에서도 정규장/ok·지연 경고를 정상 표시한다", () => {
    const satMs = Date.parse("2026-11-07T10:00:00+09:00");
    vi.setSystemTime(satMs);
    const satSec = Math.floor(satMs / 1000);
    const fridayClose = kstSec("2026-11-06T19:59:47");
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    expect(resolveMarketFreshnessView({ phase: null, receivedAt: null, failed: false }, satSec, false)).toEqual({
      kind: "empty",
      failed: false,
    });
    expect(resolveMarketFreshnessView({ phase: "regular", receivedAt: fridayClose, failed: false }, satSec, false)).toEqual({
      kind: "live",
      phase: "regular",
      sessionLabel: "정규장",
      receivedAt: fridayClose,
    });

    renderWithQuery(
      <>
        <TopbarClock />
        <MarketClock />
        <Freshness clock={{ receivedAt: null }}>
          <span>자료를 기다립니다</span>
        </Freshness>
      </>,
    );
    expect(screen.getByTestId("topbar-clock").textContent).toContain("정규장");
    expect(screen.getByLabelText("장 상태").textContent).toBe("정규장");
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");

    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });

  test("주말 open override에서 20:00 이후에는 휴장이 아니라 장 마감으로 표시한다", () => {
    const sat2005Ms = Date.parse("2026-11-07T20:05:00+09:00");
    vi.setSystemTime(sat2005Ms);
    const sat2005Sec = Math.floor(sat2005Ms / 1000);
    const satClose = kstSec("2026-11-07T19:59:47");
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    expect(resolveMarketFreshnessView({ phase: "closed", receivedAt: satClose, failed: false }, sat2005Sec, false)).toEqual({
      kind: "closed",
      text: "장 마감 · 11/07 마감 기준",
    });

    renderWithQuery(
      <>
        <TopbarClock />
        <MarketClock />
        <Freshness clock={{ receivedAt: satClose, live: false }}>
          <span>장 마감 · 11/07 마감 기준</span>
        </Freshness>
      </>,
    );
    expect(screen.getByTestId("topbar-clock").textContent).toContain("장 마감");
    expect(screen.getByTestId("topbar-clock").textContent).not.toContain("휴장");
    expect(screen.getByLabelText("장 상태").textContent).toBe("장 마감");
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("closed");
  });

  test("주말·공휴일 초기 로딩(receivedAt=null)에서는 data-tone=closed 대신 ok를 유지한다", () => {
    const sunMs = Date.parse("2026-12-06T19:11:00+09:00");
    vi.setSystemTime(sunMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    render(
      <Freshness clock={{ receivedAt: null }}>
        <span>자료를 기다립니다</span>
      </Freshness>,
    );
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");
  });
});

describe("F4·F22: 영업일 08:00 장 시작 전환 및 장중 재조회 실패 시 신선도 stale 유지", () => {
  test("영업일(serverClosed=false) 08:00 장 시작 전환과 장중 재조회 500 실패로 캐시 phase=closed가 남아도 장전/정규장과 받지 못함(stale) 경고를 유지한다", () => {
    const openMs = Date.parse("2026-11-09T08:02:00+09:00");
    vi.setSystemTime(openMs);
    const openSec = Math.floor(openMs / 1000);
    const prevClose = kstSec("2026-11-06T19:59:47");
    const resolved = { phase: "closed" as const, receivedAt: prevClose, failed: true };
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    const preMarketView = resolveMarketFreshnessView(resolved, openSec, false);
    expect(preMarketView).toEqual({ kind: "live", phase: "preMarket", sessionLabel: "장전", receivedAt: prevClose });

    const intradaySec = kstSec("2026-11-09T10:05:00");
    expect(resolveMarketFreshnessView(resolved, intradaySec, false)).toEqual({
      kind: "live",
      phase: "regular",
      sessionLabel: "정규장",
      receivedAt: prevClose,
    });

    renderWithQuery(
      <>
        <TopbarClock />
        <Freshness clock={{ receivedAt: resolved.receivedAt, live: undefined, failed: resolved.failed }}>
          <span>장전</span>
        </Freshness>
      </>,
    );
    expect(screen.getByTestId("topbar-clock").textContent).toContain("장전");
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });
});

describe("F9: 하단 StatusBar MarketClock은 휴장 달력과 주말 open override를 반영한다", () => {
  test("평일 공휴일과 주말에는 휴장, 주말 open override에는 정규장을 보인다", () => {
    const holidayMs = Date.parse("2026-11-09T10:00:00+09:00");
    vi.setSystemTime(holidayMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    const { rerender } = render(<MarketClock />);
    expect(screen.getByLabelText("장 상태").textContent).toBe("휴장");

    const satMs = Date.parse("2026-11-07T10:00:00+09:00");
    vi.setSystemTime(satMs);
    useServerModeStore.setState({ kind: "local", marketClosedToday: false });
    useRealtimeStore.setState({
      connection: { socket: "open", status: { realtime: "live", since: Math.floor(satMs / 1000), backfilling: false, marketClosedToday: false } },
    });
    rerender(<MarketClock />);
    expect(screen.getByLabelText("장 상태").textContent).toBe("정규장");
  });
});
