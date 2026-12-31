import type { Page } from "@playwright/test";
import { section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const gauge = (page: Page) => section(page, "river").getByRole("button", { name: /^공포와 탐욕/ });
const detail = (page: Page) => section(page, "river").getByRole("region", { name: "공포와 탐욕 1년" });
const plot = (page: Page) => section(page, "river").locator(".rv-plot");

test.use({ viewport: { width: 1440, height: 900 } });

test("코스닥 옆 계기판은 지수와 같은 줄에 맞춰 놓이고 강을 가리지 않는다", async ({ page }) => {
  await page.goto("/");
  await expect(gauge(page)).toHaveAccessibleName("공포와 탐욕 54 중립");
  const [box, kosdaq, river] = [(await gauge(page).boundingBox())!, (await section(page, "river").getByRole("button", { name: /^코스닥/ }).boundingBox())!, (await section(page, "river").locator(".rv-plot").boundingBox())!];
  expect(box.x).toBeGreaterThanOrEqual(kosdaq.x + kosdaq.width);
  expect(box.y + box.height).toBeLessThanOrEqual(river.y + 1);
  const drawn = (await gauge(page).locator("svg").boundingBox())!;
  expect(Math.abs(drawn.y - kosdaq.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(drawn.y + drawn.height - (kosdaq.y + kosdaq.height))).toBeLessThanOrEqual(2);
});

test("계기판을 누르면 강 자리가 1년과 재료로 바뀌고, 다시 누르거나 지수를 고르면 강으로 돌아온다", async ({ page }) => {
  await page.goto("/");
  await expect(plot(page)).toBeVisible();
  const next = section(page, "top");
  const before = (await next.boundingBox())!.y;
  await gauge(page).click();
  await expect(gauge(page)).toHaveAttribute("aria-pressed", "true");
  await expect(detail(page).getByRole("heading")).toHaveText("한 달 만에 공포에서 벗어났습니다");
  for (const past of ["어제48", "1주 전48", "한 달 전23", "1년 전80"]) await expect(detail(page)).toContainText(past);
  await expect(detail(page).getByRole("button", { name: /^추세/ })).toContainText("코스피가 125일 평균보다 16.0% 낮음");
  await expect(plot(page)).toBeHidden();
  expect(Math.abs((await next.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  await gauge(page).click();
  await expect(detail(page)).toHaveCount(0);
  await expect(plot(page)).toBeVisible();
  await gauge(page).click();
  await section(page, "river").getByRole("button", { name: /^코스닥/ }).click();
  await expect(detail(page)).toHaveCount(0);
  await expect(plot(page)).toBeVisible();
});

test("선 위의 날을 가리키면 계기판과 재료가 그날 값으로 움직이고, 떼면 마지막 날로 돌아온다", async ({ page }) => {
  await page.goto("/");
  await gauge(page).click();
  const trend = detail(page).getByRole("button", { name: /^추세/ });
  await expect(trend).toContainText("20");
  await detail(page).getByRole("img").hover();
  await expect(gauge(page)).toContainText("극단적 탐욕");
  await expect(detail(page).getByRole("heading")).toHaveText(/^2026년 \d+월 \d+일$/);
  await expect(trend).toContainText("80");
  await trend.click();
  await expect(trend).toHaveAttribute("aria-pressed", "true");
  await expect(gauge(page)).toContainText("중립");
});

test("점수를 받지 못하면 계기판 자리를 비우고 지수는 그대로 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/fear-greed", () => ({ status: 503, body: { error: { code: "not_prepared", message: "공포와 탐욕 점수가 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/");
  await expect(section(page, "river").getByRole("button", { name: /^코스닥/ })).toBeVisible();
  await expect(gauge(page)).toHaveCount(0);
});

for (const width of [1180, 800]) {
  test(`창 폭이 ${width}px이어도 계기판과 상세가 잘리거나 겹치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const box = (await gauge(page).boundingBox())!;
    const kosdaq = (await section(page, "river").getByRole("button", { name: /^코스닥/ }).boundingBox())!;
    const stage = (await section(page, "river").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(kosdaq.x + kosdaq.width);
    expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    await gauge(page).click();
    const last = (await detail(page).getByRole("button", { name: /^빚내서 투자/ }).boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    expect(last.y + last.height).toBeLessThanOrEqual((await section(page, "top").boundingBox())!.y);
  });
}
