import type { Page } from "@playwright/test";
import { revealCard } from "./fixtures/market-page";
import { expect, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const tip = (page: Page) => page.locator(".tip-drop");

test("거래대금 막대의 툴팁은 막대 위 가운데에 뜨고 옆 막대로 옮기면 같은 풍선이 따라간다", async ({ page }) => {
  await page.goto("/");
  const bars = (await revealCard(page, "거래대금 추이")).getByRole("region", { name: "코스피", exact: true }).getByRole("listitem");
  await expect(bars.first()).toBeVisible();
  const count = await bars.count();
  const near = bars.nth(Math.floor(count / 2));
  const next = bars.nth(Math.floor(count / 2) + 1);
  await near.hover();
  await expect(tip(page)).toHaveText((await near.getAttribute("aria-label"))!);
  await tip(page).evaluate((node) => { node.dataset.same = "true"; });
  await next.hover();
  await expect(tip(page)).toHaveText((await next.getAttribute("aria-label"))!);
  await expect(tip(page)).toHaveAttribute("data-same", "true");
  const bar = (await next.boundingBox())!;
  const bubble = (await tip(page).boundingBox())!;
  expect(Math.abs(bubble.x + bubble.width / 2 - bar.x - bar.width / 2)).toBeLessThan(1);
  expect(Math.round(bar.y - bubble.y - bubble.height)).toBe(8);
  expect(Math.round(bubble.height)).toBe(28);
  await page.mouse.move(2, 2);
  await expect(tip(page)).toHaveCount(0);
});
