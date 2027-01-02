import { describe, expect, it } from "vitest";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import {
  buildProgramKindRows,
  buildProgramSymbolRows,
  buildProgramTimeRows,
  buildWhaleProgramGroups,
  capFlowSymbols,
  classifyScatterQuadrant,
  filterWhaleEvents,
  isStreamFrozen,
  WHALE_BIG_TRADE_WON,
} from "./flowModel";
import { formatSignedNumber } from "../../lib/format";

describe("phone-flow domain model", () => {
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

  it("groups whale and program pairs in fixed order, and omits empty groups", () => {
    const model = buildWhaleProgramGroups([
      { symbol: "005930", name: "삼성전자", whaleNetMillionWon: 1200, programNetMillionWon: 900 },
      { symbol: "000660", name: "SK하이닉스", whaleNetMillionWon: 3100, programNetMillionWon: 1500 },
      { symbol: "035420", name: "NAVER", whaleNetMillionWon: -2800, programNetMillionWon: -1900 },
      { symbol: "068270", name: "셀트리온", whaleNetMillionWon: 1800, programNetMillionWon: -950 },
    ]);

    expect(model.totalCount).toBe(4);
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
    expect(buildWhaleProgramGroups([])).toEqual({ groups: [], totalCount: 0 });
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

  it("builds program kind rows for both markets with a sum only when both are known", () => {
    const flowCard: MarketOverviewFlowCard = {
      context: { market: "kospi", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      period: "5",
      investors: { status: "ok", value: [] },
      program: {
        status: "ok",
        value: [{ date: "2026-11-09", arbitrageEok: -210, nonArbitrageEok: 2140, totalEok: 1930 }],
      },
    };

    const rows = buildProgramKindRows({ flowCard, intraday: undefined }, { flowCard: undefined, intraday: undefined });
    expect(rows.map((row) => [row.label, row.kospiEok, row.kosdaqEok, row.sumEok])).toEqual([
      ["전체", 1930, null, null],
      ["비차익", 2140, null, null],
      ["차익", -210, null, null],
    ]);
    expect(buildProgramKindRows({ flowCard, intraday: undefined }, { flowCard, intraday: undefined })[0]?.sumEok).toBe(3860);
  });

  it("picks the latest program point and the points at 10:00, 09:30 and 09:00", () => {
    const at = (clock: string) => Date.parse(`2026-11-09T${clock}:00+09:00`) / 1000;
    const point = (clock: string, programEok: number) => ({
      at: at(clock),
      individualEok: null,
      foreignEok: null,
      institutionEok: null,
      programEok,
    });
    const intraday: MarketOverviewIntradayFlow = {
      context: { market: "kospi", phase: "regular", receivedAt: at("10:24"), source: "kiwoom" },
      day: "2026-11-09",
      points: [point("09:00", -60), point("10:24", 1230), point("09:29", 410), point("09:59", 980), point("10:10", 1100)],
    };

    expect(buildProgramTimeRows(intraday).map((row) => [row.at, row.totalEok])).toEqual([
      [at("10:24"), 1230],
      [at("09:59"), 980],
      [at("09:29"), 410],
      [at("09:00"), -60],
    ]);
    expect(buildProgramTimeRows(undefined)).toEqual([]);
  });

  it("keeps only watchlist symbols with program amounts", () => {
    const micro = new Map<string, number>([
      ["005930", 1200],
      ["000660", 6400],
    ]);
    expect(buildProgramSymbolRows(["005930", "035420"], micro, (code) => code)).toEqual([
      { symbol: "005930", name: "005930", netEok: 12 },
    ]);
  });

  it("signs table numbers with a minus sign and leaves a rounded zero unsigned", () => {
    expect(formatSignedNumber(1930, 0)).toBe("+1,930");
    expect(formatSignedNumber(-0.04, 1)).toBe("0.0");
    expect(formatSignedNumber(-3.46, 1)).toBe("−3.5");
  });

  it("freezes stream when manually paused or while pressing the list", () => {
    expect(isStreamFrozen({ manualPaused: false, pressing: false })).toBe(false);
    expect(isStreamFrozen({ manualPaused: true, pressing: false })).toBe(true);
    expect(isStreamFrozen({ manualPaused: false, pressing: true })).toBe(true);
    expect(isStreamFrozen({ manualPaused: true, pressing: true })).toBe(true);
  });
});
