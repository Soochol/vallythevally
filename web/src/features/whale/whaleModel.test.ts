import { expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import {
  buildWhaleDaySummaries,
  createWhaleClearCutoff,
  filterWhaleEvents,
  fitWhaleTableColumns,
  isWhaleEventAfterCutoff,
  selectWhaleRows,
  toWhaleDaySummary,
  WHALE_MIN_PRESETS,
} from "./whaleModel";

const sample = (overrides: Partial<WhaleEvent>): WhaleEvent => ({
  id: 1,
  at: 1_764_205_200,
  symbol: "005930",
  side: "buy",
  price: 78_000,
  quantity: 1_000,
  amountWon: 100_000_000,
  ...overrides,
});

const summaryOf = (overrides: Partial<WhaleStockSummary>): WhaleStockSummary => ({
  symbol: "005930",
  buyCount: 1,
  sellCount: 0,
  buyWon: 100_000_000,
  sellWon: 0,
  netWon: 100_000_000,
  maxBuyWon: 100_000_000,
  maxSellWon: 0,
  lastPrice: 78_000,
  lastAt: 1_764_205_200,
  ...overrides,
});

test("최소 금액 프리셋은 1천만~5억+ 여섯 단계다", () => {
  expect(WHALE_MIN_PRESETS.map((p) => [p.label, p.minWon])).toEqual([
    ["1천", 10_000_000],
    ["3천", 30_000_000],
    ["5천", 50_000_000],
    ["1억", 100_000_000],
    ["3억", 300_000_000],
    ["5억+", 500_000_000],
  ]);
});

test("금액·방향·검색어·집중 종목으로 필터링한다", () => {
  const events: WhaleEvent[] = [
    sample({ id: 1, symbol: "005930", side: "buy", amountWon: 15_000_000 }),
    sample({ id: 2, symbol: "005930", side: "sell", amountWon: 120_000_000 }),
    sample({ id: 3, symbol: "000660", side: "buy", amountWon: 250_000_000 }),
  ];
  const names: Record<string, string> = { "005930": "삼성전자", "000660": "SK하이닉스" };
  const nameOf = (code: string) => names[code] ?? code;

  expect(filterWhaleEvents(events, { minWon: 10_000_000, side: "all", query: "", focusedSymbol: null, nameOf })).toHaveLength(3);
  expect(filterWhaleEvents(events, { minWon: 100_000_000, side: "all", query: "", focusedSymbol: null, nameOf })).toHaveLength(2);
  expect(filterWhaleEvents(events, { minWon: 10_000_000, side: "buy", query: "하이닉스", focusedSymbol: null, nameOf }).map((e) => e.id)).toEqual([3]);
  expect(filterWhaleEvents(events, { minWon: 10_000_000, side: "all", query: "005930", focusedSymbol: null, nameOf }).map((e) => e.id)).toEqual([1, 2]);
  expect(filterWhaleEvents(events, { minWon: 10_000_000, side: "all", query: "", focusedSymbol: "005930", nameOf }).map((e) => e.id)).toEqual([1, 2]);
});

test("순매수·횟수·총대금 정렬은 종목당 최신 대표 체결 1행으로 집약하고 이벤트 버퍼 밖 당일 1위 종목도 summaries로 포함한다", () => {
  const events: WhaleEvent[] = [
    sample({ id: 4, at: 1_764_205_240, symbol: "005930", side: "buy", amountWon: 110_000_000 }),
    sample({ id: 3, at: 1_764_205_230, symbol: "000660", side: "buy", amountWon: 200_000_000 }),
    sample({ id: 2, at: 1_764_205_220, symbol: "005930", side: "sell", amountWon: 120_000_000 }),
    sample({ id: 1, at: 1_764_205_210, symbol: "035420", side: "sell", amountWon: 150_000_000 }),
  ];
  const summaries = new Map<SymbolCode, WhaleStockSummary>([
    ["005930", summaryOf({ symbol: "005930", buyCount: 12, sellCount: 3, buyWon: 900_000_000, sellWon: 200_000_000, netWon: 700_000_000, maxBuyWon: 150_000_000, maxSellWon: 120_000_000 })],
    ["000660", summaryOf({ symbol: "000660", buyCount: 4, sellCount: 1, buyWon: 1_400_000_000, sellWon: 100_000_000, netWon: 1_300_000_000, maxBuyWon: 400_000_000, maxSellWon: 100_000_000 })],
    ["035420", summaryOf({ symbol: "035420", buyCount: 2, sellCount: 18, buyWon: 300_000_000, sellWon: 1_700_000_000, netWon: -1_400_000_000, maxBuyWon: 150_000_000, maxSellWon: 200_000_000 })],
    ["005380", summaryOf({ symbol: "005380", buyCount: 40, sellCount: 2, buyWon: 6_200_000_000, sellWon: 200_000_000, netWon: 6_000_000_000, maxBuyWon: 300_000_000, maxSellWon: 120_000_000, lastAt: 1_764_200_000 })],
  ]);

  expect(selectWhaleRows(events, "latest", null, summaries).map((e) => e.id)).toEqual([4, 3, 2, 1]);

  const byNet = selectWhaleRows(events, "net", null, summaries, { minWon: 100_000_000 });
  expect(byNet.map((e) => [e.symbol, e.id])).toEqual([
    ["005380", 0],
    ["000660", 3],
    ["005930", 4],
    ["035420", 1],
  ]);

  const byCount = selectWhaleRows(events, "count", null, summaries, { minWon: 100_000_000 });
  expect(byCount.map((e) => e.symbol)).toEqual(["005380", "035420", "005930", "000660"]);

  const byTotal = selectWhaleRows(events, "total", null, summaries, { minWon: 100_000_000 });
  expect(byTotal.map((e) => e.symbol)).toEqual(["005380", "035420", "000660", "005930"]);

  const focusedSamsung = filterWhaleEvents(events, {
    minWon: 100_000_000,
    side: "all",
    query: "",
    focusedSymbol: "005930",
    nameOf: (c) => c,
  });
  expect(selectWhaleRows(focusedSamsung, "net", "005930", summaries).map((e) => e.id)).toEqual([4, 2]);
});

test("당일 누적 요약은 매수 비중을 계산하고 서버 요약이 없을 때 체결로 폴백한다", () => {
  const fromServer = toWhaleDaySummary(
    summaryOf({ buyCount: 8, sellCount: 2, buyWon: 800_000_000, sellWon: 200_000_000, netWon: 600_000_000 }),
  );
  expect(fromServer.totalCount).toBe(10);
  expect(fromServer.totalWon).toBe(1_000_000_000);
  expect(fromServer.buyPct).toBe(80);

  const fallback = toWhaleDaySummary(undefined, sample({ side: "sell", amountWon: 150_000_000 }));
  expect(fallback.buyCount).toBe(0);
  expect(fallback.sellCount).toBe(1);
  expect(fallback.netWon).toBe(-150_000_000);
  expect(fallback.buyPct).toBe(0);
});

test("소액 체결 누적만으로 단건 minWon을 넘지 못한 종목은 순위표에 합성되지 않고 비우기 후 소액 틱으로 부활하지 않는다", () => {
  const summaries = new Map<SymbolCode, WhaleStockSummary>([
    ["005930", summaryOf({ symbol: "005930", buyCount: 20, sellCount: 0, buyWon: 300_000_000, sellWon: 0, netWon: 300_000_000, maxBuyWon: 15_000_000, maxSellWon: 0, lastAt: 1_764_205_300 })],
    ["000660", summaryOf({ symbol: "000660", buyCount: 3, sellCount: 1, buyWon: 600_000_000, sellWon: 120_000_000, netWon: 480_000_000, maxBuyWon: 250_000_000, maxSellWon: 120_000_000, lastAt: 1_764_205_250 })],
  ]);

  for (const sort of ["net", "count", "total"] as const) {
    const rows = selectWhaleRows([], sort, null, summaries, { minWon: 100_000_000, side: "all" });
    expect(rows.map((r) => r.symbol)).toEqual(["000660"]);
  }

  const sellRows = selectWhaleRows([], "net", null, summaries, { minWon: 100_000_000, side: "sell" });
  expect(sellRows).toHaveLength(1);
  expect(sellRows[0]!.symbol).toBe("000660");
  expect(sellRows[0]!.side).toBe("sell");

  const highSellRows = selectWhaleRows([], "net", null, summaries, { minWon: 200_000_000, side: "sell" });
  expect(highSellRows).toHaveLength(0);

  const afterClearRows = selectWhaleRows([], "net", null, summaries, {
    minWon: 100_000_000,
    side: "all",
    clearedAfterAt: 1_764_205_200,
  });
  expect(afterClearRows).toHaveLength(0);
});

test("buildWhaleDaySummaries는 미변경 종목의 WhaleDaySummary 참조를 그대로 유지한다", () => {
  const s1 = summaryOf({ symbol: "005930", buyCount: 2, buyWon: 200_000_000, netWon: 200_000_000 });
  const s2 = summaryOf({ symbol: "000660", buyCount: 1, buyWon: 150_000_000, netWon: 150_000_000 });
  const s2Updated = summaryOf({ symbol: "000660", buyCount: 2, buyWon: 350_000_000, netWon: 350_000_000 });

  const first = buildWhaleDaySummaries(new Map<SymbolCode, WhaleStockSummary>([["005930", s1], ["000660", s2]]), []);
  const second = buildWhaleDaySummaries(new Map<SymbolCode, WhaleStockSummary>([["005930", s1], ["000660", s2Updated]]), []);

  expect(second.get("005930")).toBe(first.get("005930"));
  expect(second.get("000660")).not.toBe(first.get("000660"));
  expect(second.get("000660")?.buyCount).toBe(2);
});

test("비우기 기준은 이벤트 id 대신 시각과 epoch을 사용해 재시작 뒤 신규 체결을 보이고 승격된 과거·동시각 체결은 숨긴다", () => {
  const events: WhaleEvent[] = [
    sample({ id: 500, at: 1_764_205_200 }),
  ];
  const cutoff = createWhaleClearCutoff(events, new Map(), 1);
  expect(cutoff).not.toBeNull();
  expect(isWhaleEventAfterCutoff(sample({ id: 500, at: 1_764_205_200 }), 1, cutoff)).toBe(false);
  expect(isWhaleEventAfterCutoff(sample({ id: 501, at: 1_764_205_200 }), 1, cutoff)).toBe(true);
  expect(isWhaleEventAfterCutoff(sample({ id: 1, at: 1_764_205_200 }), 2, cutoff)).toBe(false);
  expect(isWhaleEventAfterCutoff(sample({ id: 999, at: 1_764_205_100 }), 2, cutoff)).toBe(false);
  expect(isWhaleEventAfterCutoff(sample({ id: 1, at: 1_764_205_205 }), 2, cutoff)).toBe(true);
});

test("340px~600px 모든 폭에서 종목명 열이 96px 이상 남고 공용 창 폭 단계로 전환된다", () => {
  for (const width of [340, 360, 380, 420, 460, 480, 600]) {
    const cols = fitWhaleTableColumns(width);
    const fixed =
      cols.timeWidth
      + (cols.showPrice ? cols.priceWidth : 0)
      + cols.amountWidth
      + cols.netWidth
      + (cols.showCount ? cols.countWidth : 0)
      + cols.pinWidth;
    expect(width - fixed).toBeGreaterThanOrEqual(96);
  }
  expect(fitWhaleTableColumns(340)).toMatchObject({ compactTime: true, showPrice: false, showCount: false });
  expect(fitWhaleTableColumns(360)).toMatchObject({ compactTime: false, showPrice: false, showCount: false });
  expect(fitWhaleTableColumns(420)).toMatchObject({ compactTime: false, showPrice: true, showCount: false });
  expect(fitWhaleTableColumns(480)).toMatchObject({ compactTime: false, showPrice: true, showCount: true });
});
