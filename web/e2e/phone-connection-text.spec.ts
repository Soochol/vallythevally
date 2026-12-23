import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { expect, test } from "./harness";
import { PHONE } from "./phone";

test.use({ ...PHONE, viewport: { width: 360, height: 780 } });

test("폰 머리에서 사유 없는 연결 실패 문구가 줄어 지수 가격 칸을 누르지 않는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "failed", problem: null, retryAt: null, message: "raw" } satisfies KiwoomLinkStatus;
  await page.goto("/?screen=stock&code=IDX:001");
  const status = page.locator("header").getByRole("status").filter({ hasText: "시세에 연결하지 못했습니다" }).first();
  await expect(status).toBeVisible();
  await expect(status).toHaveText("시세에 연결하지 못했습니다");
  await expect(page.getByTestId("phone-stock-price")).not.toHaveText("—");
  const sizes = await page.evaluate(() => {
    const price = document.querySelector("[data-testid='phone-stock-price']")!;
    return { price: price.getBoundingClientRect().width, scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
  });
  expect(sizes.price).toBeGreaterThan(80);
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
});
