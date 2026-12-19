import { card, revealCard, section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const flowPanel = (page: import("@playwright/test").Page) => card(page, "누적 순매수");
const periodOf = (page: import("@playwright/test").Page) => flowPanel(page).getByRole("group", { name: "기간" });
const unitOf = (page: import("@playwright/test").Page) => flowPanel(page).getByRole("group", { name: "단위" });

test("기간을 60일로 바꾸면 두 시장의 누적선·거래대금·신용융자를 다시 받고 주 단위가 거래대금에 적용되며 새로고침해도 남는다", async ({ page, scenario }) => {
  await page.goto("/market");
  await expect(periodOf(page).getByRole("button", { name: "오늘" })).toHaveAttribute("aria-pressed", "true");
  await expect(unitOf(page)).toHaveCount(0);

  await periodOf(page).getByRole("button", { name: "60일", exact: true }).click();
  await expect(page).toHaveURL(/period=60/);
  await expect(flowPanel(page).getByRole("img", { name: "코스피 최근 60일 누적 순매수" })).toBeVisible();
  const turnover = await revealCard(page, "거래대금 추이");
  await expect(turnover.getByRole("list", { name: "일별 거래대금" })).toHaveCount(2);
  for (const market of ["kospi", "kosdaq"]) {
    for (const route of ["turnover", "credit"]) {
      await expect.poll(() => scenario.requests.some((request) => request.url().includes(`/${route}?market=${market}&period=60`))).toBe(true);
    }
  }
  await expect.poll(() => scenario.requests.some((request) => request.url().includes("/flow?market=kospi&period=60"))).toBe(true);

  await unitOf(page).getByRole("button", { name: "주" }).click();
  await expect(page).toHaveURL(/unit=week/);
  await expect(turnover.getByRole("list", { name: "주별 하루 평균 거래대금" })).toHaveCount(2);

  await page.reload();
  await expect(unitOf(page).getByRole("button", { name: "주" })).toHaveAttribute("aria-pressed", "true");
  await expect(periodOf(page).getByRole("button", { name: "60일", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("5년을 고르면 주 단위로 바뀌고 일 단위는 막히며 월 단위는 거래대금도 달마다 묶고 새로고침해도 남는다", async ({ page, scenario }) => {
  await page.goto("/market?period=60&unit=day");
  await periodOf(page).getByRole("button", { name: "5년" }).click();
  await expect(page).toHaveURL(/period=5y/);
  await expect(page).not.toHaveURL(/unit=/);
  await expect(unitOf(page).getByRole("button", { name: "주" })).toHaveAttribute("aria-pressed", "true");
  await expect(unitOf(page).getByRole("button", { name: "일" })).toBeDisabled();
  await expect(flowPanel(page).getByRole("img", { name: "코스피 최근 5년 누적 순매수" })).toBeVisible();
  await expect.poll(() => scenario.requests.some((request) => /\/api\/bars\?symbol=IDX%3A001&period=D&limit=1000$/.test(request.url()))).toBe(true);

  await unitOf(page).getByRole("button", { name: "월" }).click();
  await expect(page).toHaveURL(/unit=month/);
  const turnover = await revealCard(page, "거래대금 추이");
  await expect(turnover.getByRole("list", { name: "월별 하루 평균 거래대금" })).toHaveCount(2);
  for (const market of ["kospi", "kosdaq"]) {
    await expect.poll(() => scenario.requests.some((request) => request.url().includes(`/turnover?market=${market}&period=5y`))).toBe(true);
  }

  await page.reload();
  await expect(unitOf(page).getByRole("button", { name: "월" })).toHaveAttribute("aria-pressed", "true");
  await expect(periodOf(page).getByRole("button", { name: "5년" })).toHaveAttribute("aria-pressed", "true");
});

test("신용융자 잔고는 시장마다 증감 선을 그리고 마지막 잔고와 기간 증감을 적는다", async ({ page, scenario }) => {
  await page.goto("/market?period=120");
  const credit = await revealCard(page, "신용융자 잔고");
  for (const [market, balance] of [["코스피", "19.1조"], ["코스닥", "6.2조"]] as const) {
    const column = credit.getByRole("region", { name: market, exact: true });
    await expect(column.getByRole("img", { name: `${market} 최근 120일 신용융자 잔고 증감` })).toBeVisible();
    await expect(column.locator('.mk-line[data-line="credit"]')).toHaveAttribute("d", /^M/);
    await expect(column.getByTestId("credit-latest")).toContainText(balance);
    await expect(column.getByTestId("credit-latest")).toContainText("+1,200억");
  }
  for (const market of ["kospi", "kosdaq"] as const) {
    await expect.poll(() => scenario.requests.some((request) => request.url().includes(`/credit?market=${market}&period=120`))).toBe(true);
  }
  await expect(section(page, "turnoverCredit")).toBeVisible();
});
