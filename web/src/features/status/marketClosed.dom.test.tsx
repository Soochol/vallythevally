// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useRealtimeStore } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { resetDomAfterEach } from "../../test/domSetup";
import { DataAgeNote, STALE_NOTE } from "../data-age/DataAgeNote";
import { resolveMarketFreshnessView, weekendOpenDayOf } from "../market-page/MarketPage";
import { Freshness } from "../pages/Freshness";
import { MarketClock } from "./MarketClock";
import { resolveMarketClosedToday } from "./marketClosed";

const kstSec = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

beforeEach(() => {
  vi.useFakeTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local", marketClosedToday: false, marketClosedDay: null });
  useRealtimeStore.setState({ connection: { socket: "closed" } });
});

afterEach(() => {
  vi.useRealTimers();
});

resetDomAfterEach();

describe("F3: 휴장 상태 자정 전환 및 WS 최신값 우선", () => {
  test("부팅 시 휴장(modeClosed=true)이었어도 WS가 marketClosedToday=false를 내리면 즉시 해제된다", () => {
    const mon = kstSec("2026-12-07T08:05:00");
    expect(resolveMarketClosedToday(false, true, "2026-12-06", mon)).toBe(false);
    expect(resolveMarketClosedToday(false, true, "2026-12-07", mon)).toBe(false);
  });

  test("공개 모드처럼 WS 값이 없을 때도 KST 자정을 넘으면 부팅 휴장 플래그가 풀린다", () => {
    const sun = kstSec("2026-12-06T23:59:00");
    const mon = kstSec("2026-12-07T08:10:00");
    expect(resolveMarketClosedToday(undefined, true, "2026-12-06", sun)).toBe(true);
    expect(resolveMarketClosedToday(undefined, true, "2026-12-06", mon)).toBe(false);
  });

  test("자정 넘어 영업일에 WS가 marketClosedToday=false를 내리면 DataAgeNote·Freshness 지연 경고가 정상 동작한다", () => {
    const monMs = Date.parse("2026-12-07T09:10:00+09:00");
    vi.setSystemTime(monMs);
    const monSec = Math.floor(monMs / 1000);
    useServerModeStore.setState({ kind: "local", marketClosedToday: true, marketClosedDay: "2026-12-06" });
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
});

describe("F4·F11: 시장 종합 장 시작 전환·재조회 실패·주말 open override·초기 로딩", () => {
  test("평일 08:00 장 시작 직후나 재조회 실패로 phase=closed가 남아도 휴장으로 오표시하지 않고 stale 경고를 띄운다", () => {
    const openMs = Date.parse("2026-11-09T08:02:00+09:00");
    vi.setSystemTime(openMs);
    const openSec = Math.floor(openMs / 1000);
    const prevClose = kstSec("2026-11-06T19:59:47");
    const resolved = { phase: "closed" as const, receivedAt: prevClose, failed: true };

    const view = resolveMarketFreshnessView(resolved, openSec, false, false);
    expect(view.kind).toBe("live");
    if (view.kind === "live") {
      expect(view.sessionLabel).toBe("장전");
    }

    render(
      <Freshness clock={{ receivedAt: resolved.receivedAt, weekendOpenDay: weekendOpenDayOf(resolved), failed: resolved.failed }}>
        <span>장전</span>
      </Freshness>,
    );
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });

  test("주말 open override에서 서버가 phase=regular와 당일 receivedAt을 주면 휴장으로 덮지 않고 ok/정규장을 유지한다", () => {
    const satMs = Date.parse("2026-11-07T10:00:00+09:00");
    vi.setSystemTime(satMs);
    const satSec = Math.floor(satMs / 1000);
    const resolved = { phase: "regular" as const, receivedAt: satSec - 10, failed: false };

    const view = resolveMarketFreshnessView(resolved, satSec, false, undefined);
    expect(view).toEqual({ kind: "live", phase: "regular", sessionLabel: "정규장", receivedAt: satSec - 10 });

    render(
      <Freshness clock={{ receivedAt: resolved.receivedAt, weekendOpenDay: weekendOpenDayOf(resolved), failed: false }}>
        <span>정규장</span>
      </Freshness>,
    );
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");
  });

  test("주말·공휴일 초기 로딩(receivedAt=null)에서는 data-tone=closed 대신 ok를 유지한다", () => {
    const sunMs = Date.parse("2026-12-06T19:11:00+09:00");
    vi.setSystemTime(sunMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true, marketClosedDay: "2026-12-06" });

    render(
      <Freshness clock={{ receivedAt: null }}>
        <span>자료를 기다립니다</span>
      </Freshness>,
    );
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");
  });
});

describe("F9: 하단 StatusBar MarketClock은 휴장 달력과 주말 open override를 반영한다", () => {
  test("평일 공휴일과 주말에는 휴장, 주말 open override에는 정규장을 보인다", () => {
    const holidayMs = Date.parse("2026-11-09T10:00:00+09:00");
    vi.setSystemTime(holidayMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true, marketClosedDay: "2026-11-09" });

    const { rerender } = render(<MarketClock />);
    expect(screen.getByLabelText("장 상태").textContent).toBe("휴장");

    const satMs = Date.parse("2026-11-07T10:00:00+09:00");
    vi.setSystemTime(satMs);
    useServerModeStore.setState({ kind: "local", marketClosedToday: false, marketClosedDay: null });
    useRealtimeStore.setState({
      connection: { socket: "open", status: { realtime: "live", since: Math.floor(satMs / 1000), backfilling: false, marketClosedToday: false } },
    });
    rerender(<MarketClock />);
    expect(screen.getByLabelText("장 상태").textContent).toBe("정규장");
  });
});
