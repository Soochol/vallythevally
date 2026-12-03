import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, pickDesktopVenue, SEARCH_BUTTON_TITLE, test, windowHeader, pollSaved } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TODAY = "20261109";
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
test.use({ clockStart: "20261109093230" });

const entry = (code: string, name: string, qty: number, qtyChange = 0) => ({ code, name, qty, qtyChange });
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

const FIRST: FeedBrokers = { t: at("09:30:00"), buys: [entry("151", "키움", 100), entry("152", "미래", 40)], sells: [entry("141", "삼성", 90)] };
const SECOND: FeedBrokers = { t: at("09:31:00"), buys: [entry("151", "키움", 400), entry("152", "미래", 60)], sells: [entry("141", "삼성", 120)] };
const FOREIGN: FeedBrokers = { t: at("09:33:00"), buys: [entry("151", "키움", 700), entry("033", "JP모간", 250)], sells: [entry("141", "삼성", 130), entry("143", "한투", 500)] };
const LIVE: FeedBrokers = { t: at("09:32:00"), buys: [entry("151", "키움", 700)], sells: [entry("141", "삼성", 130), entry("143", "한투", 500)] };

const TRANSFER_SNAPSHOTS: readonly FeedBrokers[] = [
  { t: at("09:20:00"), sells: [entry("141", "삼성", 100), entry("042", "모간서울", 60)], buys: [entry("151", "키움", 100), entry("033", "JP모간", 60), entry("152", "미래", 40)] },
  { t: at("09:22:00"), sells: [entry("141", "삼성", 150), entry("042", "모간서울", 90)], buys: [entry("151", "키움", 150), entry("033", "JP모간", 90), entry("152", "미래", 40)] },
  { t: at("09:24:00"), sells: [entry("141", "삼성", 200), entry("042", "모간서울", 120)], buys: [entry("151", "키움", 200), entry("033", "JP모간", 120), entry("152", "미래", 40)] },
  { t: at("09:26:00"), sells: [entry("141", "삼성", 250), entry("042", "모간서울", 150)], buys: [entry("151", "키움", 250), entry("033", "JP모간", 150), entry("152", "미래", 40)] },
  { t: at("09:28:00"), sells: [entry("141", "삼성", 450), entry("042", "모간서울", 750)], buys: [entry("151", "키움", 850), entry("033", "JP모간", 150), entry("152", "미래", 240)] },
  { t: at("09:30:00"), sells: [entry("141", "삼성", 500), entry("042", "모간서울", 780)], buys: [entry("151", "키움", 900), entry("033", "JP모간", 180), entry("152", "미래", 240)] },
  { t: at("09:32:00"), sells: [entry("141", "삼성", 550), entry("042", "모간서울", 810)], buys: [entry("151", "키움", 950), entry("033", "JP모간", 210), entry("152", "미래", 240)] },
];

const TRANSFER_BARS: readonly Bar[] = Array.from({ length: 13 }, (_, index) => {
  const minute = 20 + index;
  const surge = minute === 27 || minute === 28;
  const price = surge ? 71_500 : 71_000;
  return {
    t: at(`09:${String(minute).padStart(2, "0")}:00`),
    o: price,
    h: price + 100,
    l: price - 100,
    c: price,
    v: surge ? 500 : 60,
  };
});

const TRANSFER_LONG_SNAPSHOTS: readonly FeedBrokers[] = [
  { t: at("08:59:00"), sells: [entry("101", "신한", 0)], buys: [entry("102", "대신", 0)] },
  { t: at("09:00:00"), sells: [entry("101", "신한", 0)], buys: [entry("102", "대신", 0)] },
  { t: at("09:10:00"), sells: [entry("101", "신한", 500)], buys: [entry("102", "대신", 500)] },
  {
    t: at("09:45:00"),
    sells: [entry("101", "신한", 500), entry("141", "삼성", 300, 300)],
    buys: [entry("102", "대신", 500), entry("151", "키움", 300, 300)],
  },
  {
    t: at("10:15:00"),
    sells: [entry("101", "신한", 500), entry("141", "삼성", 300), entry("042", "모간서울", 400, 400)],
    buys: [entry("102", "대신", 500), entry("151", "키움", 300), entry("033", "JP모간", 400, 400)],
  },
  {
    t: at("10:30:00"),
    sells: [entry("101", "신한", 500), entry("141", "삼성", 300), entry("042", "모간서울", 600)],
    buys: [entry("102", "대신", 500), entry("151", "키움", 300), entry("033", "JP모간", 600)],
  },
];

const TRANSFER_LONG_BARS: readonly Bar[] = [
  { t: at("09:00:00"), o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 0 },
  { t: at("09:10:00"), o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 500 },
  { t: at("09:45:00"), o: 70_500, h: 70_600, l: 70_400, c: 70_500, v: 300 },
  { t: at("10:15:00"), o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 400 },
  { t: at("10:30:00"), o: 71_200, h: 71_300, l: 71_100, c: 71_200, v: 200 },
];

function linkedChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

async function openBrokersWindow(page: Page, scenario: Scenario) {
  linkedChart(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^거래원 입체분석/ }).click();
  await expect(windowHeader(page, "거래원 입체분석")).toHaveCount(1);
  await page.getByRole("button", { name: "거래원 입체분석 크게 보기", exact: true }).click();
}

async function openBrokers(page: Page, scenario: Scenario) {
  await openBrokersWindow(page, scenario);
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "brokers")).toBe(true);
}

function send(scenario: Scenario, brokers: FeedBrokers) {
  const request = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "brokers");
  if (request?.type !== "subscribe_feed") throw new Error("거래원 구독이 없습니다");
  scenario.live.emit({ type: "feed_brokers", sub: request.sub, brokers });
}

const window_ = (page: Page) => page.getByTestId("brokers-window");

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const savedBrokers = (scenario: Scenario) => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "brokers");
const card = (page: Page, name: string) => window_(page).getByTestId("broker-card").and(page.locator(`[data-broker="${name}"]`));
const cardNames = (page: Page) => window_(page).getByTestId("broker-card").evaluateAll((cards) => cards.map((c) => c.getAttribute("data-broker")));

async function openWithThree(page: Page, scenario: Scenario) {
  await openBrokers(page, scenario);
  for (const brokers of [FIRST, SECOND, LIVE]) send(scenario, brokers);
  await expect(window_(page).getByTestId("broker-card")).toHaveCount(4);
}

test("입체는 거래원마다 카드이고 막대와 숫자를 함께 보인다", async ({ page, scenario }) => {
  await openWithThree(page, scenario);
  await expect.poll(() => cardNames(page)).toEqual(["키움", "한투", "삼성", "미래"]);
  await expect(card(page, "키움").getByTestId("broker-cumulative")).toHaveText("+700");
  await expect(card(page, "한투").getByTestId("broker-cumulative")).toHaveText("−500");
  await expect(window_(page).getByTestId("broker-bars")).toHaveCount(4);
  await expect(window_(page).getByTestId("broker-numbers")).toHaveCount(4);
  await expect(card(page, "키움").getByTestId("broker-numbers")).toContainText("+300");
  await expect(window_(page).getByRole("group", { name: "보기" }).getByRole("button", { name: "입체" })).toHaveAttribute("aria-pressed", "true");
});

test("카드 모양 단추로 막대와 숫자를 바꾸고 창을 다시 열어도 기억한다", async ({ page, scenario }) => {
  await openWithThree(page, scenario);
  const shape = window_(page).getByRole("group", { name: "카드 모양" });
  await shape.getByRole("button", { name: "막대", exact: true }).click();
  await expect(window_(page).getByTestId("broker-numbers")).toHaveCount(0);
  await expect(window_(page).getByTestId("broker-bars")).toHaveCount(4);
  await shape.getByRole("button", { name: "숫자", exact: true }).click();
  await expect(window_(page).getByTestId("broker-bars")).toHaveCount(0);
  await expect(window_(page).getByTestId("broker-numbers")).toHaveCount(4);
  await pollSaved(() => savedBrokers(scenario)).toMatchObject({ kind: "brokers", cards: "numbers" });
  await page.reload();
  await page.getByRole("button", { name: "거래원 입체분석 크게 보기", exact: true }).click();
  await expect(window_(page).getByRole("group", { name: "카드 모양" }).getByRole("button", { name: "숫자", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("한 카드 막대 위의 시각이 모든 카드의 커서와 누적을 옮긴다", async ({ page, scenario }) => {
  await openWithThree(page, scenario);
  await expect(window_(page).getByTestId("broker-cursor")).toHaveCount(0);
  const bars = (await card(page, "한투").getByTestId("broker-bars").boundingBox())!;
  await page.mouse.move(bars.x + bars.width * (31.5 / 32.5), bars.y + bars.height / 2);
  await expect(window_(page).getByTestId("broker-cursor")).toHaveCount(4);
  await expect(card(page, "키움").getByTestId("broker-cumulative")).toHaveText("+400");
  await expect(card(page, "한투").getByTestId("broker-cumulative")).toHaveText("-");
  await expect(card(page, "미래").getByTestId("broker-cumulative")).toHaveText("+60");
  await expect(window_(page).getByTestId("brokers-time")).toContainText("09:31");
  await page.mouse.move(5, 5);
  await expect(window_(page).getByTestId("broker-cursor")).toHaveCount(0);
  await expect(card(page, "키움").getByTestId("broker-cumulative")).toHaveText("+700");
});

test("카드를 누르면 건별 표가 열린다", async ({ page, scenario }) => {
  await openWithThree(page, scenario);
  await expect(window_(page).getByTestId("broker-detail")).toHaveCount(0);
  await card(page, "키움").click();
  await expect(card(page, "키움")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(5, 5);
  const rows = window_(page).getByTestId("broker-detail-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("09:32:00");
  await expect(rows.nth(0)).toContainText("+300");
  await expect(rows.nth(0)).toContainText("+700");
  await expect(rows.nth(2)).toContainText("09:30:00");
  await card(page, "키움").click();
  await expect(window_(page).getByTestId("broker-detail")).toHaveCount(0);
});

test("거래원 보기는 순매수 순 궤적과 외국계 합계를 보이고 창마다 기억한다", async ({ page, scenario }) => {
  await openWithThree(page, scenario);
  await window_(page).getByRole("group", { name: "보기" }).getByRole("button", { name: "거래원" }).click();
  await expect(window_(page).getByTestId("broker-name")).toHaveText(["키움", "미래", "삼성", "한투"]);
  await expect(window_(page).getByTestId("broker-cumulative")).toHaveText(["+700", "+60", "−130", "−500"]);
  await expect(window_(page).getByTestId("broker-sell-divider")).toHaveCount(1);
  await expect(window_(page).getByTestId("broker-foreign-sum")).toHaveText("-");
  send(scenario, FOREIGN);
  await expect(window_(page).getByTestId("broker-foreign-sum")).toHaveText("+250");
  await expect(window_(page).getByTestId("broker-card")).toHaveCount(0);
  await pollSaved(() => savedBrokers(scenario)).toMatchObject({ kind: "brokers", view: "list" });
});

test("통합 표시와 스냅샷 안내 문구가 없다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  send(scenario, FIRST);
  await expect(window_(page).getByTestId("broker-card")).toHaveCount(3);
  await pickDesktopVenue(page, "KRX");
  const tab = windowHeader(page, "거래원 입체분석");
  await expect(tab).toHaveCount(1);
  await expect(tab.locator(".mw-integrated")).toHaveCount(0);
  await expect(window_(page).locator(".mw-integrated")).toHaveCount(0);
  await expect(window_(page)).not.toContainText("받은 스냅샷만");
  await expect(window_(page).getByRole("slider")).toHaveCount(0);
});

test("기본 보기는 매도·매수 상위 5개 표와 외국계 순매수를 보이고 새로고침 뒤에도 기억한다", async ({ page, scenario }) => {
  await openWithThree(page, scenario);
  send(scenario, FOREIGN);
  const viewGroup = window_(page).getByRole("group", { name: "보기" });
  await expect(viewGroup.getByRole("button")).toHaveText(["입체", "거래원", "기본", "이동"]);
  await viewGroup.getByRole("button", { name: "기본", exact: true }).click();

  await expect(window_(page).getByTestId("broker-table")).toBeVisible();
  await expect(window_(page).getByTestId("broker-table-row")).toHaveCount(5);
  await expect(window_(page).getByTestId("broker-card")).toHaveCount(0);
  await expect(window_(page).getByRole("group", { name: "카드 모양" })).toHaveCount(0);
  await expect(window_(page).getByTestId("broker-sell-name").first()).toHaveText("삼성");
  await expect(window_(page).getByTestId("broker-sell-qty").first()).toHaveText("130");
  await expect(window_(page).getByTestId("broker-buy-name").first()).toHaveText("키움");
  await expect(window_(page).getByTestId("broker-buy-qty").first()).toHaveText("700");
  await expect(window_(page).getByTestId("broker-table-totals")).toContainText("630");
  await expect(window_(page).getByTestId("broker-table-totals")).toContainText("950");
  await expect(window_(page).getByTestId("broker-table-foreign")).toContainText("+250");
  await expect(window_(page).getByTestId("broker-table-stamp")).toContainText("09:33:00");

  await pollSaved(() => savedBrokers(scenario)).toMatchObject({ kind: "brokers", view: "table" });
  await page.reload();
  await expect(window_(page).getByRole("group", { name: "보기" }).getByRole("button", { name: "기본", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("이동 보기는 추정 물량 이동과 이벤트를 보이고 새로고침 뒤에도 기억한다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", (request) => {
    const after = new URL(request.url()).searchParams.get("after");
    if (after === null) {
      return { body: brokerDay({ source: "flow", snapshots: [...TRANSFER_SNAPSHOTS], cursor: "f:1:7" }) };
    }
    return { body: brokerDay({ source: "flow", cursor: "f:1:7", reset: false }) };
  });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", () => {
    const body: BarsPage = {
      symbol: "005930",
      venue: "combined",
      period: "1m",
      bars: [...TRANSFER_BARS],
      current: null,
      nextBefore: null,
      seq: null,
    };
    return { body };
  });

  await openBrokersWindow(page, scenario);
  const win = window_(page);
  await expect(win.getByTestId("broker-card")).toHaveCount(5);

  await win.getByRole("group", { name: "보기" }).getByRole("button", { name: "이동", exact: true }).click();

  await expect(win.getByTestId("broker-transfer-view")).toBeVisible();
  await expect(win.getByTestId("broker-transfer-kpi")).toBeVisible();
  await expect(win.getByTestId("broker-transfer-confidence")).toBeVisible();
  await expect(win.getByTestId("broker-transfer-confidence")).toHaveAttribute("data-level", "high");
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();
  await expect(win.getByTestId("broker-transfer-node").first()).toBeVisible();
  await expect(win.getByTestId("broker-transfer-link").first()).toBeVisible();
  await expect(win.getByTestId("broker-transfer-brush")).toBeVisible();

  const viewBox = (await win.getByTestId("broker-transfer-view").boundingBox())!;
  const sankeyBox = (await win.getByTestId("broker-transfer-sankey").boundingBox())!;
  expect(sankeyBox.height / viewBox.height).toBeGreaterThanOrEqual(0.65);

  const detailsToggle = win.getByTestId("broker-transfer-details-toggle");
  await expect(detailsToggle).toHaveAttribute("aria-expanded", "false");
  await expect(win.getByTestId("broker-transfer-pairs")).toHaveCount(0);
  await detailsToggle.click();
  await expect(detailsToggle).toHaveAttribute("aria-expanded", "true");
  await expect(win.getByTestId("broker-transfer-pairs")).toBeVisible();
  await detailsToggle.click();
  await expect(win.getByTestId("broker-transfer-pairs")).toHaveCount(0);

  const toggleOther = win.getByTestId("broker-transfer-toggle-other");
  await expect(toggleOther).toHaveAttribute("aria-pressed", "true");
  await toggleOther.click();
  await expect(toggleOther).toHaveAttribute("aria-pressed", "false");
  await toggleOther.click();
  await expect(toggleOther).toHaveAttribute("aria-pressed", "true");

  await expect(win.getByRole("group", { name: "집계 단위" })).toHaveCount(0);
  const modeGroup = win.getByRole("group", { name: "계산 모드" });
  await modeGroup.getByRole("button", { name: "총량", exact: true }).click();
  await expect(modeGroup.getByRole("button", { name: "총량", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();
  await modeGroup.getByRole("button", { name: "순이동", exact: true }).click();

  const firstNode = win.getByTestId("broker-transfer-node").first();
  await firstNode.locator("rect").click();
  await expect(win.getByTestId("broker-transfer-focus")).toBeVisible();
  await win.getByTestId("broker-transfer-focus").getByRole("button", { name: "해제", exact: true }).click();
  await expect(win.getByTestId("broker-transfer-focus")).toHaveCount(0);

  const rangeTag = win.getByTestId("broker-transfer-range");
  const fullRangeText = await rangeTag.innerText();
  const firstEvent = win.getByTestId("broker-transfer-event-item").first();
  await expect(firstEvent).toBeVisible();
  await firstEvent.click();
  await expect(firstEvent).toHaveAttribute("aria-pressed", "true");
  await expect(rangeTag).not.toHaveText(fullRangeText);

  await pollSaved(() => savedBrokers(scenario)).toMatchObject({ kind: "brokers", view: "transfer" });
  await page.reload();
  await expect(win.getByRole("group", { name: "보기" }).getByRole("button", { name: "이동", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("broker-transfer-view")).toBeVisible();
});

async function switchSymbol(page: Page, code: string) {
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  const option = dialog.getByRole("option").filter({ hasText: code });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toBeHidden();
}

test("이동 하위 옵션은 탭 전환·종목 변경·새로고침 뒤에도 유지되고 동기화 버튼은 없다", async ({ page, scenario }) => {
  scenario.on((url) => /^\/api\/symbols\/(005930|000660)\/brokers$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    const symbol = url.pathname.split("/")[3]!;
    const after = url.searchParams.get("after");
    if (after === null) {
      return { body: brokerDay({ symbol, source: "flow", snapshots: [...TRANSFER_SNAPSHOTS], cursor: "f:1:7" }) };
    }
    return { body: brokerDay({ symbol, source: "flow", cursor: "f:1:7", reset: false }) };
  });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", (request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol") ?? "005930";
    const body: BarsPage = {
      symbol,
      venue: "combined",
      period: "1m",
      bars: [...TRANSFER_BARS],
      current: null,
      nextBefore: null,
      seq: null,
    };
    return { body };
  });

  await openBrokersWindow(page, scenario);
  const win = window_(page);
  await expect(win.getByTestId("brokers-chart-sync")).toHaveCount(0);
  const viewGroup = win.getByRole("group", { name: "보기" });
  await viewGroup.getByRole("button", { name: "이동", exact: true }).click();
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();

  await expect(win.getByRole("group", { name: "집계 단위" })).toHaveCount(0);
  const modeGroup = win.getByRole("group", { name: "계산 모드" });
  const toggleOther = win.getByTestId("broker-transfer-toggle-other");
  const detailsToggle = win.getByTestId("broker-transfer-details-toggle");

  await modeGroup.getByRole("button", { name: "총량", exact: true }).click();
  await toggleOther.click();
  await win.getByTestId("broker-transfer-preset-last10").click();
  await detailsToggle.click();

  const assertOptions = async (presetTestId: string) => {
    await expect(win.getByRole("group", { name: "집계 단위" })).toHaveCount(0);
    await expect(modeGroup.getByRole("button", { name: "총량", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(toggleOther).toHaveAttribute("aria-pressed", "false");
    await expect(win.getByTestId(presetTestId)).toHaveAttribute("aria-pressed", "true");
    await expect(detailsToggle).toHaveAttribute("aria-expanded", "true");
    await expect(win.getByTestId("broker-transfer-pairs")).toBeVisible();
    await expect(win.getByTestId("brokers-chart-sync")).toHaveCount(0);
  };

  await assertOptions("broker-transfer-preset-last10");

  await viewGroup.getByRole("button", { name: "입체", exact: true }).click();
  await expect(win.getByTestId("broker-card").first()).toBeVisible();
  await viewGroup.getByRole("button", { name: "거래원", exact: true }).click();
  await expect(win.getByTestId("broker-row").first()).toBeVisible();
  await viewGroup.getByRole("button", { name: "기본", exact: true }).click();
  await expect(win.getByTestId("broker-table")).toBeVisible();
  await viewGroup.getByRole("button", { name: "이동", exact: true }).click();
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();

  await assertOptions("broker-transfer-preset-last10");

  await switchSymbol(page, "000660");
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();
  await assertOptions("broker-transfer-preset-last10");

  await win.getByTestId("broker-transfer-preset-peak").click();
  await assertOptions("broker-transfer-preset-peak");

  await pollSaved(() => scenario.documents.uiPrefs().brokers).toMatchObject({
    transferMode: "gross",
    transferShowOther: false,
    transferRangePreset: "peak",
    transferDetailsOpen: true,
  });
  expect(scenario.documents.uiPrefs().brokers).not.toHaveProperty("transferLevel");
  expect(scenario.documents.uiPrefs().brokers).not.toHaveProperty("chartSync");

  await page.reload();
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(viewGroup.getByRole("button", { name: "이동", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();
  await assertOptions("broker-transfer-preset-peak");
});

test("이동 보기는 최소 창 크기 360x300에서도 하단 브러시와 경로 버튼에 접근할 수 있다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", () => ({
    body: brokerDay({ source: "flow", snapshots: [...TRANSFER_SNAPSHOTS], cursor: "f:1:7" }),
  }));
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", {
    body: { symbol: "005930", venue: "combined", period: "1m", bars: [...TRANSFER_BARS], current: null, nextBefore: null, seq: null },
  });

  await openBrokersWindow(page, scenario);
  const win = window_(page);
  await win.getByRole("group", { name: "보기" }).getByRole("button", { name: "이동", exact: true }).click();
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.flex = "none";
    target.style.width = "360px";
    target.style.height = "266px";
    target.style.maxWidth = "360px";
    target.style.maxHeight = "266px";
  });

  const detailsToggle = win.getByTestId("broker-transfer-details-toggle");
  await detailsToggle.scrollIntoViewIfNeeded();
  await expect(detailsToggle).toBeVisible();
  await detailsToggle.click();
  await expect(detailsToggle).toHaveAttribute("aria-expanded", "true");
  const winBox = await win.boundingBox();
  const btnBox = await detailsToggle.boundingBox();
  expect(winBox).not.toBeNull();
  expect(btnBox).not.toBeNull();
  expect(btnBox!.y + btnBox!.height).toBeLessThanOrEqual(winBox!.y + winBox!.height + 2);
});

test("최소 폭 360px에서 거래원 창 머리글의 종목명이 잘리지 않고 가로 넘침이 없다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", () => ({
    body: brokerDay({ source: "flow", snapshots: [...TRANSFER_SNAPSHOTS], cursor: "f:1:7" }),
  }));

  await openBrokersWindow(page, scenario);
  const win = window_(page);
  await expect(win.getByTestId("broker-card").first()).toBeVisible();

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });

  const symName = win.getByTestId("market-symbol-name");
  await expect(symName).toBeVisible();
  const symBox = await symName.boundingBox();
  expect(symBox).not.toBeNull();
  expect(symBox!.width).toBeGreaterThanOrEqual(48);

  const headOverflow = await win.locator(".br-bar").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(headOverflow).toBeLessThanOrEqual(1);
});

test("좁은 폭 360px에서도 이동 도구 막대의 신뢰도와 구간 표지가 가로 스크롤 없이 노출된다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", () => ({
    body: brokerDay({ source: "flow", snapshots: [...TRANSFER_SNAPSHOTS], cursor: "f:1:7" }),
  }));
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", {
    body: { symbol: "005930", venue: "combined", period: "1m", bars: [...TRANSFER_BARS], current: null, nextBefore: null, seq: null },
  });

  await openBrokersWindow(page, scenario);
  const win = window_(page);
  await win.getByRole("group", { name: "보기" }).getByRole("button", { name: "이동", exact: true }).click();
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });

  const winBox = await win.boundingBox();
  const confBox = await win.getByTestId("broker-transfer-confidence").boundingBox();
  const rangeBox = await win.getByTestId("broker-transfer-range").boundingBox();
  expect(winBox).not.toBeNull();
  expect(confBox).not.toBeNull();
  expect(rangeBox).not.toBeNull();
  expect(confBox!.x).toBeGreaterThanOrEqual(winBox!.x - 1);
  expect(confBox!.x + confBox!.width).toBeLessThanOrEqual(winBox!.x + winBox!.width + 1);
  expect(rangeBox!.x).toBeGreaterThanOrEqual(winBox!.x - 1);
  expect(rangeBox!.x + rangeBox!.width).toBeLessThanOrEqual(winBox!.x + winBox!.width + 1);

  const presetButtons = win.getByRole("group", { name: "시간 구간" }).getByRole("button");
  await expect(presetButtons).toHaveText(["전체", "60분", "30분", "10분", "피크"]);
  const presetBoxes = [];
  for (let i = 0; i < 5; i++) {
    const btn = presetButtons.nth(i);
    await expect(btn).toBeVisible();
    const box = await btn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
    expect(box!.x).toBeGreaterThanOrEqual(winBox!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(winBox!.x + winBox!.width + 1);
    presetBoxes.push(box!);
  }
  for (let i = 0; i < presetBoxes.length; i++) {
    for (let j = i + 1; j < presetBoxes.length; j++) {
      const a = presetBoxes[i]!;
      const b = presetBoxes[j]!;
      const separated =
        a.x + a.width <= b.x + 1 ||
        b.x + b.width <= a.x + 1 ||
        a.y + a.height <= b.y + 1 ||
        b.y + b.height <= a.y + 1;
      expect(separated).toBe(true);
    }
  }

  const barOverflow = await win.locator(".br-tr-bar").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(barOverflow).toBeLessThanOrEqual(1);
});

test("이동 보기의 60분 프리셋은 전체·60분·30분·10분·피크 순서로 동작하고 60분 구간을 집계·유지한다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", (request) => {
    const after = new URL(request.url()).searchParams.get("after");
    if (after === null) {
      return { body: brokerDay({ source: "flow", snapshots: [...TRANSFER_LONG_SNAPSHOTS], cursor: "f:1:6" }) };
    }
    return { body: brokerDay({ source: "flow", cursor: "f:1:6", reset: false }) };
  });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", () => {
    const body: BarsPage = {
      symbol: "005930",
      venue: "combined",
      period: "1m",
      bars: [...TRANSFER_LONG_BARS],
      current: null,
      nextBefore: null,
      seq: null,
    };
    return { body };
  });

  await openBrokersWindow(page, scenario);
  const win = window_(page);
  await win.getByRole("group", { name: "보기" }).getByRole("button", { name: "이동", exact: true }).click();
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();

  const presetGroup = win.getByRole("group", { name: "시간 구간" });
  await expect(presetGroup.getByRole("button")).toHaveText(["전체", "60분", "30분", "10분", "피크"]);

  const rangeTag = win.getByTestId("broker-transfer-range");
  const kpi = win.getByTestId("broker-transfer-kpi");
  const nodeNames = () =>
    win.getByTestId("broker-transfer-node").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-name")));

  await expect(win.getByTestId("broker-transfer-preset-all")).toHaveAttribute("aria-pressed", "true");
  await expect(rangeTag).toHaveText("09:00~10:30 (90분)");
  await expect(kpi).toContainText("1,400");
  await expect.poll(nodeNames).toContain("신한");

  await win.getByTestId("broker-transfer-preset-last60").click();
  await expect(win.getByTestId("broker-transfer-preset-last60")).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("broker-transfer-preset-all")).toHaveAttribute("aria-pressed", "false");
  await expect(rangeTag).toHaveText("09:30~10:30 (60분)");
  await expect(kpi).toContainText("900");
  await expect.poll(nodeNames).not.toContain("신한");
  await expect.poll(nodeNames).not.toContain("대신");
  await expect.poll(nodeNames).toContain("삼성");
  await expect.poll(nodeNames).toContain("모간서울");

  await win.getByTestId("broker-transfer-preset-last30").click();
  await expect(win.getByTestId("broker-transfer-preset-last30")).toHaveAttribute("aria-pressed", "true");
  await expect(rangeTag).toHaveText("10:00~10:30 (30분)");
  await expect(kpi).toContainText("600");
  await expect.poll(nodeNames).not.toContain("삼성");
  await expect.poll(nodeNames).toContain("모간서울");

  await win.getByTestId("broker-transfer-preset-last10").click();
  await expect(win.getByTestId("broker-transfer-preset-last10")).toHaveAttribute("aria-pressed", "true");
  await expect(rangeTag).toHaveText("10:20~10:30 (10분)");
  await expect(kpi).toContainText("200");

  await win.getByTestId("broker-transfer-preset-all").click();
  await expect(rangeTag).toHaveText("09:00~10:30 (90분)");
  await expect(kpi).toContainText("1,400");

  await win.getByTestId("broker-transfer-preset-last60").click();
  await expect(win.getByTestId("broker-transfer-preset-last60")).toHaveAttribute("aria-pressed", "true");
  await pollSaved(() => scenario.documents.uiPrefs().brokers).toMatchObject({
    transferRangePreset: "last60",
  });

  await page.reload();
  await expect(win.getByTestId("broker-transfer-sankey")).toBeVisible();
  await expect(win.getByTestId("broker-transfer-preset-last60")).toHaveAttribute("aria-pressed", "true");
  await expect(rangeTag).toHaveText("09:30~10:30 (60분)");
  await expect(kpi).toContainText("900");
});
