import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { cell, DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";
import { detailRegion, rightPanel } from "./indicator-ui";
import { PHONE } from "./phone";

test.use({ clockStart: "20261109100030" });

const MA20 = { id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } };
const MACD = { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style: { colors: ["ind-3", "ind-4", "ind-5"], width: 1 } };
const RSI = { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-6"], width: 1 } };

function seedThreePanes(scenario: Scenario) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    indicators: [MA20, MACD, RSI],
    compare: [],
    panels: [
      { id: "p-macd", stretch: 0.25 },
      { id: "p-rsi", stretch: 0.25 },
    ],
  };
  scenario.documents.saveLayout({
    id,
    name,
    sync,
    placement,
    revision: revision + 1,
    windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "D", chartSettings }),
  });
}

async function open(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소입니다");
  return box;
}

const row = (page: Page, id: string) => cell(page).locator(`[data-indicator-row="${id}"]`);

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1440, height: 600 },
]) {
  test(`데스크톱 ${viewport.width}×${viewport.height}: 상단·중간·하단 패인 범례 전환 시 우측 사이드 패널 위치 이동 0px·하단 잘림 0px`, async ({ page, scenario }) => {
    seedThreePanes(scenario);
    await page.setViewportSize(viewport);
    await open(page);

    await row(page, "m20").locator("[data-indicator-edit]").click();
    await expect(page.getByRole("dialog", { name: /설정$/ })).toHaveCount(0);
    await expect(rightPanel(page)).toBeVisible();
    await expect(detailRegion(page, "이동평균 설정")).toBeVisible();
    await expect(row(page, "m20")).toHaveAttribute("data-indicator-editing", "true");

    const basePanel = await boxOf(rightPanel(page));
    const baseHead = await boxOf(rightPanel(page).locator(".crp-head"));

    for (const [id, title] of [
      ["macd", "MACD 12 26 9 설정"],
      ["rsi", "RSI 14 설정"],
    ] as const) {
      await row(page, id).locator("[data-indicator-edit]").click();
      await expect(page.getByRole("dialog", { name: /설정$/ })).toHaveCount(0);
      const detail = detailRegion(page, title);
      await expect(detail).toBeVisible();
      await expect(row(page, id)).toHaveAttribute("data-indicator-editing", "true");

      const nextPanel = await boxOf(rightPanel(page));
      const nextHead = await boxOf(rightPanel(page).locator(".crp-head"));
      const foot = await boxOf(detail.getByRole("button", { name: "처음 값으로", exact: true }));

      expect(Math.abs(nextPanel.x - basePanel.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(nextPanel.y - basePanel.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(nextHead.x - baseHead.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(nextHead.y - baseHead.y)).toBeLessThanOrEqual(1);
      expect(nextPanel.y).toBeGreaterThanOrEqual(0);
      expect(nextPanel.y + nextPanel.height).toBeLessThanOrEqual(viewport.height + 1);
      expect(foot.y + foot.height).toBeLessThanOrEqual(viewport.height + 1);

      await detail.getByRole("button", { name: /자세히/ }).click();
      const headAfterExpand = await boxOf(rightPanel(page).locator(".crp-head"));
      const footAfterExpand = await boxOf(detail.getByRole("button", { name: "처음 값으로", exact: true }));
      expect(Math.abs(headAfterExpand.x - baseHead.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(headAfterExpand.y - baseHead.y)).toBeLessThanOrEqual(1);
      expect(footAfterExpand.y + footAfterExpand.height).toBeLessThanOrEqual(viewport.height + 1);
    }

    await page.keyboard.press("Escape");
    await expect(rightPanel(page)).toBeHidden();
    await expect(row(page, "rsi").locator("[data-indicator-edit]")).toBeFocused();

    await row(page, "macd").locator("[data-indicator-edit]").click();
    await expect(detailRegion(page, "MACD 12 26 9 설정")).toBeVisible();
    await rightPanel(page).getByRole("button", { name: "패널 닫기", exact: true }).click();
    await expect(rightPanel(page)).toBeHidden();
    await expect(row(page, "macd").locator("[data-indicator-edit]")).toBeFocused();
  });
}

test.describe("모바일 390×844 바닥 시트", () => {
  test.use(PHONE);

  test("어느 패인 범례를 눌러도 바닥 시트로 열리고 차트 상단이 보이며 키보드 위로 유지되고 지표 전환·끌어 닫기가 동작한다", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "vally.phone.state",
        JSON.stringify({
          symbol: "005930",
          period: "D",
          lastMinute: "5m",
          priceAlerts: [],
          chartSettings: {
            v: 2,
            style: "candle",
            scale: "normal",
            compare: [],
            indicators: [
              { id: "ma", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
              { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } },
              { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style: { colors: ["ind-3", "ind-4", "ind-5"], width: 1 } },
            ],
            panels: [{ id: "p-rsi", stretch: 0.25 }, { id: "p-macd", stretch: 0.25 }],
          },
        }),
      );
    });
    await page.goto("/?screen=stock&code=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    await row(page, "rsi").locator("[data-indicator-edit]").click();
    await expect(rightPanel(page)).toHaveCount(0);
    const sheet = page.getByRole("dialog", { name: "지표 더하기", exact: true });
    await expect(sheet).toBeVisible();

    const initialBox = await boxOf(sheet);
    expect(initialBox.x).toBeLessThanOrEqual(1);
    expect(Math.round(initialBox.width)).toBe(390);
    expect(initialBox.y).toBeGreaterThan(80);
    expect(initialBox.y + initialBox.height).toBeLessThanOrEqual(844 + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    const macdToggle = sheet.getByRole("button", { name: /^MACD/ });
    await expect(macdToggle).toHaveAttribute("aria-pressed", "true");
    await macdToggle.click();
    await expect(macdToggle).toHaveAttribute("aria-pressed", "false");
    await expect(row(page, "macd")).toHaveCount(0);
    await macdToggle.click();
    await expect(macdToggle).toHaveAttribute("aria-pressed", "true");

    await page.evaluate(() => {
      document.documentElement.style.setProperty("--kb-inset", "260px");
      document.documentElement.dataset.kbOpen = "";
    });
    const visibleLimit = 844 - 260;
    const kbBox = await boxOf(sheet);
    const bodyBox = await boxOf(sheet.locator(".phone-stock-sheet-body"));
    expect(kbBox.y + kbBox.height).toBeLessThanOrEqual(844 + 1);
    expect(bodyBox.y + bodyBox.height).toBeLessThanOrEqual(visibleLimit + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.evaluate(() => {
      document.documentElement.style.setProperty("--kb-inset", "0px");
      delete document.documentElement.dataset.kbOpen;
    });

    const handle = sheet.locator("[data-sheet-handle]");
    const handleBox = await boxOf(handle);
    const startX = Math.round(handleBox.x + handleBox.width / 2);
    const startY = Math.round(handleBox.y + handleBox.height / 2);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(startX, startY + (120 * step) / 8);
    }
    await page.mouse.up();
    await expect(sheet).toBeHidden();
  });
});
