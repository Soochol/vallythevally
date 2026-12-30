import type { Locator, Page } from "@playwright/test";
import type { FinancialPoint } from "../src/api/generated/FinancialPoint";
import type { Fundamentals } from "../src/api/generated/Fundamentals";
import type { IndexMembers } from "../src/api/generated/IndexMembers";
import type { InvestorDay } from "../src/api/generated/InvestorDay";
import type { MoveReasons } from "../src/api/generated/MoveReasons";
import type { FixtureReply } from "./fixtures/scenario";
import { type Scenario, expect, test } from "./harness";
import { addWindows, chartReady, seedWatchlist, serveMarketData, useLook } from "./ui-audit-data";
import { headSymbol } from "./window-grab";

const CODE = "005930";
const NEWS_AT = Date.parse("2026-11-09T09:01:00+09:00") / 1000;

const SUMMARY_AT = Date.parse("2026-11-09T10:05:00+09:00") / 1000;

const card = (page: Page): Locator => page.getByTestId("symbol-card");
const bookName = (page: Page): Locator => headSymbol(page, "book");
const listName = (page: Page, code: string): Locator => page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${code}"] [data-symbol-card]`);

const facts = (symbol: string): Fundamentals => ({
  symbol, marketCap: 418_500_000_000_000, listedShares: 5_846_279_000, floatingShares: 4_383_314_000, floatingRate: 75, per: 28.51, pbr: 2.92, roe: 10.9, eps: 2_500, bps: 24_000,
  foreignExhaustionRate: 45.9, creditRate: 0.32, high52w: 100_000, low52w: 50_000, upperLimit: 91_000, lowerLimit: 49_000,
});

const investorDay = (index: number): InvestorDay => ({
  day: `2026-11-0${index + 2}`, closeWon: 70_000, changeRateBp: 0, volume: 1, turnoverMillionWon: 1, individual: 0, foreign: index % 2 === 0 ? -90_000 : 30_000, institution: 42_000, financialInvestment: 0, insurance: 0,
  investmentTrust: 0, otherFinancial: 0, bank: 0, pensionFund: 0, privateFund: 0, government: 0, otherCorporation: 0, domesticForeign: 0,
});

const point = (businessYear: number, value: number): FinancialPoint => ({ businessYear, reportCode: "11011", status: "available", reason: null, value, reportedValue: value, period: null, priceBucket: null, basis: null, currency: "KRW", inputs: [] });

const isQuarterly = (url: string) => new URL(url).searchParams.get("period") === "Q";

const quarter = (reportCode: string, amount: number, cumulative: number): FinancialPoint => ({
  ...point(2026, amount), reportCode, status: "not_calculable", reason: "period_unverified", value: null, reportedValue: null,
  inputs: [{ businessYear: 2026, reportCode, usage: "value", status: "available", reason: null, role: "thstrm_amount", amount: String(amount), period: null, verificationReason: "matching_context_missing", basis: "CFS", currency: "KRW", receipt: null, disclosedAt: null, contextId: null, sourceFile: null, fields: { thstrm_add_amount: String(cumulative) }, checkedAt: null, lastSuccessAt: null, failure: null, refreshVersion: 0 }],
});

const financials = (quarterly: boolean): FixtureReply => ({
  body: {
    symbol: CODE, period: quarterly ? "Q" : "Y", status: "ready", reason: null, failure: null, corpCode: null, fiscalMonth: 12, shareClass: null, shareClassReason: null, lastCheckedAt: null, lastAttemptAt: null, disclosureFailure: null, refreshVersion: 0, disclosureVersion: 0, latestCorrections: false,
    progress: { total: 0, completed: 0, failed: 0, pending: 0 },
    series: quarterly ? [
      { metric: "revenue", points: [quarter("11013", 133e12, 133e12), quarter("11012", 171e12, 304e12), quarter("11014", 195e12, 499e12)] },
      { metric: "operating_income", points: [quarter("11013", 57e12, 57e12), quarter("11012", 89e12, 146e12), quarter("11014", 107e12, 253e12)] },
    ] : [
      { metric: "revenue", points: [point(2022, 302e12), point(2023, 259e12), point(2024, 301e12), point(2025, 334e12)] },
      { metric: "operating_income", points: [point(2022, 43.4e12), point(2023, -6.6e12), point(2024, 32.7e12), point(2025, 43.6e12)] },
    ],
  },
});

function serveCard(scenario: Scenario): void {
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/day-summary`, (request) => {
    const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
    return { body: { symbol: CODE, venue, price: 71_600, previousClose: 70_200, open: 70_200, high: 72_000, low: 70_000, volume: 1_000, tradeValueWon: 71_600_000, t: SUMMARY_AT } };
  });
  scenario.on((url) => /\/fundamentals$/.test(url.pathname), (request) => ({ body: facts(decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "")) }));
  scenario.reply("/api/index-members", { body: { kospi200: [CODE], kosdaq150: [], krx300: [CODE] } satisfies IndexMembers });
  scenario.on((url) => /\/investor-days$/.test(url.pathname), () => ({ body: { unit: "amount", symbol: CODE, from: "2026-10-20", to: "2026-11-09", coverage: { kind: "whole_range" }, days: [0, 1, 2, 3, 4].map(investorDay), source: "kiwoom", skippedDays: [], undatedRows: [] } }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/move-reason`, { body: { symbol: CODE, direction: "up", items: [{ since: NEWS_AT, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:00:00", title: "HBM" } }] } satisfies MoveReasons });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/financials`, (request) => financials(isQuarterly(request.url())));
}

async function openCards(page: Page, scenario: Scenario, theme?: string): Promise<void> {
  await useLook(page, theme);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  serveCard(scenario);
  addWindows(scenario, [{ id: "book", link: null, kind: "book" }, { id: "trades", link: null, kind: "trades" }]);
  await page.goto(`/chart?symbol=${CODE}`);
  await chartReady(page);
  await expect(bookName(page)).toHaveText("삼성전자");
}

async function linger(page: Page, name: Locator, ms: number): Promise<void> {
  await name.hover();
  await page.clock.fastForward(ms);
}

for (const theme of ["editorial-dark", "editorial-light"]) {
  test(`창 머리 종목명에 머물면 종목명 바로 아래에 한 장이 뜬다 (${theme})`, async ({ page, scenario }) => {
    await openCards(page, scenario, theme);
    await linger(page, bookName(page), 400);

    await expect(card(page)).toBeVisible();
    await expect(page.getByTestId("symbol-card-badges").locator("i")).toContainText(["코스피", "코스피200", "KRX300", "NXT"]);
    for (const text of ["71,600 +1.99%", "최고가보다 28% 낮음", "HBM 공급 계약", "최근 5일 순매수", "43.8억주 · 75.0%", "상장 58.5억주", "28.5배", "45.9%", "+2,100억", "−6.6조", "253조2026", "3분기까지"]) await expect(card(page)).toContainText(text);
    await expect(page.getByTestId("symbol-card-years")).toBeVisible();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((animation) => animation.finished)));
    await page.screenshot({ path: test.info().outputPath("card.png") });

    const name = (await bookName(page).boundingBox())!;
    const drop = (await page.locator(".tip-drop", { has: card(page) }).boundingBox())!;
    expect(drop.y - (name.y + name.height)).toBeGreaterThanOrEqual(0);
    expect(drop.y - (name.y + name.height)).toBeLessThanOrEqual(12);
    expect(drop.x).toBeLessThanOrEqual(name.x + name.width);
    expect(drop.y + drop.height).toBeLessThanOrEqual(900);
  });
}

test("실적이 다른 값보다 늦게 와도 카드가 내용만큼 커진다", async ({ page, scenario }) => {
  await openCards(page, scenario);
  const annual = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/financials` && !isQuarterly(url.href));
  await linger(page, bookName(page), 400);
  await expect(card(page)).toContainText("45.9%");
  await annual.received;
  await expect(card(page)).not.toContainText("43.4조");
  annual.reply(financials(false));
  await expect(card(page)).toContainText("43.4조");
  const clippedHeight = () => page.locator(".tip-drop", { has: card(page) }).evaluate((drop) => drop.firstElementChild!.getBoundingClientRect().bottom - drop.getBoundingClientRect().bottom);
  await expect.poll(clippedHeight).toBeLessThanOrEqual(1);
});

test("벗어나거나 누르면 사라지고, 종목 입력을 연 동안에는 뜨지 않는다", async ({ page, scenario }) => {
  await openCards(page, scenario);
  await linger(page, bookName(page), 400);
  await expect(card(page)).toBeVisible();
  await page.mouse.move(2, 2);
  await expect(card(page)).toHaveCount(0);

  await page.clock.fastForward(1_000);
  await linger(page, bookName(page), 400);
  await expect(card(page)).toBeVisible();
  await bookName(page).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-popover")).toBeVisible();
  await page.clock.fastForward(1_000);
  await expect(card(page)).toHaveCount(0);
});

test("목록은 더 오래 머물러야 뜨고 다음 줄은 바로 바뀐다", async ({ page, scenario }) => {
  await openCards(page, scenario);
  const names = page.getByRole("complementary", { name: "관심종목" }).locator("[data-symbol-card]");
  const codes = await names.evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.symbolCard!).filter((code) => !code.startsWith("IDX:")));
  await linger(page, listName(page, codes[0]!).first(), 400);
  await expect(card(page)).toHaveCount(0);
  await page.clock.fastForward(300);
  await expect(card(page)).toBeVisible();
  await linger(page, listName(page, codes[1]!).first(), 20);
  await expect(card(page).locator("b").first()).toHaveText(await listName(page, codes[1]!).first().innerText());
});

test("아래에 자리가 없는 목록 줄에서는 종목명을 가리지 않게 창 옆에 뜬다", async ({ page, scenario }) => {
  await openCards(page, scenario);
  const name = listName(page, "068270").first();
  await linger(page, name, 700);
  await expect(card(page)).toBeVisible();
  const row = (await name.boundingBox())!;
  const drop = (await card(page).boundingBox())!;
  expect(drop.x >= row.x + row.width || drop.x + drop.width <= row.x).toBe(true);
  expect(drop.y + drop.height).toBeLessThanOrEqual(900);
});
