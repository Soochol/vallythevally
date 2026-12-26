import type { Page } from "@playwright/test";
import type { Scenario } from "./harness";

const PAUSE_LEAD_MS = 3_000;

const daySummaryRequests = (scenario: Scenario, symbol: string): number =>
  scenario.requests.filter((request) => new URL(request.url()).pathname === `/api/symbols/${symbol}/day-summary`).length;

export async function daySummariesAfterChart(page: Page, scenario: Scenario, symbol: string, openChart: () => Promise<void>): Promise<() => number> {
  const chartSummary = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/symbols/${symbol}/day-summary`);
  await openChart();
  await (await chartSummary).finished();
  await page.clock.pauseAt(await page.evaluate((lead) => Date.now() + lead, PAUSE_LEAD_MS));
  const askedByChart = daySummaryRequests(scenario, symbol);
  return () => daySummaryRequests(scenario, symbol) - askedByChart;
}
