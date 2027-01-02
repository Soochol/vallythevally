import { describe, expect, test } from "vitest";
import type { CompanyFigures } from "../../api/generated/CompanyFigures";
import type { StockStoryScene } from "../../api/generated/StockStoryScene";
import { priceSince, profitChange, quartersKnownOn, quartersOf, quarterSpans, scenePriceNote, sceneProfit, sceneWindow } from "./sceneModel";
import type { DayClose, QuarterValue } from "./stockPageModel";

const day = (date: string, close = 100): DayClose => ({ date, close, volume: 1, high: close, low: close });
const scene = (from: string): StockStoryScene => ({ from, name: from, title: "", happened: "", thought: "", sources: [] });
const DATES = Array.from({ length: 12 }, (_, month) => Array.from({ length: 25 }, (_, at) => `2026-${String(month + 1).padStart(2, "0")}-${String(at + 1).padStart(2, "0")}`)).flat();
const YEAR = DATES.map((date, index) => day(date, 100 + index));
const quarter = (year: number, number: number, value: number): QuarterValue => ({ year, quarter: number, value });

describe("장면", () => {
  test("장면의 등락률은 앞 장면 마지막 종가부터 재고 글을 쓴 날에서 끝난다", () => {
    const shown = sceneWindow([day("2026-01-02", 100), day("2026-01-05", 120), day("2026-01-06", 90), day("2026-01-07", 60), day("2026-01-08", 500)], [scene("2026-01-02"), scene("2026-01-06")], "2026-01-07")!;
    expect(shown.days).toHaveLength(4);
    expect(shown.scenes.map(({ from, to, rate }) => [from, to, Math.round(rate)])).toEqual([[0, 1, 20], [2, 3, -50]]);
  });

  test("기간 밖이거나 차례가 뒤바뀐 장면은 그리지 않는다", () => {
    expect(sceneWindow(YEAR, [], "2026-12-31")).toBeNull();
    expect(sceneWindow(YEAR, [scene("2026-01-01"), scene("2027-02-01")], "2026-12-31")).toBeNull();
    expect(sceneWindow(YEAR, [scene("2026-01-01"), scene("2026-05-01"), scene("2026-03-01")], "2026-12-31")).toBeNull();
  });

  test("분기를 거의 덮은 장면은 처음과 마지막 실적을, 한 분기면 1년 전 실적을 붙인다", () => {
    const profits = [quarter(2025, 1, 5e12), quarter(2026, 1, 10e12), quarter(2026, 2, 20e12), quarter(2026, 3, 30e12)];
    const shown = sceneWindow(YEAR, [scene("2026-01-01"), scene("2026-04-01"), scene("2026-10-02")], "2026-12-31")!;
    const spans = quarterSpans(shown.days, profits);
    const told = shown.scenes.map((one) => sceneProfit(quartersOf(one, spans), profits));
    expect(told[0]).toEqual({ value: "10.0조", note: "2026년 1분기, 1년 전 5.0조" });
    expect(told[1]).toEqual({ value: "20.0조 → 30.0조", note: "2026년 2분기와 2026년 3분기" });
    expect(told[2]).toEqual({ value: "30.0조", note: "2026년 3분기, 그때까지 나온 마지막 실적" });
    expect(sceneProfit(quartersOf(shown.scenes[0]!, quarterSpans(shown.days, [])), [])).toBeNull();
  });

  test("외국인 자료가 장면보다 늦게 시작하면 언제부터인지 붙이고 장면 뒤에 시작하면 뺀다", () => {
    const shown = sceneWindow([day("2026-01-02"), day("2026-01-05"), day("2026-01-06")], [scene("2026-01-02")], "2026-01-06")!;
    const index = [day("2026-01-02", 100), day("2026-01-06", 110)];
    const net = (from: string) => ({ unit: "amount" as const, days: [from, "2026-01-05", "2026-01-06"].map((one) => ({ day: one, individual: 0, institution: 0, foreign: -100_000 })) });
    expect(scenePriceNote(shown, shown.scenes[0]!, "kospi", index, net("2026-01-02"))).toBe("코스피 +10.00%, 외국인 2,000억 순매도");
    expect(scenePriceNote(shown, shown.scenes[0]!, "kospi", index, net("2026-01-03"))).toBe("코스피 +10.00%, 외국인 1월 3일부터 3,000억 순매도");
    expect(scenePriceNote(shown, shown.scenes[0]!, "kospi", index, { unit: "amount", days: [{ day: "2026-01-07", individual: 0, institution: 0, foreign: 1 }] })).toBe("코스피 +10.00%");
  });
});

describe("지금은 왜 이런가", () => {
  test("글을 쓴 뒤에 공시한 분기는 뺀다", () => {
    const figure = (number: number, disclosedAt: string | null) => ({ year: 2026, quarter: number, disclosedAt }) as CompanyFigures;
    const figures = { symbol: "005930", earningShares: null, quarters: [figure(1, null), figure(2, "2026-08-14"), figure(3, "2026-11-14")], years: [], inventories: [] };
    const profits = [quarter(2026, 1, 1), quarter(2026, 2, 2), quarter(2026, 3, 3)];
    expect(quartersKnownOn("2026-11-10", profits, figures).map((one) => one.quarter)).toEqual([1, 2]);
    expect(quartersKnownOn("2026-11-10", profits, undefined)).toHaveLength(3);
  });

  test("내린 유형은 가장 높던 날부터, 오른 유형은 가장 낮던 날부터 잰다", () => {
    const days = [...Array.from({ length: 12 }, (_, at) => day(`2026-01-${at + 10}`, 100 + at)), ...Array.from({ length: 12 }, (_, at) => day(`2026-02-${at + 10}`, 110 - at * 5))];
    expect(priceSince(days, "이익은 느는데 외면받음")).toMatchObject({ note: "최근 1년 종가가 가장 높던 1월 21일부터" });
    expect(priceSince(days, "방향을 찾는 중")).toMatchObject({ note: "1월 10일부터" });
    expect(priceSince(days, "기대가 앞선 상승")).toMatchObject({ note: "1월 10일부터" });
  });

  test("적자를 지난 분기는 배수 대신 바뀐 모습을 말한다", () => {
    const told = (before: number, now: number) => profitChange([quarter(2025, 3, before), quarter(2026, 3, now)])?.value;
    expect([told(10, 88), told(100, 134), told(100, 24), told(-5, 10), told(10, -5), told(-5, -3)]).toEqual(["8.8배", "+34%", "−76%", "흑자로 바뀜", "적자로 바뀜", "적자 이어짐"]);
    expect(profitChange([quarter(2026, 3, 1)])).toBeNull();
  });
});
