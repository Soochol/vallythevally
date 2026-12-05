import type { Locator, Page } from "@playwright/test";
import { THEME_KEYS } from "../src/persist/theme";
import { contrastRatio, resolveColors } from "./contrast";
import { serveMarketRankings } from "./fixtures/market-data";
import { cell, expect, test } from "./harness";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const MIN_EDGE_CONTRAST = 3;
const MIN_EDGE_PX = 2;

const DESIGN_THEMES = THEME_KEYS.filter((key) => key.startsWith("editorial-"));

interface Edge { color: string; width: number }

async function selectedEdge(target: Locator): Promise<Edge> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    const opaque = (color: string): boolean => color !== "rgba(0, 0, 0, 0)" && color !== "transparent";
    const sides = [
      { width: style.borderBottomWidth, kind: style.borderBottomStyle, color: style.borderBottomColor },
      { width: style.borderLeftWidth, kind: style.borderLeftStyle, color: style.borderLeftColor },
    ];
    for (const side of sides) {
      if (parseFloat(side.width) >= 2 && side.kind === "solid" && opaque(side.color)) return { color: side.color, width: parseFloat(side.width) };
    }
    const shadows = style.boxShadow.matchAll(/(rgba?\([^)]+\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+0px\s+0px\s+inset/g);
    let best: Edge | null = null;
    for (const [, color, x, y] of shadows) {
      const width = Math.max(Math.abs(Number(x)), Math.abs(Number(y)));
      if (best === null || width > best.width) best = { color: color!, width };
    }
    return best ?? { color: "transparent", width: 0 };
  });
}

async function surfaceColor(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--surface").trim());
}

async function expectEdgeReadable(page: Page, target: Locator, label: string): Promise<void> {
  await expect(target, label).toBeVisible();
  const edge = await selectedEdge(target);
  expect(edge.width, `${label} 가장자리 두께`).toBeGreaterThanOrEqual(MIN_EDGE_PX);
  const [edgeColor, surface] = await resolveColors(page, [edge.color, await surfaceColor(page)]);
  expect(contrastRatio(edgeColor!, surface!), `${label} 가장자리 대비`).toBeGreaterThanOrEqual(MIN_EDGE_CONTRAST);
}

const useTheme = (page: Page, themeKey: string) => page.addInitScript((key) => localStorage.setItem("vally.theme", key), themeKey);

for (const themeKey of DESIGN_THEMES) {
  test(`${themeKey}: 위 막대 봉 주기 조각의 고른 상태가 2px 가장자리와 3:1 이상 대비다`, async ({ page }) => {
    await useTheme(page, themeKey);
    await page.goto("/?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expectEdgeReadable(page, page.getByRole("group", { name: "봉 주기" }).locator("[aria-pressed='true']").first(), `${themeKey} 봉 주기`);
  });

  test(`${themeKey}: 시스템 설정 고른 메뉴가 2px 가장자리와 3:1 이상 대비다`, async ({ page }) => {
    await useTheme(page, themeKey);
    await page.goto("/?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
    await expectEdgeReadable(page, dialog.getByRole("tab", { selected: true }), `${themeKey} 시스템 설정 메뉴`);
  });

  test(`${themeKey}: 페이지 레일의 지금 페이지가 2px 가장자리와 3:1 이상 대비이고 가로 넘침이 없다`, async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await useTheme(page, themeKey);
    await page.goto("/market");
    const main = page.getByRole("main", { name: "시장 종합", exact: true });
    await expect(main).toBeVisible();
    await expectEdgeReadable(page, page.locator(".page-rail-item[aria-current='page']"), `${themeKey} 페이지 레일`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${themeKey} 가로 넘침`).toBeLessThanOrEqual(0);
  });
}
