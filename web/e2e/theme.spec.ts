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
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-style", "editorial");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");

  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^일반/ }).click();
  await expect(dialog(page).getByRole("radiogroup", { name: "스타일", exact: true }).getByRole("radio")).toHaveText(["잉크 원장", "소프트 카드"]);

  await dialog(page).getByRole("radiogroup", { name: "스타일", exact: true }).getByRole("radio", { name: "소프트 카드", exact: true }).click();
  await dialog(page).getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "화이트", exact: true }).click();
  await dialog(page).getByRole("slider", { name: "목록 밀도", exact: true }).fill("4");

  await expect(root(page)).toHaveAttribute("data-style", "bento");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).toHaveAttribute("data-density", "normal");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("vally.theme"))).toBe("bento-light");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-style", "bento");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).toHaveAttribute("data-density", "normal");

  await page.goto("/market");
  await expect(root(page)).toHaveAttribute("data-style", "bento");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
});

test("소프트 카드에서 붙박이 열 머리와 가림 면 배경은 불투명(알파 1)이다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "book", link: null, kind: "book" },
    { id: "trades", link: null, kind: "trades" },
    { id: "scanner", link: null, kind: "scanner" },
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
  scenario.on("/api/rankings", () => ({
    status: 200,
    body: {
      source: "kiwoom",
      fetchedAt: 1_764_200_000,
      rows: Array.from({ length: 20 }, (_, i) => ({
        rank: i + 1,
        code: String(100_000 + i),
        name: `종목${i + 1}`,
        listed: true,
        price: 50_000 + i * 100,
        changeRate: 3.2,
        figures: { kind: "volumeSurge", surgeRate: 240, surgeVolume: 500_000, volume: 1_200_000 },
      })),
      hidden: 0,
      end: true,
      limited: false,
    },
  }));
  await page.addInitScript(() => localStorage.setItem("vally.theme", "bento-dark"));
  await page.goto("/?symbol=005930");
  await expect(root(page)).toHaveAttribute("data-style", "bento");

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
  expect(alphaOf(await trHead.evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(1);

  await activateWindowById(page, "scanner");
  const scnHead = page.getByTestId("scanner-window").locator(".scn-colhead");
  await expect(scnHead).toBeVisible();
  await page.getByTestId("scanner-window").locator(".scn-body").evaluate((el) => { el.scrollTop = 120; });
  expect(alphaOf(await scnHead.evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(1);
});

for (const retired of ["carbon", "glass", "forest"]) {
  for (const mode of ["dark", "light"]) {
    test(`옛 ${retired}-${mode} 저장값은 같은 모드의 잉크 원장으로 열리고 새 값으로 다시 저장된다`, async ({ page }) => {
      await page.addInitScript((value) => {
        if (sessionStorage.getItem("seeded") === null) {
          localStorage.setItem("vally.theme", value);
          sessionStorage.setItem("seeded", "1");
        }
      }, `${retired}-${mode}`);
      await page.goto("/?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await expect(root(page)).toHaveAttribute("data-style", "editorial");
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

test("소프트 카드에서는 고른 상태 표기가 모두 같은 테두리 고리이고 잉크 원장에서는 아래·왼쪽 선이다", async ({ page }) => {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-style", "editorial");
  const editorial = await selectedShadows(page);
  expect(editorial.every((shadow) => /inset/.test(shadow) && !/0px 0px 0px 2px/.test(shadow))).toBe(true);

  await page.evaluate(() => localStorage.setItem("vally.theme", "bento-dark"));
  await page.goto("/?symbol=005930");
  await expect(root(page)).toHaveAttribute("data-style", "bento");
  const bento = await selectedShadows(page);
  expect(bento).toHaveLength(SELECTED_PROBES.length);
  for (const shadow of bento) expect(shadow).toMatch(/0px 0px 0px 2px inset/);
});

const WINDOW_OUTLINE_SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

for (const theme of ["editorial-dark", "editorial-light", "bento-dark", "bento-light"] as const) {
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
    await page.goto("/");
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

for (const theme of ["bento-dark", "bento-light"] as const) {
  test.describe(theme, () => {
  test(`${theme}의 캔버스 창은 늘 1px --line 테두리이고 맨 앞 창은 --line-strong, 활성 칸인 차트 창도 같은 규칙이다`, async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const rects = { "cell-0": { x: 0.02, y: 0.04, w: 0.45, h: 0.6 }, watchlist: { x: 0.2, y: 0.15, w: 0.35, h: 0.6 }, screener: { x: 0.35, y: 0.25, w: 0.4, h: 0.6 } };
    scenario.documents.saveLayout({ ...layout, placement: { v: 1, dock: null, canvas: { rects, order: ["cell-0", "watchlist", "screener"] } }, revision: layout.revision + 1 });
    await page.addInitScript((value) => localStorage.setItem("vally.theme", value), theme);
    await page.goto("/?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const token = (name: string) => page.evaluate((variable) => {
      const probe = document.body.appendChild(document.createElement("div"));
      probe.style.borderTop = `1px solid var(${variable})`;
      const color = getComputedStyle(probe).borderTopColor;
      probe.remove();
      return color;
    }, name);
    const frame = (id: string) => page.locator(`[data-canvas-window="${id}"]`);
    await expect(frame("screener")).toHaveAttribute("data-front", "");
    await expect(frame("watchlist")).toHaveCSS("border-top-width", "1px");
    await expect(frame("watchlist")).toHaveCSS("border-top-color", await token("--line"));
    await expect(frame("screener")).toHaveCSS("border-top-color", await token("--line-strong"));
    await expect(frame("cell-0")).toHaveAttribute("data-active-cell", "");
    await expect(frame("cell-0")).toHaveCSS("border-top-color", await token("--line"));
    const floatBorder = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("section"));
      probe.className = "window-frame";
      probe.dataset.dockFloat = "probe";
      const color = getComputedStyle(probe).borderTopColor;
      probe.remove();
      return color;
    });
    expect(floatBorder, "도킹 떠 있는 창은 캔버스 외곽선 밖").toBe("rgba(0, 0, 0, 0)");
    await activateWindowById(page, "cell-0");
    await expect(frame("cell-0")).toHaveCSS("border-top-color", await token("--line-strong"));
  });
  });
}

