import { expect, test } from "vitest";
import type { RankingFigures } from "../../api/generated/RankingFigures";
import type { RankingRow } from "../../api/generated/RankingRow";
import { columnsFor, extraColumn, rankingLine, fitRankingParts, type RankingPart } from "./rankingColumns";
import { startRanking } from "./rankingChoices";
import { RANKING_KINDS } from "../../layout/windows/rankingKinds";

const common = { market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } as const;
const row = (figures: RankingFigures, over: Partial<RankingRow> = {}): RankingRow => ({ rank: 1, code: "005930", name: "삼성전자", listed: true, price: 70_000, changeRate: 1.5, figures, ...over });

test("13종 순위 모두 열 정의가 있고 열 키가 겹치지 않는다", () => {
  for (const kind of RANKING_KINDS) {
    const keys = columnsFor(startRanking(kind, common)).map((c) => c.key);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  }
});

test("순위 종류마다 플랜 표의 열 이름을 그 차례로 보인다", () => {
  const labels = (kind: Parameters<typeof startRanking>[0]) => columnsFor(startRanking(kind, common)).map((c) => c.label);
  expect(labels("tradeAmount")).toEqual(["현재가", "등락률", "거래대금", "거래량"]);
  expect(labels("tradeVolume")).toEqual(["현재가", "등락률", "거래량", "전일비"]);
  expect(labels("turnover")).toEqual(["현재가", "등락률", "회전율", "거래량"]);
  expect(labels("volumeSurge")).toEqual(["현재가", "등락률", "급증률", "급증량", "현재 거래량"]);
  expect(labels("gainers")).toEqual(["현재가", "등락률", "전일대비", "거래량"]);
  expect(labels("losers")).toEqual(labels("gainers"));
  expect(labels("expected")).toEqual(["예상체결가", "예상 등락률", "예상체결량"]);
  expect(labels("investorNetBuy")).toEqual(["현재가", "등락률", "순매수", "매수", "매도"]);
  expect(labels("foreignStreak")).toEqual(["현재가", "D-1", "D-2", "D-3", "합계", "한도소진율"]);
  expect(labels("program")).toEqual(["현재가", "등락률", "순매수", "매수", "매도"]);
  expect(labels("bidAskBalance")).toEqual(["현재가", "총매도잔량", "총매수잔량", "순매수잔량", "매도 대비 매수"]);
  expect(labels("creditRatio")).toEqual(["현재가", "등락률", "신용비율", "거래량"]);
  expect(labels("mostViewed")).toEqual(["기준 시점 가격", "기준가 대비"]);
});

test("투자자별 순매수는 단위에 따라 금액은 억, 수량은 주로 보인다", () => {
  const amount = columnsFor({ ...startRanking("investorNetBuy", common), unit: "amount" } as never);
  const quantity = columnsFor({ ...startRanking("investorNetBuy", common), unit: "quantity" } as never);
  const amounts = row({ kind: "netAmounts", net: -250_000_000, buy: 1_000_000_000, sell: 1_250_000_000 });
  const quantities = row({ kind: "netQuantities", net: 12_000, buy: 30_000, sell: 18_000 });
  expect(amount.slice(2).map((c) => c.cell(amounts).text)).toEqual(["−2.50억", "10.00억", "12.50억"]);
  expect(quantity.slice(2).map((c) => c.cell(quantities).text)).toEqual(["+1만", "3만", "2만"]);
  expect(amount[2]!.cell(amounts).tone).toBe("down");
  expect(quantity[2]!.cell(quantities).tone).toBe("up");
});

test("등락 값은 부호로 up·down을 가르고 값이 없으면 대시다", () => {
  const [price, rate] = columnsFor(startRanking("tradeAmount", common));
  const figures: RankingFigures = { kind: "tradeAmount", tradeAmount: 123_400_000_000, volume: 1_000, placesGained: 3 };
  expect(rate!.cell(row(figures, { changeRate: -2.1 }))).toEqual({ text: "−2.10%", tone: "down" });
  expect(rate!.cell(row(figures, { changeRate: 0 })).tone).toBe("flat");
  expect(rate!.cell(row(figures, { changeRate: null })).text).toBe("—");
  expect(price!.cell(row(figures, { price: null })).text).toBe("—");
  expect(columnsFor(startRanking("tradeAmount", common))[2]!.cell(row(figures)).text).toBe("1,234억");
  expect(columnsFor(startRanking("tradeAmount", common))[2]!.cell(row({ kind: "netAmounts", net: 1, buy: 1, sell: 1 })).text).toBe("—");
});

const lineOf = (kind: Parameters<typeof startRanking>[0]) => {
  const { price, basis, support } = rankingLine(startRanking(kind, common));
  return [price, basis, support].map((column) => column?.label ?? null);
};

test("순위 행은 현재가를 종목명 아래에, 그 순위의 기준값과 등락률을 오른쪽에 둔다", () => {
  expect(lineOf("tradeAmount")).toEqual(["현재가", "거래대금", "등락률"]);
  expect(lineOf("tradeVolume")).toEqual(["현재가", "거래량", "등락률"]);
  expect(lineOf("turnover")).toEqual(["현재가", "회전율", "등락률"]);
  expect(lineOf("volumeSurge")).toEqual(["현재가", "급증률", "등락률"]);
  expect(lineOf("investorNetBuy")).toEqual(["현재가", "순매수", "등락률"]);
  expect(lineOf("program")).toEqual(["현재가", "순매수", "등락률"]);
  expect(lineOf("creditRatio")).toEqual(["현재가", "신용비율", "등락률"]);
});

test("기준이 등락률인 순위는 그 아래에 전일대비를 두고, 곁들일 값이 없는 순위는 기준값만 오른쪽에 둔다", () => {
  expect(lineOf("gainers")).toEqual(["현재가", "등락률", "전일대비"]);
  expect(lineOf("losers")).toEqual(lineOf("gainers"));
  expect(lineOf("expected")).toEqual(["예상체결가", "예상 등락률", null]);
  expect(lineOf("mostViewed")).toEqual(["기준 시점 가격", "기준가 대비", null]);
  expect(lineOf("foreignStreak")).toEqual(["현재가", "합계", null]);
  expect(lineOf("bidAskBalance")).toEqual(["현재가", "순매수잔량", null]);
});

test("13종 순위 모두 행에 못 싣는 값은 빠짐없이 나머지로 남는다", () => {
  for (const kind of RANKING_KINDS) {
    const ranking = startRanking(kind, common);
    const { price, basis, support, rest } = rankingLine(ranking);
    const keys = [price, basis, support, ...rest].flatMap((column) => (column ? [column.key] : []));
    expect(keys.toSorted()).toEqual(columnsFor(ranking).map((column) => column.key).toSorted());
  }
});

const ALL_PARTS: readonly RankingPart[] = ["rank", "mark", "quote"];

test("순위 행은 좁아질수록 글자 원, 순위 번호, 기준값 차례로 빼고 종목명 56px을 지킨다", () => {
  expect(fitRankingParts(ALL_PARTS, 222)).toEqual(["rank", "mark", "quote"]);
  expect(fitRankingParts(ALL_PARTS, 221)).toEqual(["rank", "quote"]);
  expect(fitRankingParts(ALL_PARTS, 186)).toEqual(["rank", "quote"]);
  expect(fitRankingParts(ALL_PARTS, 185)).toEqual(["quote"]);
  expect(fitRankingParts(ALL_PARTS, 155)).toEqual([]);
});

test("오늘의 선은 글자 원보다 오래 남아 232px까지 보이고, 더할 열은 480px부터 나온다", () => {
  const lined: readonly RankingPart[] = ["rank", "mark", "line", "extra", "quote"];
  expect(fitRankingParts(lined, 231)).toEqual(["rank", "quote"]);
  expect(fitRankingParts(lined, 232)).toEqual(["rank", "line", "quote"]);
  expect(fitRankingParts(lined, 267)).toEqual(["rank", "line", "quote"]);
  expect(fitRankingParts(lined, 268)).toEqual(["rank", "mark", "line", "quote"]);
  expect(fitRankingParts(lined, 480)).toEqual(lined);
  expect(extraColumn(rankingLine(startRanking("tradeAmount", common)))?.label).toBe("거래량");
  expect(extraColumn(rankingLine(startRanking("tradeVolume", common)))?.label).toBe("전일비");
});

test("밀도의 좌우 여백이 넓으면 그만큼 일찍 뺀다", () => {
  expect(fitRankingParts(ALL_PARTS, 233, 18)).toEqual(["rank", "quote"]);
  expect(fitRankingParts(ALL_PARTS, 234, 18)).toEqual(["rank", "mark", "quote"]);
});
