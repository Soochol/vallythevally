import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const root = (page: Page) => page.locator("html");

function alphaOf(color: string): number {
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(color.trim());
  if (rgba) return Number(rgba[1]);
  return /^rgb\(/.test(color.trim()) ? 1 : 0;
}

function paintedColorOf(el: Element): string {
  const style = getComputedStyle(el);
  if (style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.backgroundColor !== "transparent") return style.backgroundColor;
  const match = /rgba?\([^)]+\)/.exec(style.backgroundImage);
  return match ? match[0] : style.backgroundColor;
}

test("테마와 밀도를 바꾸면 즉시 적용되고 새로고침·다른 페이지 이동 뒤에도 유지된다", async ({ page }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");

  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  await expect(dialog(page).getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio")).toHaveText(["다크", "화이트"]);
  await expect(dialog(page).getByRole("radiogroup", { name: "스타일", exact: true })).toHaveCount(0);

  await dialog(page).getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "화이트", exact: true }).click();
  await dialog(page).getByRole("slider", { name: "목록 밀도", exact: true }).fill("5");

  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).toHaveAttribute("data-density", "normal");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("vally.theme"))).toBe("editorial-light");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).toHaveAttribute("data-density", "normal");

  await page.goto("/");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
});

test("호가 가림 면은 불투명(알파 1)이고 체결 열 머리는 스크롤되는 줄 위에 따로 놓인다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "book", link: null, kind: "book" },
    { id: "trades", link: null, kind: "trades" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", {
    body: { symbol: "005930", upperLimit: null, lowerLimit: null },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: {
      symbol: "005930",
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + i * 100, quantity: 1_000 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - i * 100, quantity: 1_000 })),
      totalAskQuantity: 10_000,
      totalBidQuantity: 10_000,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: { symbol: "005930", venue: "combined", trades: [{ time: "10:00:01", price: 70_000, quantity: 10, exchange: "krx" }], skippedRows: 0 },
  });
  await page.goto("/chart?symbol=005930");

  await activateWindowById(page, "book");
  await page.locator('[data-canvas-window="book"]').evaluate((el) => { el.style.width = "380px"; });
  const mwBox = page.getByTestId("book-window").locator(".mw-box");
  const mwQty = page.getByTestId("book-window").locator(".mw-trade-qty").first();
  await expect(mwBox).toBeVisible();
  await expect(mwQty).toBeVisible();
  expect(alphaOf(await mwBox.evaluate(paintedColorOf))).toBe(1);
  expect(alphaOf(await mwQty.evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(1);

  await activateWindowById(page, "trades");
  const trHead = page.getByTestId("trades-window").locator(".tr-head");
  await expect(trHead).toBeVisible();
  const headBox = (await trHead.boundingBox())!;
  const tapeBox = (await page.getByTestId("trade-tape").boundingBox())!;
  expect(headBox.y + headBox.height).toBeLessThanOrEqual(tapeBox.y + 0.5);
});

for (const retired of ["carbon", "glass", "forest", "bento"]) {
  for (const mode of ["dark", "light"]) {
    test(`옛 ${retired}-${mode} 저장값은 같은 모드로 열리고 새 값으로 다시 저장된다`, async ({ page }) => {
      await page.addInitScript((value) => {
        if (sessionStorage.getItem("seeded") === null) {
          localStorage.setItem("vally.theme", value);
          sessionStorage.setItem("seeded", "1");
        }
      }, `${retired}-${mode}`);
      await page.goto("/chart?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await expect(root(page)).toHaveAttribute("data-theme", mode);
      await expect.poll(() => page.evaluate(() => localStorage.getItem("vally.theme"))).toBe(`editorial-${mode}`);
    });
  }
}

const SELECTED_PROBES = [
  '<button class="icon-btn" aria-pressed="true"></button>',
  '<button class="window-action" aria-pressed="true"></button>',
  '<button class="replay-btn" aria-pressed="true"></button>',
  '<button class="dock-chart-settings" aria-pressed="true"></button>',
  '<div class="replay-seg-soft"><button aria-pressed="true"></button></div>',
  '<div class="minute-menu"><button aria-checked="true"></button></div>',
] as const;

async function selectedShadows(page: Page): Promise<string[]> {
  return page.evaluate((probes) => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadows = probes.map((markup) => {
      host.innerHTML = markup;
      const target = host.querySelector("button")!;
      return getComputedStyle(target).boxShadow;
    });
    host.remove();
    return shadows;
  }, SELECTED_PROBES);
}

test("고른 상태 표기는 면만 쓰고 안쪽 선을 두르지 않는다", async ({ page }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const shadows = await selectedShadows(page);
  expect(shadows).toHaveLength(SELECTED_PROBES.length);
  expect(shadows.every((shadow) => !/inset/.test(shadow))).toBe(true);
});

const WINDOW_OUTLINE_SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

for (const theme of ["editorial-dark", "editorial-light"] as const) {
  test(`${theme}에서 차트 창의 포커스 외곽선은 체결창과 같다`, async ({ page, scenario }) => {
    scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: WINDOW_OUTLINE_SETTINGS },
      { id: "trades", link: null, kind: "trades", symbol: "005930" },
    ];
    const rects = { "cell-0": { x: 0.02, y: 0.04, w: 0.5, h: 0.8 }, trades: { x: 0.6, y: 0.04, w: 0.35, h: 0.8 } };
    scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order: ["trades", "cell-0"] } }, revision: layout.revision + 1 });
    await page.addInitScript((value) => localStorage.setItem("vally.theme", value), theme);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const frame = (id: string) => page.locator(`[data-canvas-window="${id}"]`);
    const outline = (id: string) => frame(id).evaluate((el) => {
      for (const animation of el.getAnimations()) animation.finish();
      const style = getComputedStyle(el);
      return [style.borderTopWidth, style.borderTopStyle, style.borderTopColor, style.boxShadow, style.outlineStyle].join(" / ");
    });

    await activateWindowById(page, "cell-0");
    await expect(frame("cell-0")).toHaveAttribute("data-active-cell", "");
    const chartFocused = await outline("cell-0");
    const tradesIdle = await outline("trades");

    await activateWindowById(page, "trades");
    await expect(frame("cell-0")).toHaveAttribute("data-active-cell", "");
    expect(await outline("trades")).toBe(chartFocused);
    expect(await outline("cell-0")).toBe(tradesIdle);
  });
}
