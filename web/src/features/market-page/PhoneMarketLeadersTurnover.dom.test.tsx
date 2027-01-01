// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MarketNetLeaders } from "../../api/generated/MarketNetLeaders";
import type { NetLeaderInvestor } from "../../api/generated/NetLeaderInvestor";
import { useServerClock } from "../../api/serverClock";
import { useServerCalendarStore, useServerModeStore } from "../../api/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { NET_LEADERS_WAITING_TITLE } from "./netLeadersView";
import { PhoneLeadersBlock } from "./PhoneMarketLeadersTurnover";

function emptyLeaders(investor: NetLeaderInvestor = "foreign"): MarketNetLeaders {
  return {
    investor,
    period: "1",
    receivedAt: Math.floor(Date.now() / 1000),
    source: "kiwoom",
    kospi: { netBuy: [], netSell: [] },
    kosdaq: { netBuy: [], netSell: [] },
  };
}

function renderPhoneLeaders(resolver: (investor: NetLeaderInvestor) => MarketNetLeaders) {
  installDomShims();
  stubFetch((call) => {
    if (call.pathname === "/api/market-overview/net-leaders") {
      const investor = (call.url.searchParams.get("investor") ?? "foreign") as NetLeaderInvestor;
      return { body: resolver(investor) };
    }
    return { status: 503, body: {} };
  });
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/market"]}>
        <PhoneLeadersBlock spotMarket="kospi" showSpotSwitch onSpotMarketChange={() => {}} enabled />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
  useRealtimeStore.setState({ connection: { socket: "connecting" } });
  useKiwoomLinkStore.setState({
    status: null,
    kiwoom: null,
    source: null,
    pushes: 0,
    sourcePushes: 0,
    sourceRevision: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

resetDomAfterEach();

describe("PhoneLeadersBlock", () => {
  test("거래일 09:07에 네 목록이 모두 비어 있으면 대기 안내를 보인다", async () => {
    vi.setSystemTime(new Date("2026-12-22T09:07:00+09:00"));
    const { unmount, client } = renderPhoneLeaders((investor) => emptyLeaders(investor));
    try {
      await flushQueries();

      const block = screen.getByTestId("phone-net-leaders");
      const state = block.querySelector('.ui-state[data-kind="waiting"]');
      expect(state).not.toBeNull();
      expect(state?.querySelector(".ui-state-title")?.textContent).toBe(NET_LEADERS_WAITING_TITLE);
      expect(state?.textContent).toContain("대기 중");
      expect(state?.querySelector(".ui-state-icon")).toBeNull();
    } finally {
      client.clear();
      unmount();
    }
  });

  test("장 마감 뒤 16:00에 네 목록이 모두 비어 있으면 종목이 없습니다를 보인다", async () => {
    vi.setSystemTime(new Date("2026-12-22T16:00:00+09:00"));
    const { unmount, client } = renderPhoneLeaders((investor) => emptyLeaders(investor));
    try {
      await flushQueries();

      const block = screen.getByTestId("phone-net-leaders");
      expect(block.querySelector('.ui-state[data-kind="waiting"]')).toBeNull();
      const empty = block.querySelector('.ui-state[data-kind="none"]');
      expect(empty).not.toBeNull();
      expect(empty?.textContent).toContain("종목이 없습니다");
    } finally {
      client.clear();
      unmount();
    }
  });

  test("거래일 09:32에 코스닥에만 종목이 있으면 코스피 선택 화면은 대기 대신 종목이 없습니다를 보인다", async () => {
    vi.setSystemTime(new Date("2026-12-22T09:32:00+09:00"));
    const { unmount, client } = renderPhoneLeaders((investor) => ({
      ...emptyLeaders(investor),
      kosdaq: {
        netBuy: [{ code: "247540", name: "에코프로비엠", netEok: 420, changeRate: 2.1 }],
        netSell: [],
      },
    }));
    try {
      await flushQueries();

      const block = screen.getByTestId("phone-net-leaders");
      expect(block.querySelector('.ui-state[data-kind="waiting"]')).toBeNull();
      const empty = block.querySelector('.ui-state[data-kind="none"]');
      expect(empty).not.toBeNull();
      expect(empty?.textContent).toContain("종목이 없습니다");
    } finally {
      client.clear();
      unmount();
    }
  });
});
