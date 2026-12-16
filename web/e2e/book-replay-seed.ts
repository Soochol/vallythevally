import type { Page } from "@playwright/test";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import type { BookReplayMeta } from "../src/api/generated/BookReplayMeta";
import type { Scenario } from "./harness";

export const replayMetaOf = (day: BookReplayDay, overrides: Partial<BookReplayMeta> = {}): BookReplayMeta => ({
  symbol: day.symbol,
  date: day.date,
  coverage: day.coverage,
  resolution: "minute_only",
  spanMinutes: 1,
  previousClose: day.previousClose,
  ...(day.venueScope === undefined ? {} : { venueScope: day.venueScope }),
  covered: day.covered,
  gapsMs: [],
  spans: [],
  minutes: [],
  ...overrides,
});

export function seedBookReplay(scenario: Scenario, code: string, days: readonly BookReplayDay[], collectedDates: readonly string[] = days.filter((day) => day.coverage === "collected").map((day) => day.date)): void {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/book-replay/days`, { body: { symbol: code, days: [...collectedDates] } });
  scenario.on(
    (url) => url.pathname === `/api/symbols/${code}/book-replay/meta`,
    (request) => {
      const date = new URL(request.url()).searchParams.get("date");
      const day = days.find((candidate) => candidate.date === date) ?? days[days.length - 1];
      return { body: day === undefined ? replayMetaOf({ symbol: code, date: date ?? "", coverage: "day_not_collected", previousClose: null, covered: [], books: [], trades: [] }) : replayMetaOf(day) };
    },
  );
}

export const chartReplayToggle = (page: Page) => page.getByTestId("chart-replay-toggle");
export const chartReplayBar = (page: Page) => page.getByTestId("chart-replay-bar");
