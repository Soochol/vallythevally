import type { Locator, Page } from "@playwright/test";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, windowHeader } from "./harness";
import { maximizeWindow } from "./window-grab";
import { sizeWindow } from "./window-probes";
import { addWindow } from "./workspace-overview";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TODAY = "20261109";
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
test.use({ clockStart: "20261109093230" });

const entry = (code: string, name: string, qty: number) => ({ code, name, qty, qtyChange: 0 });
const brokerDay = (patch: Partial<BrokerDay>): BrokerDay => ({
  symbol: "005930",
  date: TODAY,
  source: "none",
  snapshots: [],
  gaps: [],
  live: true,
  cursor: "",
  reset: true,
  ...patch,
});

const TWELVE_BROKERS_SNAPSHOTS: readonly FeedBrokers[] = [
  {
    t: at("09:30:00"),
    buys: [
      entry("151", "키움", 1200),
      entry("033", "JP모간", 1000),
      entry("141", "삼성", 800),
      entry("161", "NH", 600),
      entry("171", "신한", 400),
    ],
    sells: [
      entry("152", "미래", 1100),
      entry("143", "한투", 900),
      entry("035", "모건스탠리", 700),
      entry("218", "KB", 500),
      entry("037", "메릴린치", 300),
    ],
  },
  {
    t: at("09:31:00"),
    buys: [
      entry("151", "키움", 1200),
      entry("033", "JP모간", 1000),
      entry("141", "삼성", 800),
      entry("161", "NH", 600),
      entry("181", "대신", 200),
    ],
    sells: [
      entry("152", "미래", 1100),
      entry("143", "한투", 900),
      entry("035", "모건스탠리", 700),
      entry("218", "KB", 500),
      entry("191", "하나", 100),
    ],
  },
];

const window_ = (page: Page) => page.getByTestId("brokers-window");
const card = (page: Page, name: string) => window_(page).getByTestId("broker-card").and(page.locator(`[data-broker="${name}"]`));

async function openBrokersWithSnapshots(page: Page, scenario: Scenario, snapshots: readonly FeedBrokers[]) {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", (request) => {
    const after = new URL(request.url()).searchParams.get("after");
    if (after === null) {
      return { body: brokerDay({ source: "flow", snapshots: [...snapshots], cursor: "f:1:2" }) };
    }
    return { body: brokerDay({ source: "flow", cursor: "f:1:2", reset: false }) };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^거래원 입체분석/);
  await expect(windowHeader(page, "거래원 입체분석")).toHaveCount(1);
  await maximizeWindow(page, "거래원 입체분석");
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("12곳 자료에서도 순매수 규모가 큰 상위 10장만 보인다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);

  await expect(window_(page).getByTestId("broker-card")).toHaveCount(10);
  await expect(card(page, "대신")).toHaveCount(0);
  await expect(card(page, "하나")).toHaveCount(0);
});

const cardRowOrigins = (cards: Locator) =>
  cards.evaluateAll((els) => els.map((el) => {
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y) };
  }));

async function expectFiveByTwo(cards: Locator) {
  const origins = await cardRowOrigins(cards);
  const firstRow = origins.slice(0, 5);
  const secondRow = origins.slice(5, 10);
  expect(Math.max(...firstRow.map((o) => o.y)) - Math.min(...firstRow.map((o) => o.y))).toBeLessThanOrEqual(2);
  expect(Math.max(...secondRow.map((o) => o.y)) - Math.min(...secondRow.map((o) => o.y))).toBeLessThanOrEqual(2);
  expect(secondRow[0]!.y).toBeGreaterThan(firstRow[0]!.y);
  expect(new Set(firstRow.map((o) => o.x)).size).toBe(5);
  expect(secondRow.map((o) => o.x)).toEqual(firstRow.map((o) => o.x));
}

test("막대 레이아웃은 1440px과 480px 모두 5열 2행 행우선이고 넘침 없이 순위를 보인다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);
  await win.getByRole("group", { name: "카드 모양" }).getByRole("button", { name: "막대", exact: true }).click();

  const cards = win.getByTestId("broker-card");
  await expect(cards).toHaveCount(10);
  await expectFiveByTwo(cards);

  await expect(win.getByTestId("broker-rank").nth(0)).toHaveText("1");
  await expect(win.getByTestId("broker-rank").nth(3)).toHaveText("4");
  for (const index of [0, 3]) {
    await expect(win.getByTestId("broker-rank").nth(index)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(win.getByTestId("broker-rank").nth(index)).toHaveCSS("border-top-width", "0px");
  }

  const wideOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wideOverflow).toBeLessThanOrEqual(1);

  await sizeWindow(win, 480);
  await expectFiveByTwo(cards);
  const narrowOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);
});

test("숫자 모드는 표 머리 없이 시각·증감 목록과 큰 건 강조를 보이고 1440px과 480px 모두 5열 2행에서 넘치지 않는다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);
  await win.getByRole("group", { name: "카드 모양" }).getByRole("button", { name: "숫자", exact: true }).click();

  await expect(win.locator(".br-cards")).toHaveAttribute("data-mode", "numbers");
  const cards = win.getByTestId("broker-card");
  await expect(cards).toHaveCount(10);
  await expectFiveByTwo(cards);

  const kiwoom = card(page, "키움");
  await expect(kiwoom).toHaveAttribute("title", /키움 · \d+건/);

  const firstRow = kiwoom.getByTestId("broker-number-row").first();
  await expect(firstRow).toHaveAttribute("data-big", "");
  await expect(firstRow).toHaveAttribute("data-side", "up");
  await expect(firstRow.locator(".br-num-dot")).toHaveCount(1);
  const dotAndColor = await firstRow.evaluate((row) => ({
    dot: getComputedStyle(row.querySelector(".br-num-dot")!).backgroundColor,
    up: getComputedStyle(row).getPropertyValue("--up").trim(),
  }));
  expect(dotAndColor.dot).not.toBe("rgba(0, 0, 0, 0)");
  expect(dotAndColor.up).not.toBe("");
  const rowHeight = await firstRow.evaluate((el) => el.getBoundingClientRect().height);
  expect(Math.round(rowHeight)).toBe(16);
  const listHeight = await kiwoom.getByTestId("broker-numbers").evaluate((el) => el.clientHeight);
  expect(listHeight).toBeGreaterThanOrEqual(80);

  const wideOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wideOverflow).toBeLessThanOrEqual(1);

  await sizeWindow(win, 480);
  await expectFiveByTwo(cards);
  const narrowOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);
});
