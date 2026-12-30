import type { Locator, Page } from "@playwright/test";
import { canvasWindow, expect, openChart, test, windowHeaderById } from "./harness";
import { layoutTrigger } from "./workspace-overview";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const restPointer = (page: Page) => page.mouse.move(720, 4);

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 창의 자리를 찾았습니다");
  return box;
}

test("첫 화면은 차트 왼쪽, 관심종목·조건검색 오른쪽 위·아래로 겹치지 않고 경고 점·저장 점·채운 주 버튼이 없다", async ({ page }) => {
  await openChart(page);
  const [chart, watchlist, screener] = await Promise.all([boxOf(canvasWindow(page, "cell-0")), boxOf(canvasWindow(page, "watchlist")), boxOf(canvasWindow(page, "screener"))]);
  expect(watchlist.x).toBeGreaterThan(chart.x + chart.width);
  expect(screener.x).toBe(watchlist.x);
  expect(screener.width).toBe(watchlist.width);
  expect(screener.y).toBeGreaterThan(watchlist.y + watchlist.height);
  await expect(layoutTrigger(page)).toHaveAccessibleDescription("열린 창 3");
  await expect(layoutTrigger(page).locator(".rail-layout-dot")).toHaveCount(0);
  const newScreen = canvasWindow(page, "screener").getByRole("button", { name: "새 조건식", exact: true });
  await expect(newScreen).toBeVisible();
  await expect(newScreen).toHaveClass(/\bbtn-line\b/);
  await expect(page.locator("[data-canvas-stage] .btn-primary")).toHaveCount(0);
});

test("창 머리의 항상 위·크게 보기·닫기와 끈 연동 점은 지표·설정은 머리에 포인터나 키보드 초점이 있을 때만 보이고 켠 항상 위는 늘 보인다", async ({ page }) => {
  await openChart(page);
  const head = windowHeaderById(page, "cell-0");
  const pin = head.getByRole("button", { name: "차트 항상 위", exact: true });
  const maximize = head.getByRole("button", { name: "차트 크게 보기", exact: true });
  const close = head.getByRole("button", { name: "차트 닫기", exact: true });
  const linkDot = head.locator(".link-dot");
  const settings = head.getByRole("button", { name: "지표·설정", exact: true });
  await restPointer(page);
  const tools = head.locator(".head-tools");
  for (const hidden of [pin, maximize, close, linkDot, tools]) await expect(hidden).toHaveCSS("opacity", "0");

  await canvasWindow(page, "cell-0").hover({ position: { x: 300, y: 200 } });
  for (const hidden of [pin, maximize, close, linkDot, tools]) await expect(hidden).toHaveCSS("opacity", "0");

  await head.hover({ position: { x: 12, y: 36 } });
  for (const shown of [pin, maximize, close, linkDot, tools]) await expect(shown).toHaveCSS("opacity", "1");
  await expect(settings).toBeVisible();

  await restPointer(page);
  await expect(close).toHaveCSS("opacity", "0");
  await page.keyboard.press("Shift");
  await head.focus();
  for (const shown of [pin, maximize, close]) await expect(shown).toHaveCSS("opacity", "1");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await pin.click();
  await expect(head.getByRole("button", { name: "차트 항상 위 해제", exact: true })).toHaveAttribute("aria-pressed", "true");
  await restPointer(page);
  await expect(close).toHaveCSS("opacity", "0");
  await expect(head.getByRole("button", { name: "차트 항상 위 해제", exact: true })).toHaveCSS("opacity", "1");
});
