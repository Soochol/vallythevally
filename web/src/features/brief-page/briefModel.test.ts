import { describe, expect, test } from "vitest";
import type { MarketBriefBoard } from "../../api/generated/MarketBriefBoard";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefGauge } from "../../api/generated/MarketBriefGauge";
import { citedCount, dateParam, dayTitle, figureText, flowPlot, gaugeText, nightPlot, scheduleDays, shortDay, sourceLabel, valueNear, wonText } from "./briefModel";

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
    expect(gaugeText({ name: "금리", unit: "yield", value: 5.06, change: 0.03, chart: null })).toEqual({ value: "5.06%", change: "+0.03%p" });
    expect(gaugeText({ name: "환율", unit: "won", value: 1337.14, change: -0.2, chart: null })).toEqual({ value: "1,337.14원", change: "−0.20%" });
    expect(gaugeText({ name: "유가", unit: "dollar", value: 78.9, change: 0, chart: null })).toEqual({ value: "$78.90", change: "0.00%" });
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

  test("선은 0을 늘 포함한 높이에 그린다", () => {
    expect(flowPlot(flow(540, [[0, 1], [390, -1]]))).toMatchObject({ zero: 50, paths: ["M0.00 0.00L100.00 100.00"] });
    expect(flowPlot(flow(540, [[0, 1], [390, 2]])).zero).toBe(100);
  });

  test("인용한 기사는 글 어디에 몇 번 나와도 한 번만 세고 읽기만 한 기사는 세지 않는다", () => {
    const said = (...sources: string[]) => ({ text: "글", sources });
    const article = (id: string) => ({ id, label: "기사", date: "2026-11-09", time: "09:00", press: "합성일보", article: { link: "https://example.com" } });
    const board = { slot: "20", issues: [{ title: "일", ...said("N2", "N1"), themes: [], stocks: [] }], rest: [], streaks: [], turned: [], foreignBuying: [], institutionBuying: [], eveningStocks: [], schedule: [] } satisfies MarketBriefBoard;
    expect(citedCount({ summary: said("N1"), board, sources: ["N1", "N2", "N3"].map(article) })).toBe(2);
  });

  test("간밤 그래프는 가장 크게 움직인 때와 보도된 시각을 적고, 같은 때 열린 지수 아래에만 금리를 둔다", () => {
    const index = { name: "S&P500", unit: "index", value: 7000, change: -1, chart: { opened: 1410, path: [[0, 0], [195, -2], [390, -1]], settled: false } } satisfies MarketBriefGauge;
    const rate = { name: "10년 금리", unit: "yield", value: 5.2, change: 0.1, chart: { opened: 1410, path: [[0, 5], [195, 5.2]], settled: false } } satisfies MarketBriefGauge;
    const copper = { name: "구리", unit: "dollar", value: 6, change: 10, chart: { opened: 480, path: [[0, 0], [240, 11], [1320, 10]], settled: true } } satisfies MarketBriefGauge;
    const plot = (gauge: MarketBriefGauge) => nightPlot(gauge, [index, rate, copper], [{ time: "06:00", text: "마감", sources: [] }]);
    expect(plot(index)).toMatchObject({
      zero: 0, axis: ["23:30", "02:45", "06:00"], under: { gauge: rate, line: "M0.00 100.00L50.00 0.00" },
      marks: [{ text: "02:45 −2.00%", left: 50, top: 100, align: "center" }, { text: "06:00 마감", left: 100, top: 50, align: "end" }],
    });
    expect(plot(copper)).toMatchObject({ zero: 100, under: null, axis: ["08:00", "19:00", "06:00"], marks: [{ text: "12:00 +11.00%" }] });
    expect(plot(rate)).toMatchObject({ zero: null, under: null, marks: [] });
    expect(plot({ ...copper, chart: null })).toBeNull();
  });

  test("가까운 두 시각의 글자는 점의 위와 아래로 나누고 떨어진 시각은 그대로 둔다", () => {
    const index = { name: "S&P500", unit: "index", value: 7000, change: -1, chart: { opened: 1410, path: [[0, 0], [100, -2], [390, -2]], settled: false } } satisfies MarketBriefGauge;
    const below = (...times: string[]) => nightPlot(index, [index], times.map((time) => ({ time, text: "소식", sources: [] })))?.marks.slice(1).map((mark) => mark.below);
    expect([below("04:41", "04:46"), below("01:30", "04:46")]).toEqual([[true, false], [true, true]]);
  });

  test("금리는 값으로, 나머지는 등락률로 이야기에 붙인다", () => {
    expect([figureText({ name: "10년 금리", kind: "level", value: 5.2 }), figureText({ name: "구리", kind: "change", value: 10.11 })]).toEqual(["5.20%", "+10.11%"]);
  });

  test("가리킨 시각에 가장 가까운 값을 읽는다", () => {
    expect([valueNear([[0, 1], [5, 2]], 3), valueNear([], 3)]).toEqual([2, null]);
  });
});
