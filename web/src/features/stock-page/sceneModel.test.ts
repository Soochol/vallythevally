import { describe, expect, test } from "vitest";
import type { CompanyFigures } from "../../api/generated/CompanyFigures";
import type { StockStoryScene } from "../../api/generated/StockStoryScene";
import { type Announcement, announcedIn, announcementsOf, placeAnnouncements, priceSince, profitChange, quartersKnownOn, scenePriceNote, sceneProfit, sceneWindow } from "./sceneModel";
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

  const announced = (date: string, year: number, number: number, value: number): Announcement => ({ date, ...quarter(year, number, value) });

  test("장면 안에서 발표한 실적만 그 장면의 실적으로 말한다", () => {
    const announcements = [announced("2025-04-08", 2025, 1, 5e12), announced("2026-01-08", 2025, 4, 20e12), announced("2026-04-07", 2026, 1, 10e12), announced("2026-07-07", 2026, 2, 8e12), announced("2026-10-08", 2026, 3, 30e12)];
    const shown = sceneWindow(YEAR, [scene("2026-01-01"), scene("2026-02-01"), scene("2026-04-01"), scene("2026-07-20"), scene("2026-11-01")], "2026-12-31")!;
    const told = shown.scenes.map((one) => sceneProfit(shown, one, announcements));
    expect(told[0]).toEqual({ value: "20.0조", note: "2025년 4분기, 1월 8일 발표" });
    expect(told[1]).toEqual({ value: "없음", note: "직전 실적은 1월 8일에 나온 4분기 20.0조" });
    expect(told[2]).toEqual({ value: "10.0조 → 8.0조", note: "2026년 1분기부터 2026년 2분기까지 2번 발표" });
    expect(sceneProfit(shown, shown.scenes[2]!, announcements.slice(0, 3))).toEqual({ value: "10.0조", note: "2026년 1분기, 4월 7일 발표, 1년 전 5.0조" });
    expect(sceneProfit(shown, shown.scenes[0]!, [])).toBeNull();
    const whole = sceneWindow(YEAR, [scene("2026-01-01")], "2026-12-31")!;
    expect(sceneProfit(whole, whole.scenes[0]!, announcements)?.note).toBe("2025년 4분기부터 2026년 3분기까지 4번 발표, 가장 적을 때는 2026년 2분기 8.0조");
    const nearly = [announced("2026-01-08", 2025, 4, 13e12), announced("2026-04-07", 2026, 1, 14.12e12), announced("2026-07-07", 2026, 2, 14.1e12)];
    expect(sceneProfit(whole, whole.scenes[0]!, nearly)?.note).toBe("2025년 4분기부터 2026년 2분기까지 3번 발표");
  });

  test("쉬는 날의 발표는 다음 거래일에 놓고 그래프 밖의 발표는 놓지 않는다", () => {
    const shown = sceneWindow(YEAR, [scene("2026-01-01"), scene("2026-02-01")], "2026-12-31")!;
    const placed = placeAnnouncements(shown.days, [announced("2025-10-08", 2025, 3, 1), announced("2026-01-28", 2025, 4, 2), announced("2027-01-08", 2026, 4, 3)]);
    expect(placed.map(({ at }) => shown.days[at]!.date)).toEqual(["2026-02-01"]);
    expect(shown.scenes.map((one) => announcedIn(one, placed).length)).toEqual([0, 1]);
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
  test("글을 쓴 뒤에 발표한 분기는 빼고, 발표일을 모르면 보고서를 낸 날로 본다", () => {
    const figure = (number: number, disclosedAt: string | null, announcedAt: string | null = null) => ({ year: 2026, quarter: number, announcedAt, disclosedAt }) as CompanyFigures;
    const figures = { symbol: "005930", earningShares: null, announcedProfits: [], filings: [], quarters: [figure(1, null), figure(2, "2026-08-14"), figure(3, "2026-11-14")], years: [], inventories: [] };
    const profits = [quarter(2026, 1, 1), quarter(2026, 2, 2), quarter(2026, 3, 3)];
    expect(quartersKnownOn("2026-11-10", profits, figures).map((one) => one.quarter)).toEqual([1, 2]);
    expect(quartersKnownOn("2026-11-10", profits, undefined)).toHaveLength(3);
    const early = { ...figures, quarters: [figure(1, null), figure(2, "2026-08-14", "2026-07-07"), figure(3, "2026-11-14", "2026-10-08")] };
    expect(quartersKnownOn("2026-11-10", profits, early)).toHaveLength(3);
    expect(announcementsOf(profits, early).map(({ date, value }) => [date, value])).toEqual([["2026-07-07", 2], ["2026-10-08", 3]]);
    expect(announcementsOf(profits, figures).map(({ date }) => date)).toEqual(["2026-08-14", "2026-11-14"]);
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
