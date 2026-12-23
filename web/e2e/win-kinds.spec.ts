import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, pollSaved, windowHeader, windowHeaderById, saveLayout } from "./harness";
import { clickHead } from "./window-grab";
import { drawingDock, expandDock } from "./drawing-probe";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const KINDS = [
  { kind: "trades", name: "체결" },
  { kind: "book", name: "10호가" },
  { kind: "program", name: "프로그램 체결" },
  { kind: "brokers", name: "거래원 입체분석" },
] as const;

const addButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" });
const kindItem = (page: Page, name: string) => page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: new RegExp(`^${name}`) });
const headOf = (page: Page, id: string) => windowHeaderById(page, id);
const dotOf = (page: Page, id: string) => headOf(page, id).locator(".link-dot");
const READY_BODIES: Readonly<Record<string, string>> = { program: "program-window", brokers: "brokers-window", trades: "trades-window", book: "book-window" };
const preparing = (page: Page) => page.getByTestId("market-window-preparing");
const body = (page: Page, kind: string) => page.getByTestId(READY_BODIES[kind] ?? "market-window-preparing");
const savedWindows = (scenario: Scenario) => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows;

function emptyTrades(scenario: Scenario) {
  scenario.reply((url) => /^\/api\/symbols\/[^/]+\/trades$/.test(url.pathname), { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
}

function twoLinkedCharts(scenario: Scenario) {
  scenario.reply((url) => url.pathname.endsWith("/program-trades"), { body: { symbol: "005930", points: [{ time: "09:00:00", price: 70_000, buyQuantity: 10, sellQuantity: 4, netQuantity: 6, buyAmount: 700_000_000, sellAmount: 280_000_000, netAmount: 420_000_000 }], skippedRows: 0 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

async function addWindow(page: Page, name: string) {
  await addButton(page).click();
  await kindItem(page, name).click();
}

test.beforeEach(async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const code of ["005930", "000660"]) {
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: { symbol: code, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, { body: { symbol: code, upperLimit: null, lowerLimit: null } });
  }
});

for (const { kind, name } of KINDS) {
  test(`${name} 창은 창 더하기에서 열리고 연동 색을 따르며 두 번째가 만들어진다`, async ({ page, scenario }) => {
    twoLinkedCharts(scenario);
    emptyTrades(scenario);
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    await addWindow(page, name);
    await expect(headOf(page, kind)).toHaveAccessibleName(new RegExp(`^${name}`));
    if (!(kind in READY_BODIES)) await expect(preparing(page)).toContainText(`${name} 준비 중`);
    if (kind === "brokers") await expect(body(page, kind).getByTestId("market-symbol-name")).toHaveCount(0);
    await expect(body(page, kind)).toHaveAttribute("data-symbol", "005930");
    await expect(dotOf(page, kind)).toHaveAccessibleName("연동 색: A");
    await saveLayout(page);
    await pollSaved(() => savedWindows(scenario).filter((w) => w.kind === kind)).toEqual([{ id: kind, link: "a", kind }]);

    await dotOf(page, kind).click();
    await page.getByRole("menu", { name: "연동 색" }).getByRole("menuitemradio", { name: /^B/ }).click();
    await expect(dotOf(page, kind)).toHaveAccessibleName("연동 색: B");
    if (kind === "brokers") await expect(body(page, kind).getByTestId("market-symbol-name")).toHaveCount(0);
    await expect(body(page, kind)).toHaveAttribute("data-symbol", "000660");
    await saveLayout(page);
    await pollSaved(() => savedWindows(scenario).find((w) => w.kind === kind)?.link).toBe("b");

    await addButton(page).click();
    await kindItem(page, name).click();
    await expect(windowHeader(page, `${name} 1`)).toHaveCount(1);
    await expect(windowHeader(page, `${name} 2`)).toHaveCount(1);
    await expect(dotOf(page, `${kind}-2`)).toHaveAccessibleName("연동 색: B");
    await saveLayout(page);
    await pollSaved(() => savedWindows(scenario).filter((w) => w.kind === kind).map((w) => [w.id, w.link])).toEqual([[kind, "b"], [`${kind}-2`, "b"]]);
  });
}

test("순위 창은 창 더하기에서 열리고 고른 순위와 연동 색 점을 보이며 둘 더하면 보이는 제목은 번호 없이 접근성 이름만 순위 1·순위 2가 되고 기본 순위가 저장된다", async ({ page, scenario }) => {
  const defaultRanking = { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false };
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await expect(kindItem(page, "순위")).toBeVisible();
  await kindItem(page, "순위").click();
  await expect(headOf(page, "ranking").locator(".window-title")).toHaveText("순위");
  await expect(page.getByTestId("ranking-window")).toBeVisible();
  await expect(page.getByTestId("ranking-window")).toContainText("거래대금");
  await expect(dotOf(page, "ranking")).toHaveAccessibleName("연동 색: A");
  await saveLayout(page);
  await pollSaved(() => savedWindows(scenario).filter((w) => w.kind === "ranking")).toEqual([{ id: "ranking", link: "a", kind: "ranking", ranking: defaultRanking }]);

  await dotOf(page, "ranking").click();
  await page.getByRole("menu", { name: "연동 색" }).getByRole("menuitemradio", { name: /^B/ }).click();
  await expect(dotOf(page, "ranking")).toHaveAccessibleName("연동 색: B");
  await saveLayout(page);
  await pollSaved(() => savedWindows(scenario).find((w) => w.kind === "ranking")?.link).toBe("b");

  await addButton(page).click();
  await kindItem(page, "순위").click();
  await expect(windowHeader(page, "순위 1")).toHaveCount(1);
  await expect(windowHeader(page, "순위 2")).toHaveCount(1);
  await expect(headOf(page, "ranking").locator(".window-title")).toHaveText("순위");
  await expect(headOf(page, "ranking-2").locator(".window-title")).toHaveText("순위");
  await expect(dotOf(page, "ranking-2")).toHaveAccessibleName("연동 색: B");
  await saveLayout(page);
  await pollSaved(() => savedWindows(scenario).filter((w) => w.kind === "ranking").map((w) => [w.id, w.link, "ranking" in w ? w.ranking : null])).toEqual([["ranking", "b", defaultRanking], ["ranking-2", "b", defaultRanking]]);

  await page.reload();
  await expect(headOf(page, "ranking")).toHaveCount(1);
  await expect(headOf(page, "ranking-2")).toHaveCount(1);
});

test("지수 종목을 따르는 시세 창은 주식만 보인다고 알린다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: layout.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a" } : w)),
    revision: layout.revision + 1,
  });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, "10호가");
  await expect(page.getByText("이 창은 주식만 보입니다")).toBeVisible();
  await expect(preparing(page)).toHaveCount(0);
});

test("새 창은 활성 창의 연동 색을 상속하고 무그룹 활성 창에서는 마지막 사용 색을 따른다", async ({ page, scenario }) => {
  twoLinkedCharts(scenario);
  emptyTrades(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await clickHead(page, headOf(page, "cell-1"));
  await addWindow(page, "10호가");
  await expect(dotOf(page, "book")).toHaveAccessibleName("연동 색: B");
  await expect(body(page, "book")).toHaveAttribute("data-symbol", "000660");

  await clickHead(page, headOf(page, "watchlist"));
  await addWindow(page, "체결");
  await expect(dotOf(page, "trades")).toHaveAccessibleName("연동 색: B");
  await expect(body(page, "trades")).toHaveAttribute("data-symbol", "000660");
});

test("새 종류 넷을 레이아웃에 저장하면 다시 열어도 그대로 있다", async ({ page, scenario }) => {
  twoLinkedCharts(scenario);
  emptyTrades(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  for (const { name } of KINDS) await addWindow(page, name);
  await saveLayout(page);
  await pollSaved(() => savedWindows(scenario).map((w) => w.kind).sort()).toEqual(["brokers", "book", "chart", "chart", "program", "screener", "trades", "watchlist"].sort());
  await page.reload();
  for (const { kind } of KINDS) await expect(headOf(page, kind)).toHaveCount(1);
});

test("개체 목록은 창 더하기 메뉴와 드로잉 도구 막대 어디에도 없고 캔버스 하단 막대도 없다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addButton(page).click();
  await expect(kindItem(page, "관심종목")).toBeVisible();
  await expect(kindItem(page, "개체 목록")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expandDock(page);
  await expect(drawingDock(page).getByRole("button", { name: "개체 목록 열기" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "창 종류" })).toHaveCount(0);
});
