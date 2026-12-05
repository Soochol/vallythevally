import type { PublicSession } from "./fixtures/public-mode-data";
import { maintenanceReply } from "./fixtures/kiwoom-outage";
import { cell, chartOf, expect, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const NOW_SECONDS = Date.parse("2026-11-09T10:00:00+09:00") / 1000;
const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const banner = (page: import("@playwright/test").Page) => page.locator('[data-testid="shell-banner"][data-banner="outage"]');

test("점검 응답이면 칸과 전역 배너가 점검이라고 알리고, 닫으면 배너만 사라진다", async ({ page, scenario }) => {
  scenario.reply("/api/bars", maintenanceReply(NOW_SECONDS + 30));
  await page.goto("/");
  const overlay = cell(page).getByRole("alert");
  await expect(overlay).toContainText("키움이 점검 중인 것으로 보입니다");
  await expect(overlay).toContainText(/\d+초 뒤 다시 시도할 수 있습니다/);
  await expect(overlay.getByRole("button", { name: "다시 시도" })).toBeVisible();
  await expect(banner(page)).toContainText("키움이 점검 중인 것으로 보입니다(10:00부터)");
  await expect(banner(page)).toContainText("실시간 호가·주문은 쉽니다");
  await banner(page).getByRole("button", { name: "닫기" }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(overlay).toBeVisible();
});

test("공개 모드에서도 점검 배너가 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.reply("/api/bars", maintenanceReply(null));
  await page.goto("/");
  await expect(banner(page)).toContainText("키움이 점검 중인 것으로 보입니다");
  await expect(cell(page).getByRole("alert")).toContainText("점검이 끝나면 다시 시도하세요");
});

test("받아 둔 봉이 있으면 다시 받기가 점검으로 실패해도 봉을 지우지 않고, 다시 시도로 복구하면 경고와 배너를 거둔다", async ({ page, scenario }) => {
  let down = false;
  scenario.on("/api/bars", () => (down ? maintenanceReply(NOW_SECONDS + 20) : { body: scenario.market.page({ symbol: "086520" }) }));
  await page.goto("/?symbol=086520");
  const chart = chartOf(cell(page));
  await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const count = await chart.getAttribute("data-bar-count");
  const subscription = scenario.live.subscriptions().find((s) => s.symbol === "086520" && s.period === "D");
  expect(subscription).toBeDefined();
  down = true;
  scenario.live.emit({ type: "reload", sub: subscription!.sub, seq: 1_000_000, reason: "replaced", from: null });
  const kept = cell(page).getByTestId("cell-kept-bars");
  await expect(kept).toContainText("키움 점검·장애로 새로 받지 못했습니다. 보던 봉을 그대로 보여 드립니다. 실시간이 아닙니다.");
  await expect(chart).toHaveAttribute("data-bar-count", count!);
  await expect(banner(page)).toBeVisible();
  down = false;
  await kept.getByRole("button", { name: "다시 시도" }).click();
  await expect(kept).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
  await expect(chart).toHaveAttribute("data-bar-count", count!);
});
