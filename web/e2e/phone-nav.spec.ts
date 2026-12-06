import type { AccountStatus } from "../src/api/generated/AccountStatus";
import { indexCardWithoutBreadth } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, chartOf, expect, test } from "./harness";
import { expectNoHorizontalScroll, openPhoneMoreItem, PHONE } from "./phone";

const SIGNED_OUT: AccountStatus = { state: "signed_out" };
const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "google",
  accountId: "0123456789abcdef0123",
  signedInAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};
const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

test.use(PHONE);

test("다섯 탭과 더보기 시트로 다섯 페이지를 오가고 행 높이가 52px 이상이다", async ({ page }) => {
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  await expect(tabs.getByRole("button")).toHaveCount(5);
  await expect(tabs.getByRole("button", { name: "차트", exact: true })).toHaveAttribute("aria-current", "page");

  await tabs.getByRole("button", { name: "시장", exact: true }).click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await expect(tabs.getByRole("button", { name: "시장", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "작업 영역으로" })).toHaveCount(0);
  await expect(page.locator(".page-frame-bar h1")).toHaveText("시장 종합");
  expect(await page.locator(".page-frame-bar h1").evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(20);
  await expectNoHorizontalScroll(page);

  await tabs.getByRole("button", { name: "더보기", exact: true }).click();
  const more = page.getByRole("dialog", { name: "더보기", exact: true });
  await expect(more).toBeVisible();
  const rowHeights = await more.locator("div.overflow-y-auto > button").evaluateAll((nodes) => nodes.map((n) => Math.round(n.getBoundingClientRect().height)));
  expect(rowHeights.length).toBeGreaterThanOrEqual(5);
  for (const height of rowHeights) expect(height).toBeGreaterThanOrEqual(52);
  await more.getByRole("button", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await expect(tabs.getByRole("button", { name: "더보기", exact: true })).toHaveAttribute("aria-current", "page");

  await openPhoneMoreItem(page, "ETF");
  await expect(page).toHaveURL(/\/etf$/);
  await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();
  await expect(tabs.getByRole("button", { name: "더보기", exact: true })).toHaveAttribute("aria-current", "page");

  await openPhoneMoreItem(page, "매매 복기");
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();
  await expect(tabs.getByRole("button", { name: "더보기", exact: true })).toHaveAttribute("aria-current", "page");

  await tabs.getByRole("button", { name: "차트", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page)).toBeVisible();
  await expect(tabs.getByRole("button", { name: "차트", exact: true })).toHaveAttribute("aria-current", "page");
});

test("관심종목·스크리너 겹침이 열린 채 다른 페이지로 가면 겹침이 닫히고 차트 탭으로 돌아오면 차트가 보인다", async ({ page }) => {
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });

  await tabs.getByRole("button", { name: "관심종목", exact: true }).click();
  await expect(page.locator("section[aria-label='관심종목']")).toBeVisible();
  await expect(tabs.getByRole("button", { name: "관심종목", exact: true })).toHaveAttribute("aria-pressed", "true");

  await tabs.getByRole("button", { name: "시장", exact: true }).click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.locator("section[aria-label='관심종목']")).toHaveCount(0);

  await tabs.getByRole("button", { name: "차트", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("section[aria-label='관심종목']")).toHaveCount(0);
  await expect(tabs.getByRole("button", { name: "차트", exact: true })).toHaveAttribute("aria-current", "page");

  await openPhoneMoreItem(page, "스크리너");
  await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
  await tabs.getByRole("button", { name: "시장", exact: true }).click();
  await expect(page.locator("aside[aria-label='스크리너']")).toHaveCount(0);
  await tabs.getByRole("button", { name: "차트", exact: true }).click();
  await expect(page.locator("aside[aria-label='스크리너']")).toHaveCount(0);
  await expect(tabs.getByRole("button", { name: "차트", exact: true })).toHaveAttribute("aria-current", "page");
});

test("랜딩과 로그아웃 화면에는 하단 탭 줄이 없다", async ({ page, scenario }) => {
  scenario.live.account = SIGNED_OUT;
  await page.goto("/market");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);

  scenario.live.account = SIGNED_IN;
  await page.goto("/home");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
});

test("공개 모드에서도 더보기 시트에 계정 카드와 차트 이미지 내려받기가 있다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "더보기", exact: true }).click();
  const more = page.getByRole("dialog", { name: "더보기", exact: true });
  await expect(more).toBeVisible();
  await expect(more.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(more.getByRole("button", { name: "계정 설정", exact: true })).toBeVisible();
  await expect(more.getByRole("button", { name: "일반 · 화면 설정", exact: true })).toBeVisible();
  await expect(more.getByRole("button", { name: "모으기", exact: true })).toHaveCount(0);
  await expect(more.getByRole("button", { name: "차트 이미지 내려받기", exact: true })).toBeVisible();
});

test("페이지 자료가 늦게 도착해도 하단 탭 줄 위치가 밀리지 않는다", async ({ page, scenario }) => {
  const held = scenario.hold((url) => url.pathname === "/api/market-overview/index");
  await page.goto("/market");
  await held.received;
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  await expect(tabs).toBeVisible();
  const before = await tabs.boundingBox();
  held.reply({ body: indexCardWithoutBreadth("kospi") });
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toContainText("2,650.12");
  const after = await tabs.boundingBox();
  expect(Math.round(after!.y)).toBe(Math.round(before!.y));
  expect(Math.round(after!.height)).toBe(Math.round(before!.height));
});
