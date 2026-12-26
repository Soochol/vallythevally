import { describe, expect, it } from "vitest";
import type { MarketCalendarEvent } from "../../../api/generated/MarketCalendarEvent";
import { dayListing, detailDate, eventsByDay, fiveDays, headlineOf, isPast, monthCellLabel, monthDays, nextEvent, timingLabel, untilLabel } from "./calendarModel";

const kst = (text: string) => Date.parse(`${text}:00+09:00`) / 1000;
const NOW = kst("2027-01-13T14:10");

const event = (name: string, day: string, timing: MarketCalendarEvent["timing"], rest: Partial<MarketCalendarEvent> = {}): MarketCalendarEvent => ({
  day, timing, name, region: "korea", kind: "indicator", importance: "normal", expected: false, source: "한국은행", ...rest,
});
const timed = (name: string, at: string, rest?: Partial<MarketCalendarEvent>) => event(name, at.slice(0, 10), { kind: "at", at: kst(at) }, rest);

const usPrices = timed("12월 소비자물가", "2027-01-13T22:30", { region: "us", importance: "high" });
const usExpiry = timed("옵션 만기", "2027-01-16T06:00", { region: "us", kind: "closure", importance: "low" });
const subscription = event("가나다 청약", "2027-01-12", { kind: "through", lastDay: "2027-01-13" }, { kind: "offering" });
const rate = event("금통위 기준금리", "2027-01-14", { kind: "undecided" }, { kind: "rate", importance: "high" });

describe("날짜 칸", () => {
  it("오늘부터 평일 다섯 날이고 주말에는 월요일부터다", () => {
    expect(fiveDays("2027-01-13")).toEqual(["2027-01-13", "2027-01-14", "2027-01-15", "2027-01-18", "2027-01-19"]);
    expect(fiveDays("2027-01-16")[0]).toBe("2027-01-18");
    expect(fiveDays("2027-01-17")[0]).toBe("2027-01-18");
  });

  it("한 달은 이번 주 월요일부터 다섯 주이고 달이 바뀌는 칸에만 달을 적는다", () => {
    const days = monthDays("2027-01-13");
    expect([days[0], days[5], days.at(-1), days.length]).toEqual(["2027-01-11", "2027-01-18", "2027-02-12", 25]);
    expect(monthCellLabel(days[0]!, undefined)).toBe("1월 11일");
    expect(monthCellLabel("2027-01-12", days[0])).toBe("12");
    expect(monthCellLabel("2027-02-01", "2027-01-29")).toBe("2월 1일");
  });

  it("토요일 새벽 일정은 금요일 칸에 날짜를 붙여 두고 진행 중인 청약은 오늘 칸에 남는다", () => {
    const byDay = eventsByDay([usExpiry, subscription, rate], fiveDays("2027-01-13"), "all");
    expect(byDay.get("2027-01-15")).toEqual([usExpiry]);
    expect(timingLabel(usExpiry, "2027-01-15")).toBe("16일 06:00");
    expect(byDay.get("2027-01-13")).toEqual([subscription]);
    expect(timingLabel(subscription, "2027-01-13")).toBe("~13일");
    expect([...eventsByDay([usExpiry, rate], fiveDays("2027-01-13"), "rate").values()].flat()).toEqual([rate]);
  });
});

const earnings = (name: string, marketCapMillionWon?: number, rest?: Partial<MarketCalendarEvent>) =>
  event(`${name} 실적`, "2027-01-14", { kind: "undecided" }, { kind: "earnings", expected: true, source: "DART", marketCapMillionWon, ...rest });
const names = (events: readonly MarketCalendarEvent[]) => events.map((item) => item.name);

describe("접힌 실적", () => {
  const unknown = earnings("모름");
  const small = earnings("소형", 10);
  const large = earnings("대형", 1000);
  const middle = earnings("중형", 100);
  const day = [unknown, small, rate, large, usPrices, middle];

  it("실적이 아닌 일정을 주어진 순서로 먼저 두고 실적은 시가총액이 큰 순, 없는 것은 뒤에 둔다", () => {
    const listing = dayListing(day, 5, false, null);
    expect(names(listing.shown)).toEqual(["금통위 기준금리", "12월 소비자물가", "대형 실적", "중형 실적", "소형 실적", "모름 실적"]);
    expect(listing.over).toBe(0);
  });

  it("한도를 넘는 실적만 접고 건수를 알려 주며 펼치면 모두 보인다", () => {
    const folded = dayListing(day, 2, false, null);
    expect(names(folded.shown)).toEqual(["금통위 기준금리", "12월 소비자물가", "대형 실적", "중형 실적"]);
    expect(folded.over).toBe(2);
    const open = dayListing(day, 2, true, null);
    expect(open.shown).toHaveLength(6);
    expect(open.over).toBe(2);
  });

  it("강조할 실적은 접힐 자리여도 한도 안에서 보인다", () => {
    const listing = dayListing(day, 2, false, unknown);
    expect(names(listing.shown)).toEqual(["금통위 기준금리", "12월 소비자물가", "대형 실적", "모름 실적"]);
    expect(listing.over).toBe(2);
  });

  it("실적이 아닌 일정은 한도보다 많아도 접지 않는다", () => {
    const rates = [rate, usPrices, usExpiry];
    expect(dayListing(rates, 2, false, null)).toEqual({ shown: rates, over: 0 });
  });
});

describe("다음 일정", () => {
  it("보이는 날 가운데 아직 오지 않은 가장 중요한 첫 일정이다", () => {
    const past = timed("12월 고용", "2027-01-13T08:00", { importance: "high" });
    const later = timed("4분기 GDP 속보", "2027-01-21T08:00", { importance: "high" });
    const days = fiveDays("2027-01-13");
    expect(isPast(past, NOW)).toBe(true);
    expect(nextEvent([past, usPrices, rate, later], days, NOW)).toBe(usPrices);
    expect(nextEvent([past, later], days, NOW)).toBeNull();
  });

  it("시각이 정해지지 않은 결정은 그날 정오부터 지난 일정이다", () => {
    const usProducerPrices = timed("12월 생산자물가", "2027-01-14T22:30", { region: "us" });
    const days = fiveDays("2027-01-14");
    expect(nextEvent([rate, usProducerPrices], days, kst("2027-01-14T11:59"))).toBe(rate);
    expect(nextEvent([rate, usProducerPrices], days, kst("2027-01-14T12:00"))).toBe(usProducerPrices);
  });

  it("시각이 정해지지 않은 실적은 그날이 다 지나야 지난 일정이다", () => {
    const report = earnings("가나전자", 1);
    const days = fiveDays("2027-01-14");
    for (const time of ["2027-01-14T15:00", "2027-01-14T23:59"]) {
      expect(isPast(report, kst(time))).toBe(false);
      expect(nextEvent([report], days, kst(time))).toBe(report);
    }
    expect(isPast(report, kst("2027-01-15T00:00"))).toBe(true);
  });

  it("남은 시간을 분·시간·날로 적는다", () => {
    expect(untilLabel(usPrices, NOW)).toBe("8시간 20분 뒤");
    expect(untilLabel(usPrices, kst("2027-01-13T22:00"))).toBe("30분 뒤");
    expect(untilLabel(usPrices, kst("2027-01-11T09:00"))).toBe("2일 뒤");
    expect(untilLabel(rate, NOW)).toBe("1일 뒤");
    expect(untilLabel(rate, kst("2027-01-14T08:00"))).toBeNull();
  });

  it.each([
    [usPrices, "오늘 밤 10시 30분에 미국 12월 소비자물가가 나옵니다"],
    [rate, "내일 금통위 기준금리가 정해집니다"],
    [timed("FOMC 기준금리", "2027-01-28T04:00", { region: "us", kind: "rate" }), "1월 28일 새벽 4시에 FOMC 기준금리가 정해집니다"],
    [event("기준금리 결정", "2027-01-22", { kind: "undecided" }, { region: "japan", kind: "rate" }), "1월 22일 일본 기준금리가 정해집니다"],
    [timed("제논 신규상장", "2027-01-19T09:00", { kind: "offering" }), "1월 19일 오전 9시에 제논이 상장합니다"],
    [timed("선물·옵션 동시 만기", "2027-01-14T15:20", { kind: "closure" }), "내일 오후 3시 20분에 선물·옵션 동시 만기입니다"],
    [earnings("애플", 1, { region: "us", day: "2027-01-29", timing: { kind: "at", at: kst("2027-01-29T06:00") } }), "1월 29일 오전 6시에 미국 애플 실적이 나옵니다"],
  ])("한 문장으로 말한다 %#", (item, sentence) => {
    expect(headlineOf(item, NOW)).toBe(sentence);
  });

  it("자세한 날짜는 요일까지 적는다", () => {
    expect(detailDate(usPrices)).toBe("1월 13일 (수) 22:30");
    expect(detailDate(subscription)).toBe("1월 12일 (화) ~ 1월 13일 (수)");
    expect(detailDate(rate)).toBe("1월 14일 (목) 시각 미정");
  });
});
