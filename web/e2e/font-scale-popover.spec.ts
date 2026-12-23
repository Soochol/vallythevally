import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { AXIS_LOCKED } from "../src/features/indicator-dialog/compareForm";
import { DENSITY_SCALE, DENSITY_STORAGE_KEY, type Density } from "../src/persist/density";
import { installChartProbe } from "./chart-probe";
import { highResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { activateWindow, DEFAULT_LAYOUT_ID, expect } from "./harness";
import { BASE, CODE, orderConnected, ordersOn, pinQuote, seedDirectRig, SETTINGS, test, tradingApi } from "./order-window";
import { accountMenuButton } from "./system-menu";
import { chartReady, seedWatchlist, serveMarketData, useLook } from "./ui-audit-data";
import { serveIndexBars, serveTapeBooks, TAPE_CODES } from "./window-style-data";

test.use({ viewport: { width: 1440, height: 900 } });

const TAPE_WINDOW: LayoutWindow = {
  id: "tape_matrix",
  link: null,
  kind: "tape_matrix",
  grid: { cols: 2, rows: 2, cells: [...TAPE_CODES.slice(0, 3).map((symbol) => ({ symbol })), null] },
};

async function resolveExpectedStyles(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.position = "fixed";
    probe.style.visibility = "hidden";
    probe.style.borderTop = "1px solid var(--line-strong)";
    probe.style.boxShadow = "var(--shadow)";
    probe.style.backgroundColor = "color-mix(in srgb, var(--bg) 32%, transparent)";
    document.body.append(probe);
    const s = getComputedStyle(probe);
    const lineStrong = s.borderTopColor;
    const shadow = s.boxShadow;
    const backdropBg = s.backgroundColor;
    probe.style.boxShadow = "var(--shadow-s)";
    const shadowS = getComputedStyle(probe).boxShadow;
    probe.remove();
    return { lineStrong, shadow, shadowS, backdropBg };
  });
}

async function assertSettingsPopover(page: Page, openButton: Locator, popover: Locator, expected: { lineStrong: string; shadow: string; backdropBg: string }) {
  await openButton.click();
  await expect(popover).toBeVisible();

  const measured = await popover.evaluate((el) => {
    const style = getComputedStyle(el);
    const backdrop = getComputedStyle(el, "::backdrop");
    return {
      borderTopWidth: style.borderTopWidth,
      borderTopColor: style.borderTopColor,
      boxShadow: style.boxShadow,
      backdropBg: backdrop.backgroundColor,
    };
  });

  expect(measured).toEqual({
    borderTopWidth: "1px",
    borderTopColor: expected.lineStrong,
    boxShadow: expected.shadow,
    backdropBg: expected.backdropBg,
  });

  await page.locator(".desktop-topbar").click({ position: { x: 24, y: 20 } });
  await expect(popover).toHaveCount(0);

  await openButton.click();
  await expect(popover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
}

test("1440×900 촘촘 작업 영역의 보이는 모든 DOM 글자가 12px 이상이고 차트 축 글자 크기가 12px이다", async ({ page, scenario }, testInfo) => {
  await useLook(page, "editorial-dark", "compact");
  await page.addInitScript(installChartProbe);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  pinQuote(scenario, CODE, BASE, 1_000);
  screenerScenario(scenario, { status: readyStatus(), result: highResult() });
  scenario.documents.saveScreens({
    revision: 1,
    screens: [{ id: "s1", name: "기본 식", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }],
  });

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "screener", link: "a", kind: "screener" },
    { id: "watchlist", link: "a", kind: "watchlist" },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.45,
          first: {
            kind: "split",
            dir: "col",
            ratio: 0.62,
            first: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
            second: { kind: "group", id: "g-scr", tabs: ["screener"], active: "screener" },
          },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.36,
            first: { kind: "group", id: "g-watch", tabs: ["watchlist"], active: "watchlist" },
            second: {
              kind: "split",
              dir: "row",
              ratio: 0.56,
              first: { kind: "group", id: "g-book", tabs: ["book"], active: "book" },
              second: { kind: "group", id: "g-trades", tabs: ["trades"], active: "trades" },
            },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });

  await page.goto("/?symbol=005930");
  await chartReady(page);
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").first()).toBeVisible();
  await expect(page.locator("aside[aria-label='스크리너'] tbody tr[data-code]").first()).toBeVisible();
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  await expect(page.getByTestId("trades-window")).toContainText("10:00:59");

  const audit = await page.evaluate(() => {
    const histogram: Record<string, number> = {};
    const smallSamples: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      if (text.length === 0) continue;
      const el = node.parentElement;
      if (!el) continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 && rect.height <= 1) continue;
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
      const px = Math.round(Number.parseFloat(style.fontSize));
      const key = `${px}px`;
      histogram[key] = (histogram[key] ?? 0) + text.length;
      if (px <= 11 && smallSamples.length < 15) {
        smallSamples.push(`${px}px ${el.tagName.toLowerCase()}.${el.className}: "${text.slice(0, 24)}"`);
      }
    }
    const sorted = Object.fromEntries(
      Object.entries(histogram).sort(([a], [b]) => Number.parseInt(a, 10) - Number.parseInt(b, 10)),
    );
    const under12Chars = Object.entries(histogram)
      .filter(([size]) => Number.parseInt(size, 10) <= 11)
      .reduce((sum, [, count]) => sum + count, 0);
    return { histogram: sorted, under12Chars, smallSamples };
  });

  await testInfo.attach("compact-font-histogram", {
    body: JSON.stringify(audit.histogram),
    contentType: "application/json",
  });
  expect(audit.smallSamples, JSON.stringify(audit.histogram)).toEqual([]);
  expect(audit.under12Chars, JSON.stringify(audit.histogram)).toBe(0);
  expect(await page.evaluate(() => window.chartProbe.chart.options().layout.fontSize)).toBe(12);
});

test("6단계 밀도에서 관심종목·체결·10호가의 주·보조 글자 크기가 densitySpec과 일치하고 행 높이에 잘리지 않는다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "compact");
  seedWatchlist(scenario);
  serveMarketData(scenario);
  pinQuote(scenario, CODE, BASE, 1_000);

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "watchlist", link: "a", kind: "watchlist" },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.35,
          first: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.34,
            first: { kind: "group", id: "g-watch", tabs: ["watchlist"], active: "watchlist" },
            second: {
              kind: "split",
              dir: "row",
              ratio: 0.56,
              first: { kind: "group", id: "g-book", tabs: ["book"], active: "book" },
              second: { kind: "group", id: "g-trades", tabs: ["trades"], active: "trades" },
            },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });

  await page.goto("/?symbol=005930");
  await chartReady(page);
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").first()).toBeVisible();
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  await expect(page.getByTestId("trades-window")).toContainText("10:00:59");

  for (const spec of DENSITY_SCALE) {
    await page.evaluate(([key, value]: readonly [string, Density]) => {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
    }, [DENSITY_STORAGE_KEY, spec.value] as const);
    await expect(page.locator("html")).toHaveAttribute("data-density", spec.value);
    await expect(page.locator(".bk")).toHaveAttribute("data-ladder-density", spec.value);

    const measured = await page.evaluate(() => {
      const read = (selector: string) => {
        const el = document.querySelector<HTMLElement>(selector);
        if (!el) throw new Error(`missing selector: ${selector}`);
        const rect = el.getBoundingClientRect();
        return {
          fontSize: parseFloat(getComputedStyle(el).fontSize),
          height: rect.height,
          overflowY: el.scrollHeight - Math.ceil(el.clientHeight),
        };
      };
      return {
        watchPrimary: read('aside[aria-label="관심종목"] li[data-code] b'),
        watchSub: read('aside[aria-label="관심종목"] li[data-code] .text-row-sub'),
        watchRow: read('aside[aria-label="관심종목"] li[data-code]'),
        tradesPrimary: read('[data-testid="trade-row"]'),
        tradesSub: read('.tr-window .ui-colhead'),
        bookPrimary: read('.bk .mw-lr'),
        bookSub: read('.bk .mw-px small'),
      };
    });

    expect(measured.watchPrimary.fontSize, `${spec.value} watch primary`).toBe(spec.rowFontPx);
    expect(measured.watchSub.fontSize, `${spec.value} watch sub`).toBe(spec.rowSubFontPx);
    expect(measured.tradesPrimary.fontSize, `${spec.value} trades primary`).toBe(spec.rowFontPx);
    expect(measured.tradesSub.fontSize, `${spec.value} trades sub`).toBe(spec.rowSubFontPx);
    expect(measured.bookPrimary.fontSize, `${spec.value} book primary`).toBe(spec.rowFontPx);
    expect(measured.bookSub.fontSize, `${spec.value} book sub`).toBe(spec.rowSubFontPx);

    expect(measured.watchRow.height, `${spec.value} watch row height`).toBeGreaterThanOrEqual(measured.watchPrimary.fontSize + measured.watchSub.fontSize);
    expect(measured.tradesPrimary.height, `${spec.value} trades row height`).toBeGreaterThanOrEqual(measured.tradesPrimary.fontSize);
    expect(measured.tradesPrimary.overflowY, `${spec.value} trades overflow`).toBeLessThanOrEqual(1);
    expect(measured.bookPrimary.height, `${spec.value} book row height`).toBeGreaterThanOrEqual(measured.bookPrimary.fontSize);
    expect(measured.bookPrimary.overflowY, `${spec.value} book overflow`).toBeLessThanOrEqual(1);
  }
});

test("창 설정 팝오버 5종은 --line-strong 테두리, --shadow, ::backdrop 32%를 갖고 바깥 클릭 한 번과 Escape로 닫힌다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "compact");
  ordersOn(scenario);
  tradingApi(scenario);
  await seedDirectRig(page, scenario);
  serveMarketData(scenario);
  serveTapeBooks(scenario);
  serveIndexBars(scenario);
  pinQuote(scenario, CODE, BASE, 1_000);

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: "a", kind: "order", venue: "krx" },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
    TAPE_WINDOW,
    { id: "index_intraday", link: "a", kind: "index_intraday" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/?symbol=005930");
  await chartReady(page);
  const expected = await resolveExpectedStyles(page);

  await activateWindow(page, "호가주문");
  await orderConnected(page);
  await assertSettingsPopover(page, page.getByTestId("order-settings-button"), page.getByTestId("order-settings"), expected);

  await activateWindow(page, "10호가");
  await expect(page.getByTestId("book-window")).toBeVisible();
  await assertSettingsPopover(page, page.getByTestId("book-settings-button"), page.getByTestId("book-settings"), expected);

  await activateWindow(page, "체결");
  await expect(page.getByTestId("trades-window")).toBeVisible();
  await assertSettingsPopover(page, page.getByTestId("trades-settings-button"), page.getByTestId("trades-settings"), expected);

  await activateWindow(page, "호가 미니 그리드");
  await expect(page.getByTestId("tape-matrix-window")).toBeVisible();
  await assertSettingsPopover(page, page.getByTestId("tape-settings-btn"), page.getByTestId("tape-settings-popover"), expected);

  await activateWindow(page, "지수 당일");
  await expect(page.locator("[data-index-intraday-window]")).toBeVisible();
  await assertSettingsPopover(page, page.getByTestId("index-intraday-settings-button"), page.getByRole("dialog", { name: "지수 당일 설정" }), expected);
});

test("메뉴 팝오버는 투명 ::backdrop과 --shadow-s를 유지한다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "compact");
  seedWatchlist(scenario);
  await page.goto("/?symbol=005930");
  await chartReady(page);
  const expected = await resolveExpectedStyles(page);

  await accountMenuButton(page).click();
  const acctMenu = page.getByRole("menu", { name: "계정 메뉴" });
  await expect(acctMenu).toBeVisible();
  const acctStyle = await acctMenu.evaluate((el) => ({
    backdropBg: getComputedStyle(el, "::backdrop").backgroundColor,
    boxShadow: getComputedStyle(el).boxShadow,
  }));
  expect(acctStyle).toEqual({
    backdropBg: "rgba(0, 0, 0, 0)",
    boxShadow: expected.shadowS,
  });
  await page.keyboard.press("Escape");
  await expect(acctMenu).toHaveCount(0);

  await page.getByRole("button", { name: "창 더하기", exact: true }).click();
  const addMenu = page.getByRole("menu").first();
  await expect(addMenu).toBeVisible();
  const addStyle = await addMenu.evaluate((el) => ({
    backdropBg: getComputedStyle(el, "::backdrop").backgroundColor,
    boxShadow: getComputedStyle(el).boxShadow,
  }));
  expect(addStyle).toEqual({
    backdropBg: "rgba(0, 0, 0, 0)",
    boxShadow: expected.shadowS,
  });
  await page.keyboard.press("Escape");
});

test("창·차트 설정에서 중복 문구와 행 title이 사라지고 조건부 안내는 조건이 맞을 때 보인다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "compact");
  await page.addInitScript(() => {
    const Original = window.AudioContext;
    if (!Original) return;
    Object.defineProperty(Original.prototype, "state", { get: () => "suspended", configurable: true });
    Original.prototype.resume = () => Promise.resolve();
  });
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [];
  await seedDirectRig(page, scenario);
  serveMarketData(scenario);
  serveIndexBars(scenario);
  pinQuote(scenario, CODE, BASE, 1_000);

  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({
    ...ui,
    tradeHighlight: { enabled: true, thresholdWon: 30_000_000, sound: true },
    revision: ui.revision + 1,
  });

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    {
      id: "cell-0",
      link: "a",
      kind: "chart",
      symbol: CODE,
      venue: "combined",
      period: "1m",
      chartSettings: { ...SETTINGS, compare: ["000660"] },
    },
    { id: "order", link: "a", kind: "order", venue: "krx" },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
    { id: "index_intraday", link: "a", kind: "index_intraday" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/?symbol=005930");
  await chartReady(page);

  await activateWindow(page, "호가주문");
  await orderConnected(page);
  await page.getByTestId("order-settings-button").click();
  const orderPop = page.getByTestId("order-settings");
  await expect(orderPop).toBeVisible();
  for (const removed of ["모든 호가주문창", "10호가창에도 적용", "매도·매수 10단씩 채웁니다", "보유 종목일 때 보입니다"]) {
    await expect(orderPop).not.toContainText(removed);
  }
  expect(await orderPop.locator(".pop-row[title]").count()).toBe(0);
  await expect(orderPop).toContainText("금액 프리셋 (만원)");
  await page.keyboard.press("Escape");

  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  const bookPop = page.getByTestId("book-settings");
  await expect(bookPop).toBeVisible();
  await expect(bookPop).not.toContainText("호가주문창에도 적용");
  await expect(bookPop).not.toContainText("매도·매수 10단씩 채웁니다");
  await page.keyboard.press("Escape");

  await activateWindow(page, "체결");
  await page.getByTestId("trades-settings-button").click();
  const tradesPop = page.getByTestId("trades-settings");
  await expect(tradesPop).toBeVisible();
  for (const removed of ["바꾸면 바로 적용", "모든 체결창", "10호가·호가주문·체결창", "미리보기:"]) {
    await expect(tradesPop).not.toContainText(removed);
  }
  await expect(tradesPop.getByTestId("hl-sound-blocked")).toHaveText("화면을 한 번 누르면 소리가 켜집니다");
  await page.keyboard.press("Escape");

  await activateWindow(page, "지수 당일");
  await page.getByTestId("index-intraday-settings-button").click();
  const idxPop = page.getByRole("dialog", { name: "지수 당일 설정" });
  await expect(idxPop).toBeVisible();
  await expect(idxPop).not.toContainText("바꾸면 바로 적용");
  await page.keyboard.press("Escape");

  await activateWindow(page, "차트");
  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await expect(panel).toBeVisible();
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(panel).toContainText("기준가: 전 거래일 KRX 정규장 종가(15:30)");

  await panel.getByRole("tab", { name: "축 · 눈금", exact: true }).click();
  await expect(panel).toContainText(AXIS_LOCKED);

  await panel.getByRole("tab", { name: "시간", exact: true }).click();
  await expect(panel).not.toContainText("자동: 분봉은 봉 간격 3px 이상, 왼쪽 끝은 장 시작에 맞춤");
});
