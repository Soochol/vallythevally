import { describe, expect, it } from "vitest";
import type { MarketCalendarEvent } from "../../api/generated/MarketCalendarEvent";
import { calendarRange, cellNames, dayDistance, dayGroups, eventsOn, eventTitle, firstDayOfMonth, holidayOn, layDrops, monthGrid, nextImportant, weekDays, weekTable } from "./calendarPageModel";

const kst = (text: string) => Date.parse(`${text}:00+09:00`) / 1000;
const event = (name: string, day: string, timing: MarketCalendarEvent["timing"], rest: Partial<MarketCalendarEvent> = {}): MarketCalendarEvent => ({
  day, timing, name, region: "korea", kind: "indicator", importance: "normal", expected: false, source: "한국은행", ...rest,
});
const timed = (name: string, at: string, rest?: Partial<MarketCalendarEvent>) => event(name, at.slice(0, 10), { kind: "at", at: kst(at) }, rest);
const names = (events: readonly MarketCalendarEvent[]) => events.map(({ name }) => name);

const newYear = event("휴장 (신정)", "2027-01-01", { kind: "all_day" }, { kind: "closure" });
const jobs = timed("12월 고용", "2027-01-08T22:30", { region: "us", importance: "high" });
const fomc = timed("FOMC 기준금리", "2027-01-28T04:00", { region: "us", kind: "rate", importance: "high" });
const expiry = timed("옵션 만기", "2027-01-16T06:00", { region: "us", kind: "closure", importance: "low" });
const offering = event("가나다 청약", "2027-01-07", { kind: "through", lastDay: "2027-01-11" }, { kind: "offering" });
const earnings = event("라마바 실적", "2027-01-08", { kind: "undecided" }, { kind: "earnings", importance: "low" });
const prices = timed("소비자물가", "2027-01-08T08:00", { importance: "low" });
const ALL = [newYear, offering, prices, jobs, earnings, expiry, fomc];
const everything = { kind: "all", importantOnly: false } as const;

describe("달 달력", () => {
  it("그 달의 평일이 있는 주만 월요일부터 금요일까지 놓는다", () => {
    const january = monthGrid("2027-01-01");
    expect([january[0], january.at(-1), january.length]).toEqual(["2026-12-28", "2027-01-29", 25]);
    const august = monthGrid("2027-08-01");
    expect([august[0], august.at(-1), august.length]).toEqual(["2027-08-02", "2027-09-03", 25]);
  });

  it("청약은 기간 내내, 토요일 일정은 금요일에 있고 하루 안에서는 시각 순이다", () => {
    expect(names(eventsOn(ALL, "2027-01-08"))).toEqual(["가나다 청약", "소비자물가", "12월 고용", "라마바 실적"]);
    expect(names(eventsOn(ALL, "2027-01-11"))).toEqual(["가나다 청약"]);
    expect(names(eventsOn(ALL, "2027-01-15"))).toEqual(["옵션 만기"]);
  });

  it("칸에는 중요한 일정 두 개를 적고 국내 휴장은 까닭과 함께 날짜 옆에 둔다", () => {
    expect(names(cellNames(eventsOn(ALL, "2027-01-08")))).toEqual(["12월 고용", "가나다 청약"]);
    expect(cellNames([newYear])).toEqual([]);
    expect(holidayOn(ALL, "2027-01-01")).toBe("휴장 · 신정");
    expect(holidayOn(ALL, "2027-01-15")).toBeNull();
  });

  it("방울은 칸 폭을 넘지 않고 고르지 않은 종류는 크기가 0이다", () => {
    const day = eventsOn(ALL, "2027-01-08");
    const wide = layDrops(day, everything, 400);
    expect(wide.map(({ radius }) => Math.round(radius))).toEqual([10, 6, 15, 6]);
    const narrow = layDrops(day, everything, 30);
    expect(narrow.at(-1)!.x + narrow.at(-1)!.radius * 0.84).toBeCloseTo(30);
    expect(layDrops(day, { kind: "all", importantOnly: true }, 400).map(({ radius }) => radius > 0)).toEqual([false, false, true, false]);
  });

  it("일정이 몰린 날에는 중요한 것을 남기고 방울 수를 칸 폭에 맞춘다", () => {
    const crowd = Array.from({ length: 40 }, (_, index) => event(`회사${index} 실적`, "2027-01-08", { kind: "undecided" }, { kind: "earnings", importance: "low" }));
    const drops = layDrops([...crowd, jobs], everything, 200);
    expect(drops).toHaveLength(25);
    expect(drops.some((drop) => drop.event === jobs)).toBe(true);
  });
});

it("하루 일정은 장 시간에 맞춰 묶고 휴장일에는 낮을 나누지 않는다", () => {
  const day = eventsOn(ALL, "2027-01-08");
  expect(dayGroups(day, "2027-01-08", false).map(({ name }) => name)).toEqual(["청약", "장 시작 전", "밤", "시각 미정"]);
  expect(dayGroups([prices], "2027-01-08", true).map(({ name }) => name)).toEqual(["하루"]);
  expect(dayGroups([expiry], "2027-01-15", false).map(({ name }) => name)).toEqual(["주말"]);
});

describe("한 주 시간표", () => {
  it("새벽 일정은 전날 밤 칸에, 청약은 이어진 한 줄에 놓는다", () => {
    const last = weekTable(ALL, weekDays("2027-01-25"));
    expect(last.slots.night.map(names)).toEqual([[], [], ["FOMC 기준금리"], [], []]);
    const first = weekTable(ALL, weekDays("2027-01-04"));
    expect(first.spans).toEqual([{ event: offering, from: 3, to: 4, lane: 0 }]);
    expect(first.slots.before.map(names)[4]).toEqual(["소비자물가"]);
    expect(first.slots.night.map(names)[4]).toEqual(["12월 고용"]);
    expect(first.untimed.map(names)[4]).toEqual(["라마바 실적"]);
    expect(weekTable(ALL, weekDays("2027-01-11")).slots.night.map(names)[4]).toEqual(["옵션 만기"]);
  });

  it("겹치는 청약은 줄을 나누고 월요일 새벽 일정은 지난 금요일 밤에 둔다", () => {
    const second = { ...offering, name: "사아자 청약", day: "2027-01-08" };
    expect(weekTable([offering, second], weekDays("2027-01-04")).spans.map(({ lane }) => lane)).toEqual([0, 1]);
    const monday = timed("월요일 새벽", "2027-01-11T04:00");
    expect(weekTable([monday], weekDays("2027-01-04")).slots.night.map(names)[4]).toEqual(["월요일 새벽"]);
  });
});

it("처음에는 다음 중요한 일정을, 달을 넘기면 그 달의 첫 중요한 날을 고른다", () => {
  expect(nextImportant(ALL, kst("2027-01-01T10:00"))).toBe(jobs);
  expect(nextImportant(ALL, kst("2027-01-08T22:30"))).toBe(fomc);
  expect(nextImportant([expiry], kst("2027-01-08T22:30"))).toBe(expiry);
  expect(firstDayOfMonth(ALL, "2027-01-01", "2027-01-11")).toBe("2027-01-28");
  expect(firstDayOfMonth(ALL, "2027-02-01", "2027-01-11")).toBe("2027-02-01");
  expect(firstDayOfMonth(ALL, "2026-12-01", "2027-01-11")).toBe("2026-12-31");
  expect(calendarRange(ALL, "2027-01-04")).toEqual({ first: "2027-01-01", last: "2027-01-28" });
});

it("이름에는 나라를 한 번만 붙이고 날까지 남은 날수를 말한다", () => {
  expect([jobs, fomc, prices].map(eventTitle)).toEqual(["미국 12월 고용", "FOMC 기준금리", "소비자물가"]);
  expect(["2027-01-01", "2027-01-02", "2027-01-08", "2026-12-30"].map((day) => dayDistance(day, "2027-01-01"))).toEqual(["오늘", "내일", "7일 뒤", "2일 전"]);
});
