import { describe, expect, test } from "vitest";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import { dateParam, dayTitle, flowPlot, gaugeText, scheduleDays, shadeOf, shortDay, sourceLabel, valueNear, wonText } from "./briefModel";

const event = (day: string, name: string): MarketBriefEvent => ({ day, time: "08:00", name, region: "한국", major: false });

describe("시황 화면 계산", () => {
  test("날짜는 요일까지 적고 모양이 다른 값은 버린다", () => {
    expect(dayTitle("2026-12-30")).toBe("12월 30일 수요일");
    expect(dateParam("2026-12-30")).toBe("2026-12-30");
    expect(dateParam("30일")).toBeNull();
  });

  test("일정은 날짜별로 묶는다", () => {
    const days = scheduleDays([event("2026-12-30", "가"), event("2026-12-30", "나"), event("2027-01-03", "다")]);
    expect(days.map(({ day, events }) => [shortDay(day), events.length])).toEqual([["12월 30일 수", 2], ["1월 3일 일", 1]]);
  });

  test("금리는 %p로, 나머지는 등락률로 적는다", () => {
    expect(gaugeText({ name: "금리", unit: "yield", value: 5.06, change: 0.03 })).toEqual({ value: "5.06%", change: "+0.03%p" });
    expect(gaugeText({ name: "환율", unit: "won", value: 1337.14, change: -0.2 })).toEqual({ value: "1,337.14원", change: "−0.20%" });
    expect(gaugeText({ name: "유가", unit: "dollar", value: 78.9, change: 0 })).toEqual({ value: "$78.90", change: "0.00%" });
  });

  test("금액은 조와 억으로 풀어 적는다", () => {
    expect([wonText(16_003), wonText(-4_798), wonText(20_000), wonText(0.2)]).toEqual(["+1조 6,003억원", "−4,798억원", "+2조원", "0억원"]);
  });

  test("다른 날의 기사에는 날짜를 붙인다", () => {
    const source = { id: "N1", label: "제목", date: "2026-12-29", time: "20:20", press: "합성일보", article: { date: "2026-12-29", seq: "1", pressCode: "1", categoryCode: "1" } };
    expect(sourceLabel(source, "2026-12-29")).toBe("합성일보 20:20");
    expect(sourceLabel(source, "2026-12-30")).toBe("합성일보 12/29 20:20");
  });

  const flow = (opened: number, path: [number, number][], ...times: string[]) => ({ opened, lines: [{ name: "가", percent: 0, path }], beats: times.map((time) => ({ time, text: time, sources: [] })) });

  test("장 밖의 시각은 그래프에 표시하지 않고 붙은 번호는 한 줄 내린다", () => {
    const { marks } = flowPlot(flow(540, [[0, 1], [390, -1]], "08:59", "09:00", "09:29", "09:30", "15:30", "15:31"));
    expect(marks.map(({ number, lowered }) => [number, lowered])).toEqual([[2, false], [3, false], [4, true], [5, false]]);
  });

  test("자정을 넘기는 미국장도 시작부터 차례로 놓는다", () => {
    const { marks, axis } = flowPlot(flow(1410, [[0, 1], [390, -1]], "23:30", "02:45", "06:00"));
    expect(marks.map(({ share }) => share)).toEqual([0, 50, 100]);
    expect(axis).toEqual(["23:30", "01:40", "03:50", "06:00"]);
  });

  test("선은 0을 늘 포함한 높이에 그리고 색은 많이 움직일수록 짙다", () => {
    expect(flowPlot(flow(540, [[0, 1], [390, -1]]))).toMatchObject({ zero: 50, paths: ["M0.00 0.00L100.00 100.00"] });
    expect(flowPlot(flow(540, [[0, 1], [390, 2]])).zero).toBe(100);
    expect([shadeOf(0), shadeOf(-1), shadeOf(30)]).toEqual([8, 19, 70]);
  });

  test("가리킨 시각에 가장 가까운 값을 읽는다", () => {
    expect([valueNear([[0, 1], [5, 2]], 3), valueNear([], 3)]).toEqual([2, null]);
  });
});
