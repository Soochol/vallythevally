// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import * as marketOverview from "../../session/marketOverview";
import * as marketFeed from "../status/marketFeed";
import { FlowCard } from "./FlowCard";
import { PulseCard } from "./PulseCard";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const at = (day: string, clock: string) => Date.parse(`${day}T${clock}:00+09:00`) / 1000;

function makeIntradayFlow(market: Market, day: string, snapshotDay?: string): MarketOverviewIntradayFlow {
  return {
    context: {
      market,
      phase: snapshotDay === undefined ? "regular" : "closed",
      receivedAt: at(day, "15:20"),
      source: "kiwoom",
    },
    day,
    points: [
      {
        at: at(day, "09:15"),
        individualEok: -100n,
        foreignEok: 80n,
        institutionEok: 20n,
        programEok: 50,
      },
      {
        at: at(day, "15:20"),
        individualEok: -420n,
        foreignEok: 400n,
        institutionEok: 20n,
        programEok: 120,
      },
    ],
    ...(snapshotDay === undefined ? {} : { snapshotDay }),
  };
}

function makeIndexCard(market: Market, day: string, snapshotDay?: string): MarketOverviewIndexCard {
  return {
    context: {
      market,
      phase: snapshotDay === undefined ? "regular" : "closed",
      receivedAt: at(day, "15:20"),
      source: "kiwoom",
    },
    index: {
      status: "ok",
      value: {
        code: market === "kospi" ? "001" : "101",
        name: market === "kospi" ? "코스피" : "코스닥",
        level: market === "kospi" ? 2650.0 : 840.0,
        changeRate: 1.2,
        breadth: { rising: 500, flat: 50, falling: 300, upperLimit: 2, lowerLimit: 0 },
        tradeValueEok: 120000,
        volatility: null,
      },
    },
  };
}

function queryResult<T>(data: T) {
  return {
    data,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as never;
}

function stubOverviewHooks(day: string, snapshotDay?: string) {
  vi.spyOn(marketFeed, "useOverviewOn").mockReturnValue(true);
  vi.spyOn(marketOverview, "useMarketIntraday").mockImplementation((market) =>
    queryResult(makeIntradayFlow(market, day, snapshotDay)),
  );
  vi.spyOn(marketOverview, "useMarketIndex").mockImplementation((market) =>
    queryResult(makeIndexCard(market, day, snapshotDay)),
  );
  vi.spyOn(marketOverview, "useMarketIndexBars").mockImplementation(() => queryResult(undefined));
  vi.spyOn(marketOverview, "useMarketFlow").mockImplementation(() => queryResult(undefined));
}

describe("FlowCard and PulseCard snapshot fallback display", () => {
  test("shows basis-date badge and chart aria-label on both cards when snapshotDay is set", () => {
    stubOverviewHooks("2026-11-06", "2026-11-06");

    render(
      <>
        <PulseCard scope="kospi" onScopeChange={vi.fn()} enabled />
        <FlowCard scope="kospi" period="today" unit="day" enabled />
      </>,
    );

    const pulseSection = screen.getByRole("region", { name: "지수 · 누적 순매수" });
    const flowSection = screen.getByRole("region", { name: "누적 순매수" });

    for (const section of [pulseSection, flowSection]) {
      const badge = section.querySelector('[data-testid="snapshot-fallback-badge"]');
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toContain("11/06 마감 기준");
      const chart = section.querySelector('svg[role="img"]');
      expect(chart).not.toBeNull();
      expect(chart?.getAttribute("aria-label")).toBe("코스피 11/06 마감 기준 누적 순매수");
      expect(within(section).queryByText("오늘 쌓인 장중 표본이 없습니다")).toBeNull();
    }
  });

  test("omits basis-date badge and uses today chart aria-label when live", () => {
    stubOverviewHooks("2026-11-09");

    render(
      <>
        <PulseCard scope="kospi" onScopeChange={vi.fn()} enabled />
        <FlowCard scope="kospi" period="today" unit="day" enabled />
      </>,
    );

    const pulseSection = screen.getByRole("region", { name: "지수 · 누적 순매수" });
    const flowSection = screen.getByRole("region", { name: "누적 순매수" });

    for (const section of [pulseSection, flowSection]) {
      expect(section.querySelector('[data-testid="snapshot-fallback-badge"]')).toBeNull();
      const chart = section.querySelector('svg[role="img"]');
      expect(chart).not.toBeNull();
      expect(chart?.getAttribute("aria-label")).toBe("코스피 오늘 누적 순매수");
    }
  });
});
