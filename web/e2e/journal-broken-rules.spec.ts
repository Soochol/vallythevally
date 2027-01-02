import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

test.use({ viewport: { width: 1600, height: 900 } });

async function openDemo(page: Page): Promise<void> {
  await page.clock.setSystemTime(new Date("2026-12-24T16:00:00+09:00"));
  await page.goto("/journal");
  await page.getByTestId("journal-enable-demo").click();
  await expect(page.locator(".jrn-row").first()).toBeVisible();
}

test("규칙을 넣으면 어긴 매매에 점이 찍히고, 규칙 어김으로 거르면 그 매매만 남는다", async ({ page }) => {
  await openDemo(page);
  await expect(page.getByTestId("journal-broken-dot")).toHaveCount(0);

  await page.getByTestId("journal-go-review").click();
  await page.getByTestId("journal-rule-add").click();
  await page.getByRole("menuitem", { name: /^더 사지 않기/ }).click();
  await expect(page.getByTestId("journal-rule")).toHaveCount(1);
  await page.getByTestId("journal-back-btn").click();
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();

  const rows = page.locator(".jrn-row");
  const marked = rows.filter({ has: page.getByTestId("journal-broken-dot") });
  await expect(marked.first()).toBeVisible();
  const broken = await marked.count();
  expect(broken).toBeLessThan(await rows.count());
  await marked.first().getByTestId("journal-broken-dot").hover();
  await expect(page.getByRole("tooltip")).toContainText(/어긴 규칙 내릴 때 더 사지 않기 · 지켰다면 [+−]/);

  await page.getByRole("combobox", { name: "태그 거르기" }).click();
  await page.getByRole("menuitemradio", { name: "규칙 어김" }).click();
  await expect(rows).toHaveCount(broken);
  await expect(marked).toHaveCount(broken);
});

test("매매 내역은 고른 기간의 매매에서 열리고 기간 밖의 매매는 옅다", async ({ page }) => {
  await openDemo(page);
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간" }).click();
  const rounds = page.getByTestId("journal-rounds");
  await page.locator(".jrn-row").first().click();
  const inside = rounds.locator(".jrn-round:not([data-outside])").first();
  await expect(rounds.locator(".jrn-round[data-outside]").first()).toBeAttached();
  await expect(inside).toBeInViewport();
});

test("매매가 없는 기간에는 가장 가까운 매매일로 가는 단추만 둔다", async ({ page }) => {
  await openDemo(page);
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "일", exact: true }).click();
  const empty = page.getByTestId("journal-empty-state");
  await expect(async () => {
    await page.getByRole("button", { name: "이전 기간" }).click();
    await expect(empty).toBeVisible({ timeout: 300 });
  }).toPass({ intervals: [50] });
  await expect(empty).toContainText("이 기간에는 매매가 없습니다");
  await expect(page.getByTestId("journal-summary-net")).toHaveCount(0);
  await page.getByTestId("journal-nearest-trade").click();
  await expect(page.locator(".jrn-row").first()).toBeVisible();
  await expect(empty).toHaveCount(0);
});
