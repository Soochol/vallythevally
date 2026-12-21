import { describe, expect, it } from "vitest";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import {
  buildProgramOverview,
  buildProgramSymbolBars,
  buildWhaleProgramGroups,
  capFlowSymbols,
  classifyScatterQuadrant,
  filterWhaleEvents,
  FLOW_SECTION_ITEMS,
  formatSignedPairEok,
  isStreamFrozen,
  resolveFlowSection,
  WHALE_BIG_TRADE_WON,
} from "./flowModel";

describe("phone-flow domain model", () => {
  it("resolves 3-tab section ids with legacy brokers and unknown falling back to whale", () => {
    expect(FLOW_SECTION_ITEMS.map((item) => item.id)).toEqual(["whale", "program", "investors"]);
    expect(resolveFlowSection("whale")).toBe("whale");
    expect(resolveFlowSection("program")).toBe("program");
    expect(resolveFlowSection("investors")).toBe("investors");
    expect(resolveFlowSection("brokers")).toBe("whale");
    expect(resolveFlowSection("unknown")).toBe("whale");
    expect(resolveFlowSection(null)).toBe("whale");
    expect(resolveFlowSection(undefined)).toBe("whale");
  });

  it("caps flow symbols at 24 while stripping index codes and duplicates", () => {
    const raw = [
      "IDX:001",
      "IDX:101",
      ...Array.from({ length: 30 }, (_, index) => String(100000 + index)),
      "100000",
      "100001",
    ];
    const capped = capFlowSymbols(raw);
    expect(capped).toHaveLength(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(capped).not.toContain("IDX:001");
    expect(capped).not.toContain("IDX:101");
    expect(new Set(capped).size).toBe(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  });

  it("classifies quadrants strictly so diverged and zero remain flat", () => {
    expect(classifyScatterQuadrant(150, 200)).toEqual({ quadrant: "both_buy", tone: "up" });
    expect(classifyScatterQuadrant(-120, -80)).toEqual({ quadrant: "both_sell", tone: "down" });
    expect(classifyScatterQuadrant(150, -80)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(-150, 80)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(150, 0)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(0, 80)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(0, 0)).toEqual({ quadrant: "diverged", tone: "flat" });
  });

  it("groups whale and program pairs in fixed order, omits empty groups, and scales maxAbs", () => {
    const model = buildWhaleProgramGroups([
      { symbol: "005930", name: "삼성전자", whaleNetMillionWon: 1200, programNetMillionWon: 900 },
      { symbol: "000660", name: "SK하이닉스", whaleNetMillionWon: 3100, programNetMillionWon: 1500 },
      { symbol: "035420", name: "NAVER", whaleNetMillionWon: -2800, programNetMillionWon: -1900 },
      { symbol: "068270", name: "셀트리온", whaleNetMillionWon: 1800, programNetMillionWon: -950 },
    ]);

    expect(model.totalCount).toBe(4);
    expect(model.maxAbsMillionWon).toBe(3100);
    expect(model.groups.map((g) => ({ id: g.id, label: g.label, tone: g.tone }))).toEqual([
      { id: "both_buy", label: "둘 다 매수", tone: "up" },
      { id: "diverged", label: "엇갈림", tone: "flat" },
      { id: "both_sell", label: "둘 다 매도", tone: "down" },
    ]);
    expect(model.groups[0]?.items.map((item) => item.symbol)).toEqual(["000660", "005930"]);
    expect(model.groups[0]?.items[0]).toMatchObject({
      symbol: "000660",
      whaleNetEok: 31,
      programNetEok: 15,
      whaleDirection: "up",
      programDirection: "up",
    });
    expect(model.groups[1]?.items[0]).toMatchObject({
      symbol: "068270",
      whaleDirection: "up",
      programDirection: "down",
    });

    const buyOnly = buildWhaleProgramGroups([
      { symbol: "000660", name: "SK하이닉스", whaleNetMillionWon: 1000, programNetMillionWon: 500 },
    ]);
    expect(buyOnly.groups.map((g) => g.id)).toEqual(["both_buy"]);
    expect(buildWhaleProgramGroups([])).toEqual({ groups: [], maxAbsMillionWon: 1, totalCount: 0 });
  });

  it("formats signed eok values for pair rows", () => {
    expect(formatSignedPairEok(31)).toBe("+31.0억");
    expect(formatSignedPairEok(-9.5)).toBe("−9.5억");
    expect(formatSignedPairEok(0)).toBe("0.0억");
    expect(formatSignedPairEok(1250)).toBe("+1,250억");
  });

  it("filters whale events by watchlist scope and minimum amount", () => {
    const events: readonly WhaleEvent[] = [
      { id: 1, at: 100, symbol: "000660", side: "buy", price: 200_000, quantity: 1750, amountWon: 350_000_000 },
      { id: 2, at: 101, symbol: "005930", side: "sell", price: 70_000, quantity: 1000, amountWon: 70_000_000 },
      { id: 3, at: 102, symbol: "035420", side: "buy", price: 200_000, quantity: 600, amountWon: 120_000_000 },
    ];
    const watchlist = new Set(["000660", "005930"]);

    expect(filterWhaleEvents(events, "mine", watchlist, 0).map((ev) => ev.id)).toEqual([1, 2]);
    expect(filterWhaleEvents(events, "all", watchlist, 100_000_000).map((ev) => ev.id)).toEqual([1, 3]);
    expect(filterWhaleEvents(events, "mine", watchlist, WHALE_BIG_TRADE_WON).map((ev) => ev.id)).toEqual([1]);
  });

  it("builds program overview with total, non-arbitrage, arbitrage KPIs and intraday line", () => {
    const flowCard: MarketOverviewFlowCard = {
      context: { market: "kospi", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      period: "5",
      investors: { status: "ok", value: [] },
      program: {
        status: "ok",
        value: [
          { date: "2026-11-06", arbitrageEok: -100, nonArbitrageEok: 600, totalEok: 500 },
          { date: "2026-11-09", arbitrageEok: -210, nonArbitrageEok: 2140, totalEok: 1930 },
        ],
      },
    };
    const intraday: MarketOverviewIntradayFlow = {
      context: { market: "kospi", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      day: "2026-11-09",
      points: [
        { at: 1_764_205_200, individualEok: null, foreignEok: null, institutionEok: null, programEok: 1200 },
        { at: 1_764_205_140, individualEok: null, foreignEok: null, institutionEok: null, programEok: 500 },
        { at: 1_764_205_260, individualEok: null, foreignEok: null, institutionEok: null, programEok: 1930 },
      ],
    };

    const overview = buildProgramOverview(flowCard, intraday);
    expect(overview.kpis).toEqual({ totalEok: 1930, nonArbitrageEok: 2140, arbitrageEok: -210 });
    expect(overview.lineValues).toEqual([500, 1200, 1930]);
    expect(overview.direction).toBe("up");
  });

  it("orders watchlist program symbol bars by absolute net amount descending without active-symbol injection", () => {
    const micro = new Map<string, number>([
      ["005930", 1200],
      ["035420", -3500],
      ["000660", 6400],
    ]);
    const bars = buildProgramSymbolBars(
      ["005930", "035420"],
      micro,
      (code) => ({ "005930": "삼성전자", "035420": "NAVER", "000660": "SK하이닉스" })[code] ?? code,
    );
    expect(bars.map((bar) => ({ symbol: bar.symbol, netEok: bar.netEok, direction: bar.direction }))).toEqual([
      { symbol: "035420", netEok: -35, direction: "down" },
      { symbol: "005930", netEok: 12, direction: "up" },
    ]);
  });

  it("freezes stream when manually paused or while pressing the list", () => {
    expect(isStreamFrozen({ manualPaused: false, pressing: false })).toBe(false);
    expect(isStreamFrozen({ manualPaused: true, pressing: false })).toBe(true);
    expect(isStreamFrozen({ manualPaused: false, pressing: true })).toBe(true);
    expect(isStreamFrozen({ manualPaused: true, pressing: true })).toBe(true);
  });
});
