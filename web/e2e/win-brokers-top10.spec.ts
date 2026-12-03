import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, windowHeader } from "./harness";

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

const FOUR_BROKERS_SNAPSHOT: FeedBrokers = {
  t: at("09:30:00"),
  buys: [entry("151", "키움", 700), entry("152", "미래", 60)],
  sells: [entry("143", "한투", 500), entry("141", "삼성", 130)],
};

const window_ = (page: Page) => page.getByTestId("brokers-window");
const card = (page: Page, name: string) => window_(page).getByTestId("broker-card").and(page.locator(`[data-broker="${name}"]`));
const savedBrokers = (scenario: Scenario) => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "brokers");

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
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^거래원 입체분석/ }).click();
  await expect(windowHeader(page, "거래원 입체분석")).toHaveCount(1);
  await page.getByRole("button", { name: "거래원 입체분석 크게 보기", exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("12곳 자료에서 상위 10장만 보이고 기타 합계·전체 보기·11위 건별 표·새로고침 기억이 동작한다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);

  await expect(win.getByTestId("broker-card")).toHaveCount(10);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(0);
  await expect(win.getByTestId("broker-rest-summary")).toContainText("기타 2곳");
  await expect(win.getByTestId("broker-rest-summary")).toContainText("순 +100");
  await expect(win.getByTestId("broker-rest-summary")).toContainText("매수 1 · 매도 1");
  await expect(win.getByTestId("broker-top-share")).toContainText("상위 10 집중 96%");

  const toggle = win.getByTestId("broker-scope-toggle");
  await expect(toggle).toHaveText("전체 12곳");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  await toggle.click();
  await expect(win.getByTestId("broker-card")).toHaveCount(12);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(1);
  await expect(win.getByTestId("broker-outside-divider")).toHaveText("상위 10 밖 · 2곳");
  await expect(card(page, "대신")).toHaveAttribute("data-outside", "");
  await expect(card(page, "하나")).toHaveAttribute("data-outside", "");
  await expect(toggle).toHaveText("상위 10만");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  await card(page, "대신").click();
  await expect(win.getByTestId("broker-detail")).toContainText("대신");

  await toggle.click();
  await expect(win.getByTestId("broker-card")).toHaveCount(10);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(0);
  await expect(win.getByTestId("broker-detail")).toContainText("대신");

  await toggle.click();
  await expect(win.getByTestId("broker-card")).toHaveCount(12);
  await pollSaved(() => savedBrokers(scenario)).toMatchObject({ kind: "brokers", boardScope: "all" });

  await page.reload();
  await expect(win.getByTestId("broker-card")).toHaveCount(12);
  await expect(win.getByTestId("broker-outside-divider")).toHaveText("상위 10 밖 · 2곳");
  await expect(win.getByTestId("broker-scope-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("broker-scope-toggle")).toHaveText("상위 10만");
});

test("10곳 이하 자료에서는 기타 합계와 전체 보기 토글을 그리지 않는다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, [FOUR_BROKERS_SNAPSHOT]);
  const win = window_(page);

  await expect(win.getByTestId("broker-card")).toHaveCount(4);
  await expect(win.getByTestId("broker-rest-summary")).toHaveCount(0);
  await expect(win.getByTestId("broker-top-share")).toHaveCount(0);
  await expect(win.getByTestId("broker-scope-toggle")).toHaveCount(0);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(0);
});

test("막대 레이아웃은 1440px 2열 열우선과 360px 1열에서 넘침 없이 순위·규모·축척·시간축을 보인다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);
  await win.getByRole("group", { name: "카드 모양" }).getByRole("button", { name: "막대", exact: true }).click();

  const grid = win.locator(".br-cards");
  await expect(grid).toHaveAttribute("data-cols", "2");
  const cards = win.getByTestId("broker-card");
  await expect(cards).toHaveCount(10);

  const firstBox = (await cards.nth(0).boundingBox())!;
  const fifthBox = (await cards.nth(4).boundingBox())!;
  const sixthBox = (await cards.nth(5).boundingBox())!;
  expect(Math.abs(firstBox.x - fifthBox.x)).toBeLessThanOrEqual(2);
  expect(sixthBox.x).toBeGreaterThan(firstBox.x + firstBox.width - 2);
  expect(Math.abs(firstBox.y - sixthBox.y)).toBeLessThanOrEqual(2);

  await expect(win.getByTestId("broker-rank").nth(0)).toHaveAttribute("data-top", "");
  await expect(win.getByTestId("broker-rank").nth(3)).not.toHaveAttribute("data-top");
  await expect(win.getByTestId("broker-magnitude")).toHaveCount(10);
  await expect(win.getByTestId("broker-bar-scale")).toHaveCount(10);
  await expect(win.getByTestId("broker-time-axis")).toHaveCount(2);

  const wideOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wideOverflow).toBeLessThanOrEqual(1);

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });

  await expect(grid).toHaveAttribute("data-cols", "1");
  await expect(win.getByTestId("broker-time-axis")).toHaveCount(1);
  const narrowOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);

  await win.getByTestId("broker-scope-toggle").click();
  await expect(grid).toHaveAttribute("data-all", "");
  await expect(cards).toHaveCount(12);
  const allNarrowOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(allNarrowOverflow).toBeLessThanOrEqual(1);
});

test("복합 모드는 1440px 옆 레일에 건수·추정가·최근 3건을 보이고 360px에서는 KPI 줄로 내려가며 넘치지 않는다", async ({ page, scenario }) => {
  const minuteBars: readonly Bar[] = [
    { t: at("09:30:00"), o: 71_000, h: 71_200, l: 70_900, c: 71_000, v: 100 },
    { t: at("09:31:00"), o: 71_200, h: 71_600, l: 71_100, c: 71_500, v: 120 },
  ];
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", () => ({
    body: {
      symbol: "005930",
      venue: "combined",
      period: "1m",
      bars: [...minuteBars],
      current: null,
      nextBefore: null,
      seq: null,
    } satisfies BarsPage,
  }));

  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);
  await expect(win.getByTestId("broker-card")).toHaveCount(10);

  const kiwoom = card(page, "키움");
  const mirae = card(page, "미래");
  const kiwoomBarsBox = (await kiwoom.getByTestId("broker-bars").boundingBox())!;
  const kiwoomRailBox = (await kiwoom.getByTestId("broker-numbers").boundingBox())!;
  expect(kiwoomRailBox.x).toBeGreaterThan(kiwoomBarsBox.x + kiwoomBarsBox.width - 2);

  await expect(kiwoom.getByTestId("broker-numbers")).toContainText("추정매수가");
  await expect(kiwoom.getByTestId("broker-est-price")).toHaveText("71,000");
  await expect(kiwoom.getByTestId("broker-event-count")).toHaveText("1");
  await expect(kiwoom.getByTestId("broker-rail-recent")).toBeVisible();
  await expect(mirae.getByTestId("broker-numbers")).toContainText("추정매도가");
  await expect(mirae.getByTestId("broker-est-price")).toHaveText("71,000");

  const wideOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wideOverflow).toBeLessThanOrEqual(1);

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });

  await expect(win.locator(".br-cards")).toHaveAttribute("data-cols", "1");
  const narrowBarsBox = (await kiwoom.getByTestId("broker-bars").boundingBox())!;
  const narrowRailBox = (await kiwoom.getByTestId("broker-numbers").boundingBox())!;
  expect(narrowRailBox.y).toBeGreaterThanOrEqual(narrowBarsBox.y + narrowBarsBox.height - 2);
  await expect(kiwoom.getByTestId("broker-rail-recent")).toBeHidden();
  await expect(kiwoom.getByTestId("broker-rail-recent")).toBeAttached();

  const narrowOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);
});

test("숫자 모드는 2열(시각·증감) 표와 큰 건 강조를 보이고 1440px 5열·360px 2열에서 넘치지 않는다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);
  await win.getByRole("group", { name: "카드 모양" }).getByRole("button", { name: "숫자", exact: true }).click();

  const grid = win.locator(".br-cards");
  await expect(grid).toHaveAttribute("data-mode", "numbers");
  const cards = win.getByTestId("broker-card");
  await expect(cards).toHaveCount(10);

  const kiwoom = card(page, "키움");
  await expect(kiwoom.getByTestId("broker-number-summary")).toContainText("비중");
  await expect(kiwoom.getByTestId("broker-number-summary")).toContainText("건수");
  await expect(kiwoom.getByTestId("broker-number-summary")).toContainText("마지막 순간");
  await expect(kiwoom.getByTestId("broker-number-head")).toHaveText("시각증감");
  await expect(kiwoom.getByTestId("broker-number-head")).not.toContainText("누적");

  const firstRow = kiwoom.getByTestId("broker-number-row").first();
  await expect(firstRow).toHaveAttribute("data-big", "");
  await expect(firstRow).toHaveAttribute("data-side", "up");
  await expect(firstRow.locator(".br-num-dot")).toHaveCount(1);
  const rowHeight = await firstRow.evaluate((el) => el.getBoundingClientRect().height);
  expect(Math.round(rowHeight)).toBe(18);
  const listHeight = await kiwoom.getByTestId("broker-numbers").evaluate((el) => el.clientHeight);
  expect(listHeight).toBe(144);

  const wideBoxes = await cards.evaluateAll((els) => els.map((el) => {
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y) };
  }));
  const firstRowYs = wideBoxes.slice(0, 5).map((b) => b.y);
  const secondRowYs = wideBoxes.slice(5, 10).map((b) => b.y);
  expect(Math.max(...firstRowYs) - Math.min(...firstRowYs)).toBeLessThanOrEqual(2);
  expect(Math.max(...secondRowYs) - Math.min(...secondRowYs)).toBeLessThanOrEqual(2);
  expect(secondRowYs[0]!).toBeGreaterThan(firstRowYs[0]!);
  expect(new Set(wideBoxes.slice(0, 5).map((b) => b.x)).size).toBe(5);

  const wideOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wideOverflow).toBeLessThanOrEqual(1);

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });

  await expect.poll(async () => {
    const boxes = await cards.evaluateAll((els) => els.slice(0, 3).map((el) => {
      const rect = el.getBoundingClientRect();
      return { x: Math.round(rect.x), y: Math.round(rect.y) };
    }));
    return Math.abs(boxes[0]!.y - boxes[1]!.y) <= 2 && boxes[1]!.x > boxes[0]!.x && boxes[2]!.y > boxes[0]!.y;
  }).toBe(true);

  const narrowOverflow = await win.locator(".br-body").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);
});
