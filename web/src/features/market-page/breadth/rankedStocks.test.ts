import { describe, expect, it } from "vitest";
import type { HeatmapBoardTheme } from "../../../api/generated/HeatmapBoardTheme";
import type { MarketLargeStock } from "../../../api/generated/MarketLargeStock";
import type { MoveReasonListEntry } from "../../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../../api/generated/RankingRow";
import type { HomeStock } from "../../home/homeStocks";
import { LISTED_LIMIT, rankedByAmount, rankedByRate, rankedBySize, rankedFeatured, reasonsByStock, type StockFacts, themesByStock } from "./rankedStocks";

const EOK = 100_000_000;
const gainer = (code: string, changeRate: number): RankingRow => ({ rank: 1, code, name: `종목${code}`, listed: true, price: 1_000, changeRate, figures: { kind: "movers", priceChange: 10, volume: 1_000_000 } });
const traded = (code: string, tradeAmount: number): RankingRow => ({ ...gainer(code, 1), figures: { kind: "tradeAmount", tradeAmount, volume: 1, placesGained: null } });
const large = (code: string): MarketLargeStock => ({ code, name: `종목${code}`, market: "kospi", price: 70_000, changeRate: -1.2, marketCapWon: 420 * 10_000 * EOK, marketSharePct: 20, tradedMillionWon: 50_000 });
const known = (code: string, amountWon: number, approximate: boolean): HomeStock => ({ code, name: code, price: 1_000, rate: 1, amountWon, approximate });
const news = (symbol: string, direction: "up" | "down", reason: string): MoveReasonListEntry => ({ symbol, name: `종목${symbol}`, direction, changePct: 5, changePctAt: 0, since: 0, tradedMillionWon: 1, primary: { kind: "news", reason, press: "이데일리", articleTime: "09:40:00" } });
const theme = (name: string, symbols: readonly string[]): HeatmapBoardTheme => ({ id: name, name, members: symbols.map((symbol) => ({ symbol })) }) as unknown as HeatmapBoardTheme;
const facts = (given: Partial<StockFacts> = {}): StockFacts => ({ stocks: new Map(), largest: new Map(), reasons: new Map(), themes: new Map(), ...given });

describe("순위 한 줄", () => {
  it("줄을 세운 값이 앞에 온다", () => {
    const [byAmount] = rankedByAmount([traded("A", 3.7 * 10_000 * EOK)], facts());
    expect([byAmount!.lead.text, ...byAmount!.rest.map((figure) => figure.text)]).toEqual(["3.7조", "+1.00%", "1,000"]);
    const [byRate] = rankedByRate([gainer("A", 29.9)], facts({ stocks: new Map([["A", known("A", 12 * EOK, false)]]) }));
    expect([byRate!.lead.text, ...byRate!.rest.map((figure) => figure.text)]).toEqual(["+29.90%", "1,000", "12억"]);
    const [bySize] = rankedBySize([large("A")], facts());
    expect([bySize!.lead.text, ...bySize!.rest.map((figure) => figure.text)]).toEqual(["420조", "−1.20%", "70,000"]);
  });

  it("어림한 거래대금에는 약을 붙이고 받은 값이 있으면 그것을 쓴다", () => {
    const stocks = new Map([["A", known("A", 12 * EOK, true)]]);
    expect(rankedByRate([gainer("A", 3)], facts({ stocks }))[0]!.rest[1].text).toBe("약 12억");
    expect(rankedByRate([gainer("A", 3)], facts({ stocks, largest: new Map([["A", large("A")]]) }))[0]!.rest[1].text).toBe("500억");
  });

  it("움직인 쪽의 이유를 적고, 이유가 없으면 테마 이름을 적는다", () => {
    const given = facts({ reasons: reasonsByStock([news("A", "up", "HBM 공급 계약 확대"), news("B", "down", "실적 부진 우려 확산")]), themes: new Map([["B", "반도체"]]) });
    const [a, b, c] = rankedByRate([gainer("A", 9), gainer("B", 8), gainer("C", 7)], given);
    expect([a!.words, a!.explained]).toEqual(["HBM 공급 계약 확대", true]);
    expect([b!.words, b!.explained]).toEqual(["반도체", false]);
    expect([c!.words, c!.explained]).toEqual(["", false]);
  });

  it("특징 종목은 기준을 이유 앞에 적는다", () => {
    const stock = { code: "A", name: "종목A", price: null, changeRate: 9, note: { kind: "newExtreme", days: 250 } } as const;
    const [row] = rankedFeatured([stock], facts({ reasons: reasonsByStock([news("A", "up", "HBM 공급 계약 확대")]) }));
    expect(row!.words).toBe("250일 기준 · HBM 공급 계약 확대");
    expect(row!.rest[0].text).toBe("—");
  });

  it("50위까지만 담는다", () => {
    expect(rankedByRate(Array.from({ length: 80 }, (_, at) => gainer(String(at), 1)), facts())).toHaveLength(LISTED_LIMIT);
  });

  it("테마 이름에서 신규상장과 기타는 쓰지 않는다", () => {
    const names = themesByStock([theme("신규상장", ["A"]), theme("기타", ["B"]), theme("전력_전선", ["A", "C"])]);
    expect([names.get("A"), names.get("B"), names.get("C")]).toEqual(["전력 · 전선", undefined, "전력 · 전선"]);
  });
});
