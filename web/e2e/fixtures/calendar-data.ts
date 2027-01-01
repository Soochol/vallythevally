import type { MarketCalendarEvent } from "../../src/api/generated/MarketCalendarEvent";
import type { Scenario } from "../harness";

const at = (text: string) => ({ kind: "at" as const, at: Date.parse(`${text}:00+09:00`) / 1000 });

export const calendarEvent = (name: string, day: string, timing: MarketCalendarEvent["timing"], rest: Partial<MarketCalendarEvent> = {}): MarketCalendarEvent => ({
  day, timing, name, region: "korea", kind: "indicator", importance: "normal", expected: false, source: "한국은행", ...rest,
});

const CALENDAR_EVENTS: readonly MarketCalendarEvent[] = [
  calendarEvent("9월 국제수지", "2026-11-09", at("2026-11-09T08:00"), { importance: "low" }),
  calendarEvent("가나다 청약", "2026-11-09", { kind: "through", lastDay: "2026-11-10" }, { kind: "offering", source: "DART" }),
  calendarEvent("10월 소비자물가", "2026-11-09", at("2026-11-09T22:30"), { region: "us", importance: "high", source: "미국 노동통계국" }),
  calendarEvent("옵션 만기", "2026-11-12", at("2026-11-12T15:20"), { kind: "closure", expected: true, source: "한국거래소" }),
  calendarEvent("FOMC 의사록", "2026-11-19", at("2026-11-19T04:00"), { region: "us", kind: "rate", source: "미국 연준" }),
  calendarEvent("FOMC 기준금리", "2026-12-10", at("2026-12-10T04:00"), { region: "us", kind: "rate", importance: "high", source: "미국 연준" }),
];

export const serveCalendar = (scenario: Scenario): void => serveCalendarEvents(scenario, CALENDAR_EVENTS);

export function serveCalendarEvents(scenario: Scenario, events: readonly MarketCalendarEvent[]): void {
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: [...events] } });
}
