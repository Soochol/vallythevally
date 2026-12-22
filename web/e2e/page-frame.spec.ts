import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { serveBacktest } from "./fixtures/backtest-data";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { serveMarketRankings } from "./fixtures/market-data";
import { openPhoneMoreItem } from "./phone";
import { cell, expect, test, withFirstChart } from "./harness";
import { clickWindowAction } from "./window-grab";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;
const PAGES = [["시장 종합", "/market"], ["히트맵", "/heatmap"], ["ETF", "/etf"]] as const;
const ALL_CONTENT_PAGES = [
  ["시장 종합", "/market"],
  ["히트맵", "/heatmap"],
  ["ETF", "/etf"],
  ["매매 복기", "/journal"],
  ["백테스트", "/backtest"],
] as const;
const CONTENT_SLICES = [
  { name: "시세 페이지", pages: ALL_CONTENT_PAGES.slice(0, 3) },
  { name: "도구 페이지", pages: ALL_CONTENT_PAGES.slice(3) },
] as const;
const CHROME_VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 832, height: 900 },
  { width: 768, height: 900 },
] as const;
const bar = (page: Page) => page.getByRole("toolbar", { name: "사이트 메뉴" });
const siteNav = (page: Page) => page.getByRole("navigation", { name: "사이트 메뉴" });
const rail = (page: Page) => page.getByRole("navigation", { name: "옆 막대" });

async function expectChromeAligned(page: Page): Promise<void> {
  const toolbar = bar(page);
  await expect(toolbar).toBeVisible();
  await expect(siteNav(page)).toHaveCount(0);
  await expect(page.locator(".site-nav")).toHaveCount(0);
  const overflow = await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const title = toolbar.locator(".page-topbar-title");
  const avatar = toolbar.getByTestId("account-menu-button");
  const search = toolbar.getByRole("button", { name: "종목 찾기" });
  const clock = toolbar.getByTestId("topbar-clock");
  await expect(title).toBeVisible();
  await expect(avatar).toBeVisible();
  await expect(search).toBeVisible();
  await expect(clock).toBeVisible();
  const barBox = (await toolbar.boundingBox())!;
  const titleBox = (await title.boundingBox())!;
  const avatarBox = (await avatar.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  const clockBox = (await clock.boundingBox())!;
  expect(barBox.x + barBox.width - (avatarBox.x + avatarBox.width)).toBeLessThanOrEqual(24);
  expect(avatarBox.x).toBeGreaterThanOrEqual(barBox.x);
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(searchBox.x + 2);
  expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(clockBox.x);
  expect(clockBox.x + clockBox.width).toBeLessThanOrEqual(avatarBox.x);
}

for (const [label, path] of PAGES) {
  test(`${label}: 본문 머리가 위 막대 바로 아래에 있고 위 막대에 주소 조각이 없다`, async ({ page }) => {
    await page.goto(path);
    const main = page.getByRole("main", { name: label, exact: true });
    await expect(main).toBeVisible();
    await expect(main.getByRole("heading", { name: label, level: 1 })).toBeVisible();
    await expect(bar(page).getByLabel("현재 주소")).toHaveCount(0);
    await expect(page.locator(".page-topbar-path")).toHaveCount(0);
    await expect(page.locator(".page-frame-bar")).toBeVisible();
    const headerBar = await page.locator(".page-frame-bar").boundingBox();
    expect(headerBar!.y).toBeLessThanOrEqual(80);
    await expect(page.getByRole("link", { name: "작업 영역으로" })).toBeHidden();
  });
}

test("상단 막대 정렬 묶음은 5개 콘텐츠 페이지를 빠짐없이 담는다", () => {
  expect(CONTENT_SLICES.every((slice) => slice.pages.length <= 4)).toBe(true);
  expect(CONTENT_SLICES.flatMap((slice) => slice.pages)).toEqual(ALL_CONTENT_PAGES);
});

async function expectFreshnessNotClipped(page: Page, width: number): Promise<void> {
  const freshness = page.getByRole("status", { name: "자료 신선도" });
  if ((await freshness.count()) === 0) return;
  await expect(freshness).toBeVisible();
  const text = freshness.locator(".freshness-text");
  const metrics = await text.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      right: rect.right,
      innerWidth: window.innerWidth,
      textOverflow: style.textOverflow,
      overflowX: style.overflowX,
      inStrip: el.closest(".page-frame-status-strip") !== null,
    };
  });
  expect(metrics.right).toBeLessThanOrEqual(metrics.innerWidth + 1);
  if (width < 1280) {
    expect(metrics.inStrip).toBe(true);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  } else if (metrics.scrollWidth > metrics.clientWidth + 1) {
    expect(metrics.textOverflow).toBe("ellipsis");
    expect(metrics.overflowX).toBe("hidden");
  }
}

for (const viewport of CHROME_VIEWPORTS) {
  for (const slice of CONTENT_SLICES) {
    test(`${viewport.width}×${viewport.height} ${slice.name}: 시계·종목 찾기는 가운데, 계정 메뉴는 오른쪽 끝, 가로 넘침 0`, async ({ page, scenario }) => {
      serveMarketRankings(scenario);
      seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
      serveBacktest(scenario);
      await page.setViewportSize(viewport);
      for (const [index, [label, path]] of slice.pages.entries()) {
        if (index === 0) await page.goto(path);
        else await rail(page).getByRole("link", { name: label, exact: true }).click();
        await expect(page.getByRole("main", { name: label, exact: true })).toBeVisible();
        await expectChromeAligned(page);
        await expectFreshnessNotClipped(page, viewport.width);
      }
    });
  }
}

test("F6: 모의 배지와 받지 못함 지연 경고가 뜬 상태에서도 1440/1024/832/768px에서 잘리지 않는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...scenario.live.kiwoomLink, environment: "mock" };
  scenario.hold((url) => url.pathname === "/api/market-overview/index");
  await page.clock.install({ time: scenario.now });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  const freshness = page.getByRole("status", { name: "자료 신선도" });
  await expect(freshness).toContainText("자료를 기다립니다");
  await page.clock.runFor(61_000);
  await expect(freshness).toContainText("받지 못함");
  await expect(bar(page).getByText("모의투자", { exact: true })).toBeVisible();

  for (const width of [1440, 1024, 832, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expectChromeAligned(page);
    await expectFreshnessNotClipped(page, width);
  }
});

test("시장 종합 미연결·히트맵 빈 화면에서도 시계·종목 찾기가 가운데이고 계정 메뉴가 오른쪽 끝이다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...scenario.live.kiwoomLink, state: "disconnected", message: "시세 연결 전입니다" };
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장 종합", exact: true }).getByText("시세 연결 전입니다")).toBeVisible();
  await expectChromeAligned(page);

  await rail(page).getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).getByText("테마가 없습니다")).toBeVisible();
  await expectChromeAligned(page);
});

async function expectTopbarButtons(toolbar: ReturnType<typeof bar>, withAlert: boolean): Promise<void> {
  const buttons = await toolbar.locator("button").evaluateAll((elements) =>
    elements.map((button) => ({
      testId: button.getAttribute("data-testid"),
      ariaLabel: button.getAttribute("aria-label"),
    })),
  );
  expect(buttons).toHaveLength(withAlert ? 3 : 2);
  expect(buttons[0]).toEqual({ testId: null, ariaLabel: "종목 찾기" });
  if (withAlert) {
    expect(buttons[1]?.testId).toBe("shell-alert");
    expect(buttons[2]?.testId).toBe("account-menu-button");
  } else {
    expect(buttons[1]?.testId).toBe("account-menu-button");
  }
  expect(buttons.some((b) => (b.ariaLabel ?? "").includes("채팅") || (b.ariaLabel ?? "").includes("소식"))).toBe(false);
}

test("홈을 포함한 모든 페이지 위 막대는 site-nav 없이 로고·이름·검색·시계·경고·설정만 두고 홈 본문은 시각 제목을 숨긴다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/home");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expectChromeAligned(page);
  const homeBar = bar(page);
  await expect(homeBar.getByRole("button", { name: /^커뮤니티/ })).toHaveCount(0);
  const homeLogo = homeBar.getByRole("link", { name: "tikk", exact: true });
  await expect(homeLogo).toHaveAttribute("href", "/home");
  await expect(homeLogo).toHaveAttribute("title", "홈으로 이동");
  await expect(homeBar.getByRole("link")).toHaveCount(1);
  await expect(homeBar.locator(".page-topbar-title")).toHaveText("홈");
  await expect(homeBar.getByRole("button", { name: "종목 찾기" })).toBeVisible();
  await expect(homeBar.getByTestId("topbar-clock")).toBeVisible();
  await expect(homeBar.locator('[role="status"].shell-alert-slot')).toHaveCount(1);
  await expect(homeBar.getByTestId("shell-alert")).toHaveCount(0);
  await expect(homeBar.getByTestId("account-menu-button")).toBeVisible();
  await expect(homeBar.getByRole("button", { name: /^채팅/ })).toHaveCount(0);
  await expect(homeBar.getByRole("button", { name: /^소식/ })).toHaveCount(0);

  await expectTopbarButtons(homeBar, false);

  const homeMain = page.getByRole("main", { name: "홈", exact: true });
  await expect(homeMain.locator(".page-frame-bar")).toHaveCount(0);
  const homeHeadings = homeMain.locator("h1");
  await expect(homeHeadings).toHaveCount(1);
  await expect(homeHeadings).toHaveText("홈");
  await expect(homeHeadings).toHaveClass(/(^|\s)sr-only(\s|$)/);
  const h1Box = (await homeHeadings.boundingBox())!;
  expect(h1Box.width).toBeLessThanOrEqual(2);
  expect(h1Box.height).toBeLessThanOrEqual(2);

  const briefBar = homeMain.locator("[data-home-section='hero']");
  await expect(briefBar).toBeVisible();
  const stageBox = (await homeMain.boundingBox())!;
  const briefBox = (await briefBar.boundingBox())!;
  expect(briefBox.y - stageBox.y).toBeLessThanOrEqual(16);

  const nonHomeRoutes = [
    ["차트", "/", "작업 영역"],
    ["시장 종합", "/market", "시장 종합"],
    ["히트맵", "/heatmap", "히트맵"],
    ["ETF", "/etf", "ETF"],
    ["매매 복기", "/journal", "매매 복기"],
    ["백테스트", "/backtest", "백테스트"],
  ] as const;

  for (const [railLabel, routePath, mainName] of nonHomeRoutes) {
    await rail(page).getByRole("link", { name: railLabel, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${routePath === "/" ? "\\/" : routePath}$`));
    await expect(page.getByRole("main", { name: mainName, exact: true })).toBeVisible();
    await expect(siteNav(page)).toHaveCount(0);
    await expect(page.locator(".site-nav")).toHaveCount(0);
  }

  await rail(page).getByRole("button", { name: /^게시판/ }).click();
  await page.getByTestId("comm-panel").getByRole("button", { name: "게시판 페이지로", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
  await expect(siteNav(page)).toHaveCount(0);
  await expect(page.locator(".site-nav")).toHaveCount(0);

  await rail(page).getByRole("link", { name: "시장 종합", exact: true }).click();
  const marketMain = page.getByRole("main", { name: "시장 종합", exact: true });
  await expect(marketMain.getByRole("heading", { name: "시장 종합", level: 1 })).toBeVisible();
  const marketBar = bar(page);
  const logoLink = marketBar.getByRole("link", { name: "tikk", exact: true });
  await expect(logoLink).toHaveAttribute("href", "/home");
  await expect(logoLink).toHaveAttribute("title", "홈으로 이동");
  await expect(marketBar.getByRole("link")).toHaveCount(1);
  await expect(marketBar.locator(".page-topbar-title")).toHaveText("시장 종합");
  await expect(marketBar.getByRole("button", { name: "종목 찾기" })).toBeVisible();
  await expect(marketBar.getByTestId("topbar-clock")).toBeVisible();
  await expect(marketBar.locator('[role="status"].shell-alert-slot')).toHaveCount(1);
  await expect(marketBar.getByTestId("shell-alert")).toHaveCount(0);
  await expect(marketBar.getByTestId("account-menu-button")).toBeVisible();
  await expect(marketBar.getByRole("button", { name: /^채팅/ })).toHaveCount(0);
  await expect(marketBar.getByRole("button", { name: /^소식/ })).toHaveCount(0);

  await expectTopbarButtons(marketBar, false);

  const evidenceDir = path.resolve("../target/e2e-evidence");
  await mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: path.join(evidenceDir, "desktop-market-topbar.png") });

  scenario.live.link({
    ...scenario.live.kiwoomLink,
    state: "failed",
    problem: "pathStopped",
    message: "실시간 멈춤",
  });
  await expect(marketBar.getByTestId("shell-alert")).toBeVisible();
  await expect(marketBar.getByTestId("shell-alert")).toHaveAttribute("data-alert", "connection");

  await expectTopbarButtons(marketBar, true);

  await rail(page).getByRole("link", { name: "홈", exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(homeBar.getByTestId("shell-alert")).toBeVisible();
  await expectTopbarButtons(homeBar, true);
});

test("페이지에는 보낼 연동 색 단추가 없고 종목 찾기로 고르면 마지막 선택 연동 색 차트가 그 종목을 연다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  serveMarketRankings(scenario);
  await page.goto("/");
  await cell(page, 2).click();
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "시장 종합", exact: true }).click();
  await expect(page.getByRole("button", { name: /^보낼 연동 색/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: /^보낼 연동 색/ })).toHaveCount(0);
  await bar(page).getByRole("button", { name: "종목 찾기" }).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("삼성물산");
  await dialog.getByRole("option", { name: /삼성물산/ }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 삼성물산/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
});

test("F13: 차트를 닫고 연동 체결창만 남긴 뒤 /market에서 종목을 고르고 새로고침해 다시 골라도 남은 차트에 열린다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  const trades = { id: "trades", link: "b", kind: "trades" } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second, trades] });
  scenario.reply((url) => /^\/api\/symbols\/[^/]+\/trades$/.test(url.pathname), { body: { symbol: "000660", venue: "combined", trades: [], skippedRows: 0 } });
  serveMarketRankings(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await cell(page, 2).click();
  await clickWindowAction(page.getByRole("button", { name: "차트 2 닫기" }));
  await expect(page.getByRole("region", { name: "차트 2 창" })).toHaveCount(0);

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "시장 종합", exact: true }).click();
  await bar(page).getByRole("button", { name: "종목 찾기" }).click();
  const dialog1 = page.getByRole("dialog", { name: "종목 검색" });
  await dialog1.getByRole("combobox", { name: "종목 검색" }).fill("삼성물산");
  await dialog1.getByRole("option", { name: /삼성물산/ }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성물산/);

  await page.goto("/market");
  await page.evaluate(() => localStorage.setItem("vally.lastUsedLink", "b"));
  await page.reload();
  await bar(page).getByRole("button", { name: "종목 찾기" }).click();
  const dialog2 = page.getByRole("dialog", { name: "종목 검색" });
  await dialog2.getByRole("combobox", { name: "종목 검색" }).fill("SK하이닉스");
  await dialog2.getByRole("option", { name: /SK하이닉스/ }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("시세 응답을 붙잡아 60초를 넘기면 신선도가 받지 못함으로 바뀐다", async ({ page, scenario }) => {
  scenario.hold((url) => url.pathname === "/api/market-overview/index");
  await page.clock.install({ time: scenario.now });
  await page.goto("/market");
  const freshness = page.getByRole("status", { name: "자료 신선도" });
  await expect(freshness).toContainText("자료를 기다립니다");
  await expect(freshness).toHaveAttribute("data-tone", "ok");
  await expect(freshness).not.toContainText("받지 못함");
  await page.clock.runFor(61_000);
  await expect(freshness).toContainText("받지 못함 · 마지막 —");
  await expect(freshness).toHaveAttribute("data-tone", "stale");
});

test.describe("390×844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("하단 탐색 탭으로 시장 종합에서 히트맵으로 바로 간다", async ({ page }) => {
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await expect(page.getByTestId("phone-header-title")).toHaveText("시장 종합");
    await openPhoneMoreItem(page, "히트맵");
    await expect(page).toHaveURL(/\/heatmap$/);
    await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  });
});
