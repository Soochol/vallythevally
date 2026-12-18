import type { Locator, Page } from "@playwright/test";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { THEME_KEYS } from "../src/persist/theme";
import { serveBacktest } from "./fixtures/backtest-data";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { maintenanceReply } from "./fixtures/kiwoom-outage";
import { serveMarketRankings } from "./fixtures/market-data";
import { serveRankings } from "./fixtures/ranking-data";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { activateWindowById, canvasWindow, cell, chartPeriods, desktopVenueCombo, expect, test, windowHeaderById, type Scenario } from "./harness";
import { openOrder, openOrderWindow, ordersOn, test as directTest, tradingApi, win } from "./order-window";
import { PHONE } from "./phone";
import { accountMenuButton, openSystemSettings } from "./system-menu";
import { CLOCK, addWindows, chartReady, marketWindows, openTradingWorkspace, seedWatchlist, serveMarketData, serveWindowData, useLook } from "./ui-audit-data";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled", caret: "hide" });
const shotOf = (target: Locator, name: string): Promise<Buffer> => target.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled", caret: "hide" });
const addWindowButton = (page: Page) => page.getByRole("button", { name: "창 더하기", exact: true });
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });

async function openDefault(page: Page, scenario: Scenario, theme = "editorial-dark"): Promise<void> {
  await useLook(page, theme);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  await page.goto("/?symbol=005930");
  await chartReady(page);
  await expect(page.locator("li[data-code='000660']").first()).toContainText("SK하이닉스");
}

async function capturePopup(page: Page, name: string, opened: Locator): Promise<void> {
  await expect(opened).toBeVisible();
  await shot(page, name);
}

test("d01 작업 영역·풍선·창 더하기·계정 메뉴 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await shot(page, "d01-workspace");
  await addWindowButton(page).hover();
  await shot(page, "d01-tooltip");
  await addWindowButton(page).click();
  await capturePopup(page, "d01-addmenu", page.getByRole("menu").first());
  await page.keyboard.press("Escape");
  await accountMenuButton(page).click();
  await capturePopup(page, "d01-account-menu", page.getByRole("menu", { name: "계정 메뉴" }));
});

test("d01 오른쪽 클릭 메뉴 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  const box = (await cell(page).boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.45, { button: "right" });
  await capturePopup(page, "d01-chart-context", page.getByRole("menu").first());
  await page.keyboard.press("Escape");
  await page.locator("li[data-code='000660']").first().click({ button: "right" });
  await capturePopup(page, "d01-watch-context", page.getByRole("menu").first());
});

test("d01 찾기·단축키 판·지표 더하기 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await page.keyboard.press("/");
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await capturePopup(page, "d01-search", search);
  await page.keyboard.type("삼성");
  await expect(search.getByRole("option").first()).toContainText("삼성");
  await shot(page, "d01-search-typed");
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await page.keyboard.press("Shift+?");
  await capturePopup(page, "d01-hotkeys", page.getByRole("dialog").first());
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("i");
  await capturePopup(page, "d01-indicator-add", page.getByRole("dialog").first());
});

test("d02 차트·호가·체결·프로그램과 차트 설정 @measure", async ({ page, scenario }) => {
  await useLook(page);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  addWindows(scenario, [{ id: "book", link: null, kind: "book" }, { id: "trades", link: null, kind: "trades" }, { id: "program", link: null, kind: "program" }]);
  await page.goto("/?symbol=005930");
  await chartReady(page);
  await activateWindowById(page, "book");
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  await shot(page, "d02-chart-book-trades");
  await page.locator("[data-chart-panel-toggle]").first().click();
  await shot(page, "d02-chart-settings");
});

for (const theme of THEME_KEYS.filter((key) => key !== "editorial-dark")) {
  test(`d03 테마 ${theme} @measure`, async ({ page, scenario }) => {
    await openTradingWorkspace(page, scenario, theme);
    await shot(page, `d03-${theme}`);
    await addWindowButton(page).click();
    await capturePopup(page, `d03-${theme}-menu`, page.getByRole("menu").first());
  });
}

const WINDOW_BATCHES: Record<string, LayoutWindow["kind"][]> = {
  b: ["themes", "tape_matrix", "whale"],
  c: ["similar", "index_intraday", "investors"],
  d: ["premarket", "screener"],
};

for (const [batch, kinds] of Object.entries(WINDOW_BATCHES)) {
  test(`d04 창 묶음 ${batch} @measure`, async ({ page, scenario }) => {
    await useLook(page);
    seedWatchlist(scenario);
    serveMarketData(scenario);
    serveWindowData(scenario);
    addWindows(scenario, marketWindows(...kinds));
    await page.goto("/?symbol=005930");
    await chartReady(page);
    for (const kind of kinds) await expect(canvasWindow(page, `w-${kind}`)).toBeAttached();
    await shot(page, `d04-windows-${batch}`);
    for (const kind of kinds) {
      await activateWindowById(page, `w-${kind}`);
      await shotOf(canvasWindow(page, `w-${kind}`), `d04-win-${kind}`);
    }
  });
}

const RANKING_WINDOW: LayoutWindow = { id: "w-ranking", link: null, kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } };

test("d04 창 묶음 a와 거래원·순위 창 @measure", async ({ page, scenario }) => {
  await useLook(page);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  serveRankings(scenario);
  addWindows(scenario, [...marketWindows("brokers"), RANKING_WINDOW]);
  await page.goto("/?symbol=005930");
  await chartReady(page);
  await expect(canvasWindow(page, "w-ranking")).toBeAttached();
  await shot(page, "d04-windows-a");
  for (const kind of ["brokers", "ranking"] as const) {
    await activateWindowById(page, `w-${kind}`);
    await shot(page, `e04-${kind}`);
    await shotOf(canvasWindow(page, `w-${kind}`), `e04-win-${kind}`);
  }
});

directTest("d05 호가주문 @measure", async ({ page, scenario }) => {
  await useLook(page);
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await shot(page, "d05-order");
  await shotOf(win(page), "d05-order-window");
});

directTest("e05 호가주문 미체결과 주문 설정 @measure", async ({ page, scenario }) => {
  await useLook(page);
  ordersOn(scenario);
  tradingApi(scenario, [openOrder("0000001", "sell", 70_500, 20), openOrder("0000002", "buy", 70_000, 10)]);
  await openOrderWindow(page, scenario);
  await expect(page.locator("[data-order-cell]").filter({ hasText: "20" }).first()).toBeVisible();
  await shotOf(win(page), "e05-order-open-orders");
  await win(page).getByRole("button", { name: /^호가주문 설정/ }).click();
  await capturePopup(page, "e05-order-settings", page.getByRole("dialog").first());
});

test("d06 시스템 설정 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await openSystemSettings(page);
  const dialog = settingsDialog(page);
  await capturePopup(page, "d06-settings-0", dialog);
  const tabs = dialog.getByRole("tab", { disabled: false });
  await expect(tabs.first()).toBeVisible();
  const count = await tabs.count();
  for (let index = 0; index < count; index += 1) {
    await tabs.nth(index).click();
    await expect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
    await shot(page, `d06-settings-${index + 1}`);
  }
});

test("d07 토스트와 없는 종목 @measure", async ({ page }) => {
  await useLook(page);
  await page.goto("/?symbol=999999");
  await expect(page.getByText("999999").first()).toBeVisible();
  await shot(page, "d07-toast");
});

const PAGES: readonly (readonly [string, string])[] = [
  ["market", "/market"],
  ["heatmap-board", "/heatmap?view=board&map=themes"],
  ["heatmap-list", "/heatmap?view=list"],
  ["heatmap", "/heatmap"],
  ["etf", "/etf"],
  ["etf-fund", "/etf?code=444200&tab=holdings"],
  ["etf-flows", "/etf?tab=flows"],
  ["journal", "/journal"],
  ["journal-analytics", "/journal/analytics"],
  ["backtest", "/backtest"],
  ["accumulate", "/accumulate"],
  ["home", "/home"],
];

async function openPage(page: Page, scenario: Scenario, name: string, url: string): Promise<void> {
  seedWatchlist(scenario);
  serveMarketRankings(scenario);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  if (name === "backtest") serveBacktest(scenario);
  if (url === "/accumulate") {
    scenario.reply("/v1/documents/accumulate_rules", { body: [] });
    await page.addInitScript(() => { (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {}; });
  }
  if (name === "journal" || name === "journal-analytics") {
    await page.goto("/journal");
    await expect(page.getByRole("main").first()).toBeVisible();
    const enableDemo = page.getByTestId("journal-enable-demo");
    await enableDemo.click();
    await expect(enableDemo).toBeHidden();
    if (name === "journal-analytics") {
      await page.getByTestId("journal-go-analytics").click();
      await expect(page.getByTestId("journal-analytics-view")).toBeVisible();
    }
  } else {
    await page.goto(url);
    await expect(page.getByRole("main").first()).toBeVisible();
  }
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

for (const [name, url] of PAGES) {
  test(`d08 페이지 ${name} @measure`, async ({ page, scenario }) => {
    await useLook(page);
    await openPage(page, scenario, name, url);
    await shot(page, `d08-${name}`);
  });
}

test("e06 시장 종합 화이트 @measure", async ({ page, scenario }) => {
  await useLook(page, "editorial-light");
  await openPage(page, scenario, "market", "/market");
  await shot(page, "e06-market-light");
});

const LIGHT_PAGES: readonly (readonly [string, string])[] = [
  ["heatmap-board", "/heatmap?view=board&map=themes"],
  ["heatmap-list", "/heatmap?view=list"],
  ["etf", "/etf"],
  ["etf-fund", "/etf?code=444200&tab=holdings"],
  ["etf-flows", "/etf?tab=flows"],
  ["journal", "/journal"],
  ["journal-analytics", "/journal/analytics"],
  ["backtest", "/backtest"],
];

for (const [name, url] of LIGHT_PAGES) {
  test(`e06 페이지 ${name} 화이트 @measure`, async ({ page, scenario }) => {
    await useLook(page, "editorial-light");
    await openPage(page, scenario, name, url);
    await shot(page, `e06-${name}-light`);
  });
}

test("d09 소개와 로그인 @measure", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/");
  const login = page.getByRole("button", { name: "로그인", exact: true }).first();
  await expect(login).toBeVisible();
  await shot(page, "d09-landing");
  await login.click();
  await page.waitForLoadState("networkidle");
  await shot(page, "d09-login");
});

test("d10 공개 모드 계정 메뉴와 계정 설정 @measure", async ({ page, scenario }) => {
  scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000, nickname: "하늘", email: "sky@example.test" } as never);
  await page.goto("/");
  await chartReady(page);
  await shot(page, "d10-public-workspace");
  await accountMenuButton(page).click();
  const menu = page.getByRole("menu", { name: "계정 메뉴" });
  await capturePopup(page, "d10-public-account-menu", menu);
  await menu.getByRole("menuitem", { name: "계정 설정" }).click();
  await capturePopup(page, "d10-public-account-settings", page.getByRole("dialog").first());
});

const CHART_POPUPS: readonly (readonly [string, (page: Page) => Locator, (page: Page) => Locator])[] = [
  ["e01-axis-mode", (page) => cell(page).getByRole("combobox", { name: "가격축 방식" }), (page) => page.getByRole("menu", { name: "가격축 방식" })],
  ["e01-draw-flyout", (page) => page.getByRole("button", { name: "선 도구 펼치기", exact: true }), (page) => page.getByRole("menu").first()],
  ["e01-draw-help", (page) => page.getByRole("button", { name: "드로잉 단축키 도움말", exact: true }), (page) => page.getByText("드로잉 단축키").first()],
  ["e01-jump-calendar", (page) => page.locator("[data-jump-cal-trigger]").first(), (page) => page.getByRole("dialog", { name: "과거 날짜 선택", exact: true })],
  ["e01-legend-ma", (page) => cell(page).getByRole("button", { name: /이동평균.*설정 열기/ }).first(), (page) => page.getByRole("region", { name: "이동평균 설정" })],
  ["e01-venue", (page) => desktopVenueCombo(page), (page) => page.getByRole("menu", { name: "거래소", exact: true })],
  ["e01-layout-menu", (page) => page.getByRole("button", { name: /^레이아웃: / }), (page) => page.getByRole("menu", { name: "레이아웃", exact: true })],
  ["e01-open-windows", (page) => page.getByRole("button", { name: /^열린 창 \d+/ }), (page) => page.getByRole("dialog", { name: "열린 창", exact: true })],
  ["e01-link-swatch", (page) => page.getByRole("button", { name: /^연동 색: / }).nth(1), (page) => page.getByRole("menu", { name: "연동 색" })],
  ["e01-watch-columns", (page) => page.getByRole("button", { name: "관심종목 열 설정" }).first(), (page) => page.getByRole("dialog", { name: "관심종목 열 설정" })],
];

for (const [name, trigger, opened] of CHART_POPUPS) {
  test(`${name} 팝오버 @measure`, async ({ page, scenario }) => {
    await openDefault(page, scenario);
    await trigger(page).click();
    await capturePopup(page, name, opened(page));
  });
}

test("e01-minute 팝오버 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  const minutes = chartPeriods(page).getByRole("button", { name: "분봉", exact: true });
  if ((await minutes.getAttribute("aria-pressed")) !== "true") await minutes.click();
  await expect(minutes).toHaveAttribute("aria-pressed", "true");
  await chartReady(page);
  await minutes.click();
  await capturePopup(page, "e01-minute", page.getByRole("menu").first());
});

test("e01 호가 설정과 창 머리 오른쪽 클릭 @measure", async ({ page, scenario }) => {
  await openTradingWorkspace(page, scenario);
  await activateWindowById(page, "book");
  await page.getByTestId("book-settings-button").click();
  await capturePopup(page, "e01-book-settings", page.getByTestId("book-settings"));
  await page.keyboard.press("Escape");
  await windowHeaderById(page, "book").click({ button: "right" });
  await shot(page, "e01-window-header-context");
});

const NO_KEY: KiwoomLinkStatus = { ...CONNECTED_KIWOOM, keySource: "none", appKeyTail: null, state: "noKey", message: "", realtimeRegistered: null, symbolCount: null };

test("e02 키 없음 안내와 설정 @measure", async ({ page, scenario }) => {
  await useLook(page);
  scenario.live.kiwoomLink = NO_KEY;
  await page.goto("/?symbol=005930");
  await expect(page.getByRole("region", { name: "시세 연결 안내" }).first()).toBeVisible();
  await shot(page, "e02-no-key");
  await openSystemSettings(page);
  await capturePopup(page, "e02-no-key-settings", settingsDialog(page));
});

test("e03 시세 중단 경고와 차트 끊김 @measure", async ({ page, scenario }) => {
  await useLook(page);
  scenario.reply("/api/bars", maintenanceReply(Date.parse("2026-11-09T10:00:30+09:00") / 1000));
  await page.goto("/");
  await expect(page.locator('[data-testid="shell-alert"][data-alert="outage"]')).toBeVisible();
  await expect(cell(page).getByRole("alert")).toBeVisible();
  await shot(page, "e03-outage");
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  const TABS: readonly (readonly [string, string])[] = [
    ["home", "/?tab=home"],
    ["watch", "/?tab=watch"],
    ["explore", "/?tab=explore"],
    ["me", "/?tab=me"],
    ["stock", "/?screen=stock&code=005930"],
    ["flow", "/?screen=flow"],
  ];

  for (const [name, url] of TABS) {
    test(`p01 휴대폰 ${name} @measure`, async ({ page, scenario }) => {
      await useLook(page);
      seedWatchlist(scenario);
      serveMarketData(scenario);
      serveMarketRankings(scenario);
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await shot(page, `p01-${name}`);
    });
  }

  test("e07 휴대폰 찾기 @measure", async ({ page, scenario }) => {
    await useLook(page);
    seedWatchlist(scenario);
    await page.goto("/?tab=home");
    await page.locator("[data-phone-pane='home']").getByRole("button", { name: "종목 검색", exact: true }).click();
    await capturePopup(page, "e07-phone-search", page.getByRole("dialog", { name: "종목 검색" }));
  });

  test("e07 휴대폰 설정 @measure", async ({ page, scenario }) => {
    await useLook(page);
    seedWatchlist(scenario);
    await page.goto("/?tab=me");
    await page.locator("[data-phone-pane='me']").getByRole("button", { name: "설정", exact: true }).click();
    const dialog = settingsDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("tab", { name: "화면", exact: true }).click();
    await shot(page, "e07-phone-settings");
  });
});
