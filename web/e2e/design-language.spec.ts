import type { Locator, Page } from "@playwright/test";
import { THEME_KEYS } from "../src/persist/theme";
import { contrastOf, inkAndFill } from "./contrast";
import { serveMarketRankings } from "./fixtures/market-data";
import { cell, chartPeriods, expect, test } from "./harness";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const MIN_TEXT_CONTRAST = 4.5;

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
    const shadows = style.boxShadow.matchAll(/(rgba?\([^)]+\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+0px\s+(-?[\d.]+)px\s+inset/g);
    let best: Edge | null = null;
    for (const [, color, x, y, spread] of shadows) {
      const width = Math.max(Math.abs(Number(x)), Math.abs(Number(y)), Number(spread));
      if (best === null || width > best.width) best = { color: color!, width };
    }
    return best ?? { color: "transparent", width: 0 };
  });
}

async function surfaceColor(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--surface").trim());
}

async function expectFaceSelected(page: Page, selected: Locator, other: Locator, label: string, { face = true, bold = true, plate }: { readonly face?: boolean; readonly bold?: boolean; readonly plate?: Locator } = {}): Promise<void> {
  await expect(selected, label).toBeVisible();
  const edge = await selectedEdge(selected);
  expect(edge.width, `${label} 가장자리 두께`).toBe(0);
  if (bold) await expect(selected, `${label} 굵기`).toHaveCSS("font-weight", "600");
  const [chosen] = await inkAndFill(selected);
  const [slid] = plate ? await inkAndFill(plate) : [chosen];
  const on = { ...chosen!, fill: slid!.fill };
  const [off] = await inkAndFill(other);
  if (face) expect(on.fill, `${label} 고른 면`).not.toBe(off!.fill);
  else expect(on.fill, `${label} 고른 면`).toBe(off!.fill);
  expect(on.ink, `${label} 고른 글자색`).not.toBe(off!.ink);
  const [ratio] = await contrastOf(page, [on], await surfaceColor(page));
  expect(ratio, `${label} 글자 대비`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
}

const useTheme = (page: Page, themeKey: string) => page.addInitScript((key) => localStorage.setItem("vally.theme", key), themeKey);

for (const themeKey of THEME_KEYS) {
  test(`${themeKey}: 차트 창 머리 봉 주기의 고른 조각은 고리와 면 없이 글자색·굵기로 가리고 글자 대비가 4.5:1 이상이다`, async ({ page }) => {
    await useTheme(page, themeKey);
    await page.goto("/chart?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const periods = chartPeriods(page);
    await expectFaceSelected(page, periods.locator("[aria-pressed='true']").first(), periods.locator("[aria-pressed='false']").first(), `${themeKey} 봉 주기`, { face: false });
  });

  test(`${themeKey}: 시스템 설정 고른 메뉴는 가장자리 없이 면·글자색·굵기로 가리고 글자 대비가 4.5:1 이상이다`, async ({ page }) => {
    await useTheme(page, themeKey);
    await page.goto("/chart?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
    await expectFaceSelected(page, dialog.getByRole("tab", { selected: true }), dialog.getByRole("tab", { selected: false }).first(), `${themeKey} 시스템 설정 메뉴`, { plate: dialog.getByRole("tablist").locator(".sys-nav-plate") });
  });

  test(`${themeKey}: 옆 막대의 지금 페이지는 가장자리 없이 면과 아이콘 색으로 가리고 칸과 화면을 넘치지 않는다`, async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await useTheme(page, themeKey);
    await page.goto("/heatmap");
    const main = page.getByRole("main", { name: "히트맵", exact: true });
    await expect(main).toBeVisible();
    const rail = page.getByRole("navigation", { name: "옆 막대" });
    const current = rail.locator(".page-rail-item[aria-current='page']");
    await expectFaceSelected(page, current, rail.locator(".page-rail-item:not([aria-current])").first(), `${themeKey} 옆 막대`, { bold: false, plate: rail.locator(".page-rail-plate") });
    const [resting] = await inkAndFill(current);
    await current.hover();
    await current.evaluate((item) => Promise.all(item.getAnimations().map((animation) => animation.finished)));
    expect((await inkAndFill(current))[0], `${themeKey} 고른 항목 hover`).toEqual(resting);
    const spill = await current.evaluate((item) => item.scrollWidth - item.clientWidth);
    expect(spill, `${themeKey} 고른 칸 넘침`).toBeLessThanOrEqual(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${themeKey} 가로 넘침`).toBeLessThanOrEqual(0);
  });
}
