// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import type { MarketNetLeaders } from "../../api/generated/MarketNetLeaders";
import type { NetLeaderInvestor } from "../../api/generated/NetLeaderInvestor";
import { useServerClock } from "../../api/serverClock";
import { useServerCalendarStore, useServerModeStore } from "../../api/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { InvestorsSection } from "./InvestorsSection";
import { NET_LEADERS_WAITING_TITLE } from "./netLeadersView";

const MARKET_COUNT = 2;

function Investors() {
  return <InvestorsSection enabled />;
}

function makeRow(index: number, prefix: string): MarketNetLeaderRow {
  return {
    code: `${prefix}${String(index).padStart(3, "0")}`,
    name: `종목${prefix}-${index + 1}`,
    netEok: 1000 - index * 100,
    changeRate: 1.5 - index * 0.2,
  };
}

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

function populatedLeaders(investor: NetLeaderInvestor = "foreign", count = 5): MarketNetLeaders {
  return {
    investor,
    period: "1",
    receivedAt: Math.floor(Date.now() / 1000),
    source: "kiwoom",
    kospi: {
      netBuy: Array.from({ length: count }, (_, idx) => makeRow(idx, "001")),
      netSell: Array.from({ length: count }, (_, idx) => makeRow(idx, "002")),
    },
    kosdaq: {
      netBuy: Array.from({ length: count }, (_, idx) => makeRow(idx, "091")),
      netSell: Array.from({ length: count }, (_, idx) => makeRow(idx, "092")),
    },
  };
}

function renderSection(ui: ReactNode) {
  installDomShims();
  vi.stubGlobal("IntersectionObserver", undefined);
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/market"]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

function stubNetLeaders(resolver: (investor: NetLeaderInvestor) => MarketNetLeaders) {
  stubFetch((call) => {
    if (call.pathname === "/api/market-overview/net-leaders") {
      const investor = (call.url.searchParams.get("investor") ?? "foreign") as NetLeaderInvestor;
      return { body: resolver(investor) };
    }
    return { status: 503, body: {} };
  });
}

async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

function expectEmptyMarkets(container: HTMLElement) {
  expect(container.querySelector('.ui-state[data-kind="waiting"]')).toBeNull();
  const cols = container.querySelectorAll("section.iv-market");
  expect(cols).toHaveLength(MARKET_COUNT);
  for (const col of cols) {
    const empty = col.querySelector('.ui-state[data-kind="none"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain("종목이 없습니다");
  }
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

describe("InvestorsSection", () => {
  test("거래일 09:07에 네 목록이 모두 비어 있으면 단일 대기 안내를 보이고 아이콘과 목록을 그리지 않는다", async () => {
    vi.setSystemTime(new Date("2026-12-22T09:07:00+09:00"));
    stubNetLeaders((investor) => emptyLeaders(investor));

    const { unmount, client } = renderSection(<Investors />);
    try {
      await flushQueries();

      const container = screen.getByTestId("net-leaders");
      const state = container.querySelector('.ui-state[data-kind="waiting"]');
      expect(state).not.toBeNull();
      expect(state?.querySelector(".ui-state-title")?.textContent).toBe(NET_LEADERS_WAITING_TITLE);
      expect(state?.textContent).toContain("대기 중");
      expect(state?.querySelector(".ui-state-icon")).toBeNull();
      expect(container.querySelectorAll("section.iv-market")).toHaveLength(0);
      expect(container.textContent).not.toContain("사고팔았습니다");
    } finally {
      client.clear();
      unmount();
    }
  });

  test("거래일 15:25 동시호가 구간에서 네 목록이 모두 비어 있으면 대기 안내를 유지한다", async () => {
    vi.setSystemTime(new Date("2026-12-22T15:25:00+09:00"));
    stubNetLeaders((investor) => emptyLeaders(investor));

    const { unmount, client } = renderSection(<Investors />);
    try {
      await flushQueries();

      const container = screen.getByTestId("net-leaders");
      expect(container.querySelector('.ui-state[data-kind="waiting"]')).not.toBeNull();
      expect(container.querySelectorAll("section.iv-market")).toHaveLength(0);
    } finally {
      client.clear();
      unmount();
    }
  });

  test.each([
    { label: "장 마감 뒤 16:00", iso: "2026-12-22T16:00:00+09:00", closedToday: null },
    { label: "휴장일 09:07", iso: "2026-12-22T09:07:00+09:00", closedToday: true },
    { label: "주말 09:07", iso: "2026-12-20T09:07:00+09:00", closedToday: null },
  ])("$label에 네 목록이 모두 비어 있으면 시장마다 종목이 없습니다를 보인다", async ({ iso, closedToday }) => {
    vi.setSystemTime(new Date(iso));
    useServerModeStore.setState({ kind: "local", marketClosedToday: closedToday });
    stubNetLeaders((investor) => emptyLeaders(investor));

    const { unmount, client } = renderSection(<Investors />);
    try {
      await flushQueries();
      expectEmptyMarkets(screen.getByTestId("net-leaders"));
    } finally {
      client.clear();
      unmount();
    }
  });

  test("거래 시간 변경일(10:00~16:30)에는 09:30에 종목이 없습니다, 16:00에 대기 안내를 보인다", async () => {
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261222": { openMinute: 10 * 60, closeMinute: 16 * 60 + 30 } },
    });
    stubNetLeaders((investor) => emptyLeaders(investor));

    vi.setSystemTime(new Date("2026-12-22T09:30:00+09:00"));
    const beforeOpen = renderSection(<Investors />);
    try {
      await flushQueries();
      expectEmptyMarkets(screen.getByTestId("net-leaders"));
    } finally {
      beforeOpen.client.clear();
      beforeOpen.unmount();
    }

    vi.setSystemTime(new Date("2026-12-22T16:00:00+09:00"));
    const duringExtended = renderSection(<Investors />);
    try {
      await flushQueries();
      const container = screen.getByTestId("net-leaders");
      expect(container.querySelector('.ui-state[data-kind="waiting"]')).not.toBeNull();
      expect(container.querySelectorAll("section.iv-market")).toHaveLength(0);
    } finally {
      duringExtended.client.clear();
      duringExtended.unmount();
    }
  });

  test("거래일 09:32에 한 목록에만 종목이 있어도 목록을 유지하고 대기 안내를 보이지 않는다", async () => {
    vi.setSystemTime(new Date("2026-12-22T09:32:00+09:00"));
    stubNetLeaders((investor) => ({
      ...emptyLeaders(investor),
      kospi: { netBuy: [makeRow(0, "005")], netSell: [] },
    }));

    const { unmount, client } = renderSection(<Investors />);
    try {
      await flushQueries();

      const container = screen.getByTestId("net-leaders");
      expect(container.querySelector('.ui-state[data-kind="waiting"]')).toBeNull();
      const cols = container.querySelectorAll("section.iv-market");
      expect(cols).toHaveLength(MARKET_COUNT);
      expect(cols[0]?.querySelectorAll('button.iv-leader[data-side="buy"]')).toHaveLength(1);
      expect(cols[0]?.querySelectorAll('button.iv-leader[data-side="sell"]')).toHaveLength(0);
      expect(cols[0]?.textContent).toContain("종목005-1");
      expect(cols[0]?.querySelector('[aria-label="판 종목"]')?.textContent).toContain("종목이 없습니다");
      expect(cols[1]?.querySelector('.ui-state[data-kind="none"]')?.textContent).toContain("종목이 없습니다");
    } finally {
      client.clear();
      unmount();
    }
  });

  test("거래일 09:32에 외국인은 판 종목과 산 종목이 5개씩이고 기관이 비어 있으면 기관 전체 선택 시 단일 대기 안내로 바뀐다", async () => {
    vi.setSystemTime(new Date("2026-12-22T09:32:00+09:00"));
    stubNetLeaders((investor) => (investor === "foreign" ? populatedLeaders("foreign", 5) : emptyLeaders(investor)));

    const { unmount, client } = renderSection(<Investors />);
    try {
      await flushQueries();

      const foreignContainer = screen.getByTestId("net-leaders");
      const cols = foreignContainer.querySelectorAll("section.iv-market");
      expect(cols).toHaveLength(2);
      for (const col of cols) {
        expect(col.querySelectorAll('button.iv-leader[data-side="buy"]')).toHaveLength(5);
        expect(col.querySelectorAll('button.iv-leader[data-side="sell"]')).toHaveLength(5);
      }

      fireEvent.click(screen.getByRole("button", { name: /^기관 전체/ }));
      await flushQueries();

      const instContainer = screen.getByTestId("net-leaders");
      expect(instContainer.querySelector('.ui-state[data-kind="waiting"]')?.textContent).toContain(NET_LEADERS_WAITING_TITLE);
      expect(instContainer.querySelectorAll("section.iv-market")).toHaveLength(0);
    } finally {
      client.clear();
      unmount();
    }
  });

  test("15:29:59 대기 상태에서 1초 지나 15:30:00이 되면 종목이 없습니다로 자동 전환된다", async () => {
    vi.setSystemTime(new Date("2026-12-22T15:29:59+09:00"));
    stubNetLeaders((investor) => emptyLeaders(investor));

    const { unmount, client } = renderSection(<Investors />);
    try {
      await flushQueries();

      expect(screen.getByTestId("net-leaders").querySelector('.ui-state[data-kind="waiting"]')).not.toBeNull();
      expect(screen.getByTestId("net-leaders").querySelectorAll("section.iv-market")).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expectEmptyMarkets(screen.getByTestId("net-leaders"));
    } finally {
      client.clear();
      unmount();
    }
  });
});
