import type { Page } from "@playwright/test";
import { pauseClock, type Scenario } from "./harness";

const daySummaryRequests = (scenario: Scenario, symbol: string): number =>
  scenario.requests.filter((request) => new URL(request.url()).pathname === `/api/symbols/${symbol}/day-summary`).length;

export async function daySummariesAfterChart(page: Page, scenario: Scenario, symbol: string, openChart: () => Promise<void>): Promise<() => number> {
  const chartSummary = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/symbols/${symbol}/day-summary`);
  await openChart();
  await (await chartSummary).finished();
  await pauseClock(page);
  const askedByChart = daySummaryRequests(scenario, symbol);
  return () => daySummaryRequests(scenario, symbol) - askedByChart;
}
