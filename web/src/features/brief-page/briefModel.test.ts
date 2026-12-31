import { describe, expect, test } from "vitest";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import { dateParam, dayTitle, eventMarks, gaugeText, movedText, plotPaths, scheduleWeeks, shadeOf, sourceLabel, wonText } from "./briefModel";

const event = (day: string, name: string): MarketBriefEvent => ({ day, time: "08:00", name, region: "한국", major: false });

describe("시황 화면 계산", () => {
  test("날짜는 요일까지 적고 모양이 다른 값은 버린다", () => {
    expect(dayTitle("2026-12-30")).toBe("12월 30일 수요일");
    expect(dateParam("2026-12-30")).toBe("2026-12-30");
    expect(dateParam("30일")).toBeNull();
  });

  test("일정은 월요일을 경계로 이번 주와 다음 주로 나누고 빈 주는 뺀다", () => {
    const weeks = scheduleWeeks([event("2026-12-30", "가"), event("2026-12-30", "나"), event("2027-01-03", "다"), event("2027-01-04", "라")], "2027-01-03");
    expect(weeks.map(({ name, days }) => [name, days.map(({ day, events }) => [day, events.length])])).toEqual([
      ["이번 주", [["2026-12-30", 2], ["2027-01-03", 1]]],
      ["다음 주", [["2027-01-04", 1]]],
    ]);
    expect(scheduleWeeks([event("2027-01-04", "라")], "2026-12-28").map(({ name }) => name)).toEqual(["다음 주"]);
  });

  test("금리는 %p로, 나머지는 등락률로 적는다", () => {
    expect(gaugeText({ name: "금리", unit: "yield", value: 5.06, change: 0.03 })).toEqual({ value: "5.06%", change: "+0.03%p" });
    expect(gaugeText({ name: "환율", unit: "won", value: 1337.14, change: -0.2 })).toEqual({ value: "1,337.14원", change: "−0.20%" });
    expect(gaugeText({ name: "유가", unit: "dollar", value: 78.9, change: 0 })).toEqual({ value: "$78.90", change: "0.00%" });
  });

  test("금액은 조와 억으로 풀어 적는다", () => {
    expect([wonText(16_003), wonText(-4_798), wonText(20_000), wonText(0.2)]).toEqual(["+1조 6,003억원", "−4,798억원", "+2조원", "0억원"]);
  });

  test("테마는 오른 종목 수를 적고 모두 같은 방향이면 모두라고 적는다", () => {
    const reason = { theme: "가", percent: 1, text: "", sources: [] };
    expect(movedText({ ...reason, rising: 4, falling: 0, total: 4 })).toBe("4종목 모두 오름");
    expect(movedText({ ...reason, rising: 0, falling: 4, total: 4 })).toBe("4종목 모두 내림");
    expect(movedText({ ...reason, rising: 1, falling: 2, total: 4 })).toBe("4종목 중 1 오름");
  });

  test("다른 날의 기사에는 날짜를 붙인다", () => {
    const source = { id: "N1", label: "제목", date: "2026-12-29", time: "20:20", press: "합성일보", article: { date: "2026-12-29", seq: "1", pressCode: "1", categoryCode: "1" } };
    expect(sourceLabel(source, "2026-12-29")).toBe("합성일보 20:20");
    expect(sourceLabel(source, "2026-12-30")).toBe("합성일보 12/29 20:20");
  });

  test("장 밖의 시각은 그래프에 표시하지 않고 붙은 번호는 한 줄 내린다", () => {
    expect(eventMarks(["08:59", "09:00", "09:29", "09:30", "15:30", "15:31"]).map(({ number, lowered }) => [number, lowered])).toEqual([[2, false], [3, false], [4, true], [5, false]]);
  });

  test("선은 0을 늘 포함한 높이에 그리고 색은 많이 움직일수록 짙다", () => {
    expect(plotPaths([{ points: [[540, 1], [930, -1]] }])).toEqual({ zero: 50, paths: ["M0.00 0.00L100.00 100.00"] });
    expect(plotPaths([{ points: [[540, 1], [930, 2]] }]).zero).toBe(100);
    expect([shadeOf(0), shadeOf(-1), shadeOf(30)]).toEqual([8, 19, 70]);
  });
});
