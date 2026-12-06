import { describe, expect, it } from "vitest";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import {
  buildProgramOverview,
  buildProgramSymbolBars,
  buildScatterPlot,
  capFlowSymbols,
  classifyScatterQuadrant,
  isStreamFrozen,
  resolveFlowSection,
} from "./flowModel";

describe("phone-flow domain model", () => {
  it("resolves section ids with whale fallback", () => {
    expect(resolveFlowSection("whale")).toBe("whale");
    expect(resolveFlowSection("program")).toBe("program");
    expect(resolveFlowSection("investors")).toBe("investors");
    expect(resolveFlowSection("brokers")).toBe("brokers");
    expect(resolveFlowSection("unknown")).toBe("whale");
    expect(resolveFlowSection(null)).toBe("whale");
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

  it("classifies scatter quadrants strictly so diverged and zero remain flat gray", () => {
    expect(classifyScatterQuadrant(150, 200)).toEqual({ quadrant: "both_buy", tone: "up" });
    expect(classifyScatterQuadrant(-120, -80)).toEqual({ quadrant: "both_sell", tone: "down" });
    expect(classifyScatterQuadrant(150, -80)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(-150, 80)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(150, 0)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(0, 80)).toEqual({ quadrant: "diverged", tone: "flat" });
    expect(classifyScatterQuadrant(0, 0)).toEqual({ quadrant: "diverged", tone: "flat" });
  });

  it("positions scatter points inside bounds and scales circle radius by turnover", () => {
    const layout = buildScatterPlot(
      [
        { symbol: "000660", name: "SK하이닉스", whaleNetMillionWon: 4000, programNetMillionWon: 3000, turnoverMillionWon: 900_000 },
        { symbol: "005930", name: "삼성전자", whaleNetMillionWon: 1000, programNetMillionWon: 1000, turnoverMillionWon: 100_000 },
        { symbol: "035420", name: "NAVER", whaleNetMillionWon: -2000, programNetMillionWon: -1500, turnoverMillionWon: 250_000 },
        { symbol: "068270", name: "셀트리온", whaleNetMillionWon: 2500, programNetMillionWon: -1200, turnoverMillionWon: 400_000 },
      ],
      358,
      200,
    );

    expect(layout.counts).toEqual({ bothBuy: 2, bothSell: 1, diverged: 1 });
    const bySymbol = new Map(layout.points.map((point) => [point.symbol, point]));
    const hynix = bySymbol.get("000660");
    const samsung = bySymbol.get("005930");
    const naver = bySymbol.get("035420");
    const celltrion = bySymbol.get("068270");

    expect(hynix).toBeDefined();
    expect(samsung).toBeDefined();
    expect(naver).toBeDefined();
    expect(celltrion).toBeDefined();
    if (!hynix || !samsung || !naver || !celltrion) return;

    expect(hynix.cx).toBeGreaterThan(layout.centerX);
    expect(hynix.cy).toBeLessThan(layout.centerY);
    expect(hynix.radius).toBeGreaterThan(samsung.radius);
    expect(hynix.labelAnchor).toBe("end");

    expect(naver.cx).toBeLessThan(layout.centerX);
    expect(naver.cy).toBeGreaterThan(layout.centerY);
    expect(naver.tone).toBe("down");

    expect(celltrion.quadrant).toBe("diverged");
    expect(celltrion.tone).toBe("flat");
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

  it("orders program symbol bars by absolute net amount descending and includes active symbol fallback", () => {
    const micro = new Map<string, number>([
      ["005930", 1200],
      ["035420", -3500],
    ]);
    const bars = buildProgramSymbolBars(
      ["005930", "035420"],
      micro,
      { symbol: "000660", netAmountMillionWon: 6400 },
      (code) => ({ "005930": "삼성전자", "035420": "NAVER", "000660": "SK하이닉스" })[code] ?? code,
    );
    expect(bars.map((bar) => ({ symbol: bar.symbol, netEok: bar.netEok, direction: bar.direction }))).toEqual([
      { symbol: "000660", netEok: 64, direction: "up" },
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
