import type { Locator } from "@playwright/test";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { expect, test } from "./harness";
import { expectNoHorizontalScroll, PHONE } from "./phone";

test.use({ ...PHONE, viewport: { width: 360, height: 780 } });

const clippedWidth = (text: Locator) => text.evaluate((element) => element.scrollWidth - element.clientWidth);

test("폰 머리의 연결 실패 표시는 짧은 말이 잘리지 않고 자세한 말은 접근성 이름에 있다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "failed", problem: null, retryAt: null, message: "raw" } satisfies KiwoomLinkStatus;
  await page.goto("/?screen=stock&code=IDX:001");
  const status = page.locator("header").getByRole("status").filter({ hasText: "연결 실패" }).first();
  await expect(status).toHaveText("연결 실패");
  await expect(status.getByRole("button", { name: "시세에 연결하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요" })).toBeVisible();
  await expect(page.getByTestId("phone-stock-price")).not.toHaveText("—");
  expect(await clippedWidth(status.getByText("연결 실패"))).toBe(0);
  const sizes = await page.evaluate(() => {
    const price = document.querySelector("[data-testid='phone-stock-price']")!;
    return { price: price.getBoundingClientRect().width, scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
  });
  expect(sizes.price).toBeGreaterThan(80);
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
});

for (const { name, link, shown, action } of [
  { name: "다시 시도", link: { state: "failed", problem: "network", retryAt: null }, shown: "끊김", action: "재시도" },
  { name: "연결 전", link: { state: "disconnected", atStart: "keptDisconnected" }, shown: "연결 전", action: "연결" },
  { name: "토큰 파일", link: { state: "failed", problem: "tokenFileUnusable" }, shown: "토큰 파일 오류", action: null },
] as const) {
  test(`폰 머리의 ${name} 표시는 360px의 백만 원대 종목에서도 잘리지 않는다`, async ({ page, scenario }) => {
    scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, ...link, message: "raw" } satisfies KiwoomLinkStatus;
    await page.goto("/?screen=stock&code=207940");
    await expect(page.getByTestId("phone-stock-price")).toHaveText(/^\d,\d{3},\d{3}$/);
    const status = page.getByTestId("phone-stock-header").getByRole("status").filter({ hasText: shown });
    await expect(status).toBeVisible();
    expect(await clippedWidth(status.getByText(shown, { exact: true }))).toBe(0);
    if (action !== null) expect(await clippedWidth(status.getByText(action, { exact: true }))).toBe(0);
    await expectNoHorizontalScroll(page);
  });
}
