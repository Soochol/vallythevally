import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Ranking } from "../src/api/generated/Ranking";
import type { RankingFigures } from "../src/api/generated/RankingFigures";
import type { RankingPage } from "../src/api/generated/RankingPage";
import type { RankingRequest } from "../src/api/generated/RankingRequest";
import type { RankingRow } from "../src/api/generated/RankingRow";
import { RANKING_CATEGORIES } from "../src/features/ranking/rankingChoices";
import { RANKING_NAME } from "../src/layout/windows/rankingKinds";
import { type Scenario, activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, installPausedClock, openChart, pauseClock, pollSaved, test, saveLayout } from "./harness";
import { serveEmptyTrades } from "./fixtures/empty-trades";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { isRankingRequest, rankingCalls, rankingRows, serveRankings, tradeAmountRow, UNLISTED_CODE } from "./fixtures/ranking-data";
import { closeRankingPicker, openRankingPicker, pickRankingKind, rankingChoice, rankingChoices, rankingPick, rankingPicker } from "./fixtures/ranking-picker";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
});

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TRADE_AMOUNT: Ranking = { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false };

function openLayout(scenario: Scenario, link: "a" | "b" | null = "a", ranking: Ranking = TRADE_AMOUNT) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS };
  const windows: LayoutWindow[] = [chart, { id: "ranking", link, kind: "ranking", ranking }, ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "ranking")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

const LAZY_WINDOW_REVEAL_STEP_MS = 100;

const savedRanking = (scenario: Scenario) => {
  const window = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "ranking");
  return window?.kind === "ranking" ? window.ranking : null;
};

const rows = (page: Page) => page.getByTestId("ranking-row");
const rowOf = (page: Page, code: string) => page.locator(`[data-testid=ranking-row][data-code="${code}"]`);
const scroller = (page: Page) => page.getByTestId("ranking-scroll");
const headConditions = (page: Page) => page.getByTestId("ranking-conditions");
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const more = (page: Page) => page.getByTestId("ranking-more");
const stop = (page: Page) => page.getByRole("button", { name: /^(멈추기|이어 받기)$/ });
const amountOf = (page: Page, code: string) => rowOf(page, code).locator('[data-col="tradeAmount"]');

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);
  await expect(page.getByTestId("ranking-window")).toBeVisible();
}

async function openStopped(page: Page, scenario: Scenario) {
  await installPausedClock(page, scenario.now);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);
  await expect.poll(async () => {
    await page.clock.runFor(LAZY_WINDOW_REVEAL_STEP_MS);
    return page.getByTestId("ranking-window").isVisible();
  }).toBe(true);
}

async function toBottom(box: Locator) {
  await box.evaluate((el) => { el.scrollTop = el.scrollHeight; });
}

test("순위 이름을 누르면 열리는 한 장에서 종류와 조건을 고르고, 그 순위의 조건만 보이며 새로고침 뒤에도 같다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario, null);
  await open(page);
  await expect(rankingPick(page)).toHaveAccessibleName("순위 고르기: 거래대금");
  await expect(headConditions(page)).toHaveCount(0);
  await openRankingPicker(page);
  await expect(rankingChoices(page, "종류").getByRole("radio")).toHaveCount(13);
  await expect(rankingChoice(page, "거래소", "통합")).toBeChecked();
  await expect(page.getByRole("switch", { name: "관리종목 빼기" })).not.toBeChecked();
  await rankingChoice(page, "종류", "상승률").click();
  await expect(rankingPicker(page)).toHaveCount(0);

  await openRankingPicker(page);
  await expect(page.getByRole("switch", { name: "상·하한가 포함" })).toBeChecked();
  await expect(rankingChoice(page, "거래대금", "전체")).toBeChecked();
  await rankingChoice(page, "시장", "코스닥").click();
  await rankingChoice(page, "거래소", "KRX").click();
  await page.getByRole("switch", { name: "관리종목 빼기" }).click();
  await page.getByRole("switch", { name: "상·하한가 포함" }).click();
  await expect(headConditions(page)).toHaveText("코스닥 · KRX · 상·하한가 제외 · 관리종목 빼기");
  await rankingChoice(page, "종류", "하락률").click();
  await openRankingPicker(page);
  await expect(rankingChoice(page, "시장", "코스닥")).toBeChecked();
  await expect(rankingChoice(page, "거래소", "KRX")).toBeChecked();
  await expect(page.getByRole("switch", { name: "관리종목 빼기" })).toBeChecked();
  await expect(page.getByRole("switch", { name: "상·하한가 포함" })).toBeChecked();

  await rankingChoice(page, "종류", "호가잔량").click();
  await expect(rankingPicker(page)).toHaveCount(0);
  await openRankingPicker(page);
  await expect(rankingChoices(page, "시장").getByRole("radio")).toHaveText(["코스피", "코스닥"]);
  await expect(rankingChoice(page, "시장", "코스닥")).toBeChecked();
  await expect(page.getByRole("switch", { name: "상·하한가 포함" })).toHaveCount(0);

  await rankingChoice(page, "종류", "투자자별 순매수").click();
  await openRankingPicker(page);
  await expect(rankingChoices(page, "거래소")).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "관리종목 빼기" })).toHaveCount(0);
  await rankingChoice(page, "투자자", "외국계").click();
  await expect(headConditions(page)).toHaveText("코스닥 · 외국계");

  await rankingChoice(page, "종류", "프로그램").click();
  await openRankingPicker(page);
  await expect(rankingChoices(page, "시장").getByRole("radio")).toHaveText(["코스피", "코스닥"]);
  await expect(rankingChoice(page, "거래소", "통합")).toBeChecked();

  await rankingChoice(page, "종류", "많이 본 종목").click();
  await expect(rankingPicker(page)).toHaveCount(0);
  await openRankingPicker(page);
  await expect(rankingChoices(page, "시장")).toHaveCount(0);
  await rankingChoice(page, "구간", "1시간").click();
  const expected: Ranking = { kind: "mostViewed", span: "hour1", excludes: { etfEtn: true, preferred: false } };
  await closeRankingPicker(page);
  await saveLayout(page);
  await pollSaved(() => savedRanking(scenario)).toEqual(expected);

  await page.reload();
  await expect(rankingPick(page)).toHaveAccessibleName("순위 고르기: 많이 본 종목");
  await openRankingPicker(page);
  await expect(rankingChoice(page, "구간", "1시간")).toBeChecked();
  expect(savedRanking(scenario)).toEqual(expected);
});

const LINE_CELLS = 24;
const FLOW_RANKS: Readonly<Record<string, readonly number[]>> = {
  "005930": Array.from({ length: LINE_CELLS }, () => 1),
  "000660": Array.from({ length: LINE_CELLS }, (_, at) => (at < 16 ? 0 : 2)),
  "999990": Array.from({ length: LINE_CELLS }, (_, at) => (at < 18 ? 3 : 0)),
};

function serveDay(scenario: Scenario) {
  scenario.on(
    (url) => url.pathname === "/api/watch/day",
    () => ({ body: { date: "2026-11-09", cellMinutes: 5, lines: ["005930", "000660"].map((symbol) => ({ symbol, startMinute: 540, rates: Array.from({ length: LINE_CELLS }, (_, at) => at / 4) })) } }),
  );
  scenario.on(
    (url, request) => url.pathname === "/api/rankings/flow" && request.method() === "POST",
    () => ({ body: { date: "2026-11-09", startMinute: 540, cellMinutes: 5, top: 30, lines: Object.entries(FLOW_RANKS).map(([symbol, ranks]) => ({ symbol, name: symbol === "999990" ? "나간종목" : symbol, changeRate: -3, ranks, values: ranks.map(() => 1e11) })) } }),
  );
}

test("줄마다 오늘의 선이 있고 30위 안에 든 때부터만 짙으며, 아주 좁은 칸에서는 빠진다", async ({ page, scenario }, info) => {
  serveRankings(scenario, { rows: () => rankingRows(8) });
  serveDay(scenario);
  openLayout(scenario);
  await open(page);
  await shapeWindow(page, { width: 420 });
  const steady = rowOf(page, "005930").locator("[data-day-line]");
  const fresh = rowOf(page, "000660").locator("[data-day-line]");
  await expect(fresh.locator(".rk-day-before")).toHaveCount(1);
  await expect(fresh.locator(".rk-day-since")).toHaveCount(1);
  await expect(steady.locator(".rk-day-before")).toHaveCount(0);
  await expect(steady.locator(".rk-day-since")).toHaveCount(1);
  await expect.poll(() => steady.boundingBox()).toMatchObject({ width: 64, height: 24 });
  await info.attach("list", { body: await page.screenshot(), contentType: "image/png" });

  await shapeWindow(page, { width: 314 });
  await expect.poll(() => steady.boundingBox()).toMatchObject({ width: 64, height: 24 });
  await expect(rowOf(page, "005930").locator(".symbol-mark")).toBeVisible();

  await shapeWindow(page, { width: 220 });
  await expect(page.locator("[data-day-line]")).toHaveCount(0);
  await expect(page.locator(".rk-line svg[data-tone]")).toHaveCount(0);
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);

  await shapeWindow(page, { width: 520 });
  await expect(rowOf(page, "005930").locator('[data-col="volume"]')).toBeVisible();
  await expect.poll(() => steady.boundingBox()).toMatchObject({ width: 64, height: 24 });
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
});

test("순위 흐름은 지금 순위의 길을 모으고 새로 든 종목과 밀려난 종목을 따로 보이며, 선을 가리키면 그때 순위를 읽는다", async ({ page, scenario }, info) => {
  serveRankings(scenario, { rows: () => rankingRows(8) });
  serveDay(scenario);
  openLayout(scenario, "a");
  await open(page);
  await expect(rows(page)).toHaveCount(8);
  await rowOf(page, "000660").click({ button: "right" });
  await page.getByRole("menuitem", { name: "순위 흐름에서 보기" }).click();
  const flow = page.getByTestId("ranking-flow");
  const names = flow.locator(".rk-flow-name");
  await expect(names).toHaveCount(8);
  await expect(names.first()).toContainText("삼성전자");
  await expect(flow.getByRole("button", { name: "새로 든 종목 1" })).toBeVisible();
  await expect(flow.getByRole("button", { name: "밀려난 종목 1" })).toBeVisible();

  const first = (await names.first().boundingBox())!;
  const plot = (await flow.locator(".rk-flow-plot").boundingBox())!;
  await page.mouse.move(plot.x + (first.x - plot.x) / 2, first.y + first.height / 2);
  await expect(flow.locator(".rk-flow-readout")).toHaveText(/^\d\d:\d\d · 삼성전자 1위 · 1,000억$/);
  await info.attach("flow", { body: await page.screenshot(), contentType: "image/png" });

  await flow.getByRole("button", { name: "밀려난 종목 1" }).click();
  await expect(flow.locator(".rk-flow-exit")).toHaveText("나간종목");
  await names.nth(1).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await page.getByRole("radiogroup", { name: "순위 보기" }).or(page.getByRole("group", { name: "순위 보기" })).getByText("목록", { exact: true }).click();
  await expect(rows(page)).toHaveCount(8);
});

test("지난 순위를 계산하지 않는 종류에서는 순위 흐름이 없다", async ({ page, scenario }) => {
  serveByKind(scenario);
  serveDay(scenario);
  openLayout(scenario);
  await open(page);
  await expect(rows(page).first()).toBeVisible();
  await expect(page.getByText("순위 흐름", { exact: true })).toBeVisible();
  await pickRankingKind(page, "회전율");
  await expect(rows(page).first()).toBeVisible();
  await expect(page.getByText("순위 흐름", { exact: true })).toHaveCount(0);
  await rows(page).first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "순위 흐름에서 보기" })).toHaveCount(0);
});

test("줄을 누르거나 방향키·Home·End를 누르면 같은 연동 그룹의 차트가 즉시 바뀌고 연동 차트가 없으면 바꾸지 않는다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario, "a");
  await open(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await expect(rowOf(page, "005930")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "005930")).toHaveAttribute("data-active", "true");

  await rowOf(page, "035420").click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await expect(rowOf(page, "035420")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "005930")).not.toHaveAttribute("aria-current", "true");

  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "051910")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "051910")).toHaveAttribute("data-active", "true");
  await expect(rowOf(page, "051910")).toBeFocused();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: LG화학 /);

  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await page.keyboard.press("Home");
  await expect(rowOf(page, "005930")).toHaveAttribute("aria-current", "true");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);

  const lastCode = (await rows(page).last().getAttribute("data-code"))!;
  await page.keyboard.press("End");
  await expect(rowOf(page, lastCode)).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, lastCode)).toHaveAttribute("data-active", "true");
  await expect(rowOf(page, lastCode)).toBeFocused();

  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await canvasWindow(page, "ranking").locator(".link-dot").click();
  await page.getByRole("menuitemradio", { name: /^2 / }).click();
  await rowOf(page, "000270").click();
  await expect(rowOf(page, "000270")).toHaveAttribute("aria-current", "true");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(toast(page, "연동")).toHaveCount(0);
});

test("목록에 없는 종목 줄은 흐리게 보이고 방향키·클릭·Enter로도 차트를 바꾸지 않고 알린다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => [tradeAmountRow(0), tradeAmountRow(1, 0, false), tradeAmountRow(2)] });
  openLayout(scenario, "a");
  await open(page);
  await expect(rows(page)).toHaveCount(3);
  await expect(rowOf(page, UNLISTED_CODE)).toHaveAttribute("data-listed", "false");
  await expect(rowOf(page, UNLISTED_CODE).locator(".rk-name b")).toHaveCSS("color", "rgb(146, 154, 165)");
  await expect(rowOf(page, "005930").locator(".rk-name b")).not.toHaveCSS("color", "rgb(146, 154, 165)");

  await scroller(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, UNLISTED_CODE)).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, UNLISTED_CODE)).toHaveAttribute("data-active", "true");
  await expect(rowOf(page, UNLISTED_CODE)).toBeFocused();
  await expect(toast(page, "차트로 열 수 없는 종목입니다")).toBeVisible();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);

  await page.keyboard.press("Enter");
  await expect(toast(page, "차트로 열 수 없는 종목입니다")).toBeVisible();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);

  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "035420")).toHaveAttribute("aria-current", "true");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await rowOf(page, UNLISTED_CODE).click();
  await expect(toast(page, "차트로 열 수 없는 종목입니다")).toBeVisible();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
});

test("끝까지 내리면 pages 2 요청이 나가 줄이 붙고 더 보기 버튼으로도 붙는다", async ({ page, scenario }) => {
  const server = serveRankings(scenario, { rows: () => rankingRows(250) });
  openLayout(scenario);
  await open(page);
  await expect(rows(page)).toHaveCount(100);
  expect(server.calls()).toEqual([{ ranking: TRADE_AMOUNT, pages: 1, trigger: "user" }]);
  await expect(page.getByTestId("ranking-foot")).toContainText("100위까지");
  await expect(page.getByTestId("ranking-foot").locator(".rk-source")).toHaveAttribute("title", "통합");

  await toBottom(scroller(page));
  await expect(rows(page)).toHaveCount(200);
  expect(server.calls()[1]).toEqual({ ranking: TRADE_AMOUNT, pages: 2, trigger: "user" });
  await expect(rowOf(page, "100199")).toHaveCount(1);

  await more(page).click();
  await expect(rows(page)).toHaveCount(250);
  expect(server.calls()[2]).toEqual({ ranking: TRADE_AMOUNT, pages: 3, trigger: "user" });
});

test("더 받는 동안 더 보기 버튼은 받는 중이고 다시 누를 수 없다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(250) });
  openLayout(scenario);
  await open(page);
  await expect(rows(page)).toHaveCount(100);
  const held = scenario.hold((url, request) => isRankingRequest(url, request) && request.postDataJSON().pages === 2);
  await more(page).click();
  await held.received;
  await expect(more(page)).toBeDisabled();
  await expect(more(page)).toHaveText("받는 중…");
  await expect(more(page)).toHaveAttribute("aria-busy", "true");
  held.reply({ body: { rows: rankingRows(200), pages: 2, end: false, limited: false, hidden: 0, fetchedAt: 1, source: "kiwoom" } satisfies RankingPage });
  await expect(rows(page)).toHaveCount(200);
  await expect(more(page)).toBeEnabled();
  expect(rankingCalls(scenario).filter((c) => c.pages === 2)).toHaveLength(1);
});

test("end가 참인 응답 뒤에는 모두 몇 종목인지 보이고 더 보기 요청이 나가지 않으며 limited와 hidden도 문구를 보인다", async ({ page, scenario }) => {
  const server = serveRankings(scenario, { rows: () => rankingRows(120), hidden: 7 });
  openLayout(scenario);
  await open(page);
  await toBottom(scroller(page));
  await expect(rows(page)).toHaveCount(120);
  await expect(page.getByTestId("ranking-end")).toHaveText("모두 120종목");
  await expect(more(page)).toHaveCount(0);
  await expect(page.getByTestId("ranking-hidden")).toHaveText("뺀 종목 7");
  await expect(page.getByTestId("ranking-hidden")).toHaveAttribute("title", "목록에 없거나 뺀 종목 7개");
  expect(server.calls().map((c) => c.pages)).toEqual([1, 2]);
  await scroller(page).evaluate((el) => { el.scrollTop = 0; });
  await toBottom(scroller(page));
  await fixedWait(page, 300, "끝난 순위에서 끝까지 내려도 요청이 나가지 않음을 보려면 그 시간이 지나야 한다");
  expect(server.calls().map((c) => c.pages)).toEqual([1, 2]);
});

test("limited 응답은 한 창에서 받는 한도를 알리고 더 보기를 멈춘다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(250), limited: true });
  openLayout(scenario);
  await open(page);
  await expect(page.getByTestId("ranking-limited")).toHaveText("한 창에서는 100위까지만 받습니다");
  await expect(more(page)).toHaveCount(0);
  await expect(page.getByTestId("ranking-end")).toHaveCount(0);
});

test("10초가 지나면 같은 pages로 갱신 요청이 나가고 응답이 표를 바꾸며 스크롤 위치와 고른 줄이 지켜진다", async ({ page, scenario }) => {
  const server = serveRankings(scenario, { rows: (version) => rankingRows(250, version) });
  openLayout(scenario);
  await openStopped(page, scenario);
  await toBottom(scroller(page));
  await expect(rows(page)).toHaveCount(200);
  await scroller(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await scroller(page).evaluate((el) => { el.scrollTop = 1000; });
  const activeCode = (await page.locator("[data-testid=ranking-row][aria-current=true]").getAttribute("data-code"))!;
  const firstAmount = await amountOf(page, "005930").innerText();
  const before = await scroller(page).evaluate((el) => el.scrollTop);
  const status = await page.getByTestId("ranking-status").innerText();

  await page.clock.runFor(4_000);
  expect(server.calls()).toHaveLength(2);
  await page.clock.runFor(6_000);
  await expect.poll(() => server.calls().length).toBe(3);
  expect(server.calls()[2]).toEqual({ ranking: TRADE_AMOUNT, pages: 2, trigger: "refresh" });
  await expect(page.getByTestId("ranking-status")).not.toHaveText(status);
  await expect(amountOf(page, "005930")).not.toHaveText(firstAmount);
  await expect(rows(page)).toHaveCount(200);
  expect(Math.abs((await scroller(page).evaluate((el) => el.scrollTop)) - before)).toBeLessThan(2);
  await expect(rowOf(page, activeCode)).toHaveAttribute("aria-current", "true");
});

test("멈추기를 누르면 10초가 지나도 갱신 요청이 없고 다시 누르면 갱신된다", async ({ page, scenario }) => {
  const server = serveRankings(scenario);
  openLayout(scenario);
  await openStopped(page, scenario);
  await expect(rows(page)).toHaveCount(100);
  await expect(page.getByTestId("ranking-live")).toHaveAttribute("data-state", "live");
  await stop(page).click();
  await expect(stop(page)).toHaveAccessibleName("이어 받기");
  await expect(page.getByTestId("ranking-live")).toHaveAttribute("data-state", "idle");
  await page.clock.runFor(30_000);
  expect(server.calls()).toHaveLength(1);

  await more(page).click();
  await expect(rows(page)).toHaveCount(200);
  expect(server.calls()[1]).toEqual({ ranking: TRADE_AMOUNT, pages: 2, trigger: "user" });

  await stop(page).click();
  await expect(stop(page)).toHaveAccessibleName("멈추기");
  await page.clock.runFor(10_000);
  await expect.poll(() => server.calls().length).toBe(3);
  expect(server.calls()[2]).toEqual({ ranking: TRADE_AMOUNT, pages: 2, trigger: "refresh" });
});

test("문서가 가려진 동안 순위 창은 갱신 요청을 보내지 않고 돌아오면 다시 보낸다", async ({ page, scenario }) => {
  const server = serveRankings(scenario);
  openLayout(scenario);
  await openStopped(page, scenario);
  await expect(rows(page)).toHaveCount(100);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByTestId("ranking-live")).toHaveAttribute("data-state", "idle");
  await page.clock.runFor(30_000);
  expect(server.calls()).toHaveLength(1);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(100);
  await expect.poll(() => server.calls().length).toBe(2);
  expect(server.calls()[1]?.trigger).toBe("refresh");
});

test("갱신 응답을 붙잡은 사이 더 보기를 누르면 늦게 온 갱신 응답이 더 보기 결과를 덮지 않는다", async ({ page, scenario }) => {
  const server = serveRankings(scenario, { rows: () => rankingRows(250) });
  openLayout(scenario);
  await openStopped(page, scenario);
  await expect(rows(page)).toHaveCount(100);
  const held = scenario.hold((url, request) => isRankingRequest(url, request) && request.postDataJSON().trigger === "refresh");
  await page.clock.runFor(10_000);
  await held.received;
  await more(page).click();
  await expect(rows(page)).toHaveCount(200);
  held.reply({ body: { rows: rankingRows(100).map((row) => ({ ...row, name: `늦은 ${row.name}` })), pages: 1, end: false, limited: false, hidden: 0, fetchedAt: 1, source: "kiwoom" } satisfies RankingPage });
  await fixedWait(page, 300, "붙잡았던 갱신 응답이 도착한 뒤에도 표가 그대로임을 보려면 그 시간이 지나야 한다");
  await expect(rows(page)).toHaveCount(200);
  await expect(page.getByText("늦은", { exact: false })).toHaveCount(0);
  expect(server.calls().map((c) => `${c.trigger}:${c.pages}`)).toEqual(["user:1", "refresh:1", "user:2"]);
});

test("조건을 바꾸면 pages 1 요청이 나가고 표가 맨 위로 간다", async ({ page, scenario }) => {
  const server = serveRankings(scenario);
  openLayout(scenario);
  await open(page);
  await toBottom(scroller(page));
  await expect(rows(page)).toHaveCount(200);
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  await openRankingPicker(page);
  await page.getByRole("switch", { name: "우선주 빼기" }).click();
  await expect.poll(() => server.calls().length).toBe(3);
  expect(server.calls()[2]).toEqual({ ranking: { ...TRADE_AMOUNT, excludes: { etfEtn: true, preferred: true } }, pages: 1, trigger: "user" });
  await expect(rows(page)).toHaveCount(100);
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
});

test("키움 연결 전이면 요청 없이 연결 전 상태를 보이고 연결되면 순위를 받는다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario);
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "키움에 연결하지 않았습니다" };
  await open(page);
  await expect(page.getByTestId("ranking-window").getByText("시세 연결 전입니다")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  expect(rankingCalls(scenario)).toHaveLength(0);
  scenario.live.link(CONNECTED_KIWOOM);
  await expect(rows(page)).toHaveCount(100);
  expect(rankingCalls(scenario)).toHaveLength(1);
});

test("서버 오류는 오류 상태와 다시 시도를 보이고 빈 목록은 순위가 비어 있습니다를 보인다", async ({ page, scenario }) => {
  const server = serveRankings(scenario);
  server.failNext();
  openLayout(scenario);
  await open(page);
  const window = page.getByTestId("ranking-window");
  await expect(window.getByRole("alert")).toContainText("순위를 받지 못했습니다. 잠시 뒤 다시 시도하세요");
  await expect(window.getByRole("alert")).not.toContainText(/키움|한투|ka\d{5}/);
  await window.getByRole("button", { name: "다시 시도" }).click();
  await expect(rows(page)).toHaveCount(100);

  serveRankings(scenario, { rows: () => [] });
  await openRankingPicker(page);
  await page.getByRole("switch", { name: "우선주 빼기" }).click();
  await expect(window.getByText("순위가 비어 있습니다")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  const foot = page.getByTestId("ranking-foot");
  await expect(foot.locator(".rk-source")).toHaveText("받은 순위가 없습니다");
  await expect(foot.locator(".rk-source")).toHaveAttribute("title", "통합");
  await expect(foot).not.toContainText(/키움|한투|ka\d{5}/);
});

test("갱신이 실패해도 보이던 표는 지우지 않고 상태 줄에 실패를 알린다", async ({ page, scenario }) => {
  const server = serveRankings(scenario);
  openLayout(scenario);
  await openStopped(page, scenario);
  await expect(rows(page)).toHaveCount(100);
  server.failNext();
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("ranking-failure")).toHaveText("받지 못함 · 잠시 뒤 다시 시도하세요");
  await expect(page.getByTestId("ranking-live")).toHaveAttribute("data-state", "failed");
  await expect(rows(page)).toHaveCount(100);
});

const window358 = { width: 358 };
const shapeWindow = (page: Page, size: { width?: number; height?: number }) => page.getByTestId("ranking-window").evaluate((el, next) => {
  el.style.flex = "none";
  if (next.width !== undefined) el.style.width = `${next.width}px`;
  if (next.height !== undefined) el.style.height = `${next.height}px`;
}, size);
const overflow = (page: Page) => scroller(page).evaluate((el) => el.scrollWidth - el.clientWidth);
const cutFigures = (page: Page) => rows(page).first().locator("td").evaluateAll((cells) => cells.flatMap((cell) => [...cell.querySelectorAll<HTMLElement>("[data-col]")].filter((figure) => {
  const text = figure.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  return text.left < box.left - 0.5 || text.right > box.right + 0.5;
}).map((figure) => figure.textContent)));
const visibleRows = (page: Page) => scroller(page).evaluate((el) => {
  const box = el.getBoundingClientRect();
  return [...el.querySelectorAll("[data-testid=ranking-row]")].filter((line) => { const at = line.getBoundingClientRect(); return at.top >= box.top - 0.5 && at.bottom <= box.bottom + 0.5; }).length;
});

const FIGURES: Record<Ranking["kind"], RankingFigures> = {
  tradeAmount: { kind: "tradeAmount", tradeAmount: 123_400_000_000, volume: 1_234_000, placesGained: 2 },
  tradeVolume: { kind: "tradeVolume", volume: 9_876_000, previousDayVolumeRate: 150.5 },
  turnover: { kind: "turnover", turnoverRate: 12.34, volume: 4_321_000 },
  volumeSurge: { kind: "volumeSurge", surgeRate: 345.67, surgeVolume: 2_345_000, volume: 5_678_000 },
  gainers: { kind: "movers", priceChange: 12_300, volume: 3_210_000 },
  losers: { kind: "movers", priceChange: -12_300, volume: 3_210_000 },
  expected: { kind: "expected", expectedPrice: 71_200, expectedChangeRate: 2.5, expectedVolume: 8_765_000 },
  investorNetBuy: { kind: "netAmounts", net: 54_300_000_000, buy: 98_700_000_000, sell: 44_400_000_000 },
  foreignStreak: { kind: "foreignStreak", netD1: 1_234_000, netD2: -2_345_000, netD3: 3_456_000, netTotal: 2_345_000, limitExhaustionRate: 45.67 },
  program: { kind: "netAmounts", net: -54_300_000_000, buy: 98_700_000_000, sell: 153_000_000_000 },
  bidAskBalance: { kind: "bidAskBalance", totalSellRemaining: 1_234_000, totalBuyRemaining: 2_345_000, netBuyRemaining: 1_111_000, buyRatio: 65.43 },
  creditRatio: { kind: "creditRatio", creditRatio: 7.89, volume: 1_234_000 },
  mostViewed: { kind: "mostViewed", referencePrice: 71_000, changeFromReferenceRate: 1.23, placesGained: 3 },
};

const rowsOfKind = (kind: Ranking["kind"], count = 30): RankingRow[] => Array.from({ length: count }, (_, i) => ({
  rank: i + 1, code: String(100_000 + i), name: i === 0 ? "삼성전자" : `종목 ${i + 1}`, listed: true, price: 70_000 + i, changeRate: i % 2 === 0 ? 1.5 : -0.5, figures: FIGURES[kind],
}));

function serveByKind(scenario: Scenario) {
  scenario.on(isRankingRequest, (request) => {
    const asked: RankingRequest = request.postDataJSON();
    const page: RankingPage = { rows: rowsOfKind(asked.ranking.kind), pages: asked.pages, end: true, limited: false, hidden: 0, fetchedAt: Math.floor(scenario.now / 1000), source: "kiwoom" };
    return { body: page };
  });
}

test("창 안쪽 폭 358px의 거래대금 순위는 가로로 넘치지 않고 거래대금과 현재가, 등락률이 보인다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario);
  await open(page);
  await shapeWindow(page, window358);
  await expect(rows(page).first()).toBeVisible();
  await expect.poll(() => scroller(page).evaluate((el) => el.clientWidth)).toBe(358);
  await expect(rowOf(page, "005930").locator('[data-col="tradeAmount"]')).toBeVisible();
  await expect(rowOf(page, "005930").locator('[data-col="changeRate"]')).toBeVisible();
  await expect(rowOf(page, "005930").locator('[data-col="price"]')).toBeVisible();
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
});

test("창 안쪽 폭 234px에서는 글자 원을 빼고 거래대금과 등락률이 넘치지 않게 보인다", async ({ page, scenario }) => {
  serveRankings(scenario, { limited: true, hidden: 12 });
  openLayout(scenario);
  await open(page);
  await shapeWindow(page, { width: 234 });
  await expect(rows(page).first()).toBeVisible();
  await expect.poll(() => scroller(page).evaluate((el) => el.clientWidth)).toBe(234);
  await expect(rowOf(page, "005930").locator('[data-col="tradeAmount"]')).toBeVisible();
  await expect(rowOf(page, "005930").locator('[data-col="tradeAmount"]')).toHaveText("1,000억");
  await expect(rowOf(page, "005930").locator('[data-col="changeRate"]')).toBeVisible();
  await expect(rowOf(page, "005930").locator(".symbol-mark")).toHaveCount(0);
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
  await expect.poll(() => page.getByTestId("ranking-foot").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

for (const { width, rank, basis } of [{ width: 150, rank: 0, basis: 0 }, { width: 180, rank: 0, basis: 1 }, { width: 210, rank: 1, basis: 1 }]) {
  test(`창 안쪽 폭 ${width}px에서는 글자 원, 순위 번호, 기준값 차례로 빼서 이름 칸이 64px 아래로 줄지 않고 넘치지도 않는다`, async ({ page, scenario }) => {
    serveRankings(scenario);
    openLayout(scenario);
    await open(page);
    await shapeWindow(page, { width });
    await expect(rows(page).first()).toBeVisible();
    await expect.poll(() => scroller(page).evaluate((el) => el.clientWidth)).toBe(width);
    await expect(rows(page).first().locator(".symbol-mark")).toHaveCount(0);
    await expect(rows(page).first().locator(".rk-rank")).toHaveCount(rank);
    await expect(rows(page).first().locator('.rk-quote [data-col="tradeAmount"]')).toHaveCount(basis);
    await expect(rows(page).first().locator('.rk-name [data-col="price"]')).toBeVisible();
    await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
    await expect.poll(() => rows(page).first().locator("td.rk-name").evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(64);
  });
}

for (const category of RANKING_CATEGORIES) {
  test(`순위 종류 ${category.name} 묶음은 358px과 가장 좁은 234px에서 모두 넘치거나 잘리지 않는다`, async ({ page, scenario }) => {
    serveByKind(scenario);
    openLayout(scenario);
    await open(page);
    await shapeWindow(page, window358);
    for (const kind of category.kinds) {
      await pickRankingKind(page, RANKING_NAME[kind]);
      await expect(page.getByTestId("ranking-window")).toHaveAttribute("data-ranking", kind);
      await expect(rows(page)).toHaveCount(30);
      await expect.poll(() => scroller(page).evaluate((el) => el.clientWidth)).toBe(358);
      await expect.poll(() => overflow(page), { message: `${kind} 가로 넘침` }).toBeLessThanOrEqual(0);
      await expect.poll(() => rows(page).first().locator("[data-col]").count(), { message: `${kind} 값 열` }).toBeGreaterThan(0);
      await shapeWindow(page, { width: 234 });
      await expect.poll(() => scroller(page).evaluate((el) => el.clientWidth)).toBe(234);
      await expect.poll(() => cutFigures(page), { message: `${kind} 잘린 숫자` }).toEqual([]);
      await shapeWindow(page, window358);
    }
  });
}

test("가장 좁은 창은 240px이고 순위 번호, 종목명, 오늘의 선, 거래대금이 모두 보인다", async ({ page, scenario }, info) => {
  serveRankings(scenario, { rows: () => rankingRows(30) });
  serveDay(scenario);
  openLayout(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: layout.windows.filter(({ id }) => id === "cell-0" || id === "ranking"),
    placement: { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0.4, y: 0.02, w: 0.5, h: 0.9 }, ranking: { x: 0.02, y: 0.02, w: 0.05, h: 0.9 } }, order: ["cell-0", "ranking"] } } });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await open(page);
  await expect.poll(async () => (await page.getByTestId("ranking-window").boundingBox())!.width).toBeGreaterThanOrEqual(238);
  expect((await page.getByTestId("ranking-window").boundingBox())!.width).toBeLessThanOrEqual(240);
  const line = rowOf(page, "005930").locator("[data-day-line]");
  await expect.poll(async () => (await line.boundingBox())?.width).toBeGreaterThanOrEqual(40);
  await expect(rowOf(page, "005930").locator(".rk-rank")).toBeVisible();
  await expect(rowOf(page, "005930").locator(".symbol-mark")).toHaveCount(0);
  expect(await cutFigures(page)).toEqual([]);
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
  await info.attach("min", { body: await page.screenshot(), contentType: "image/png" });
});

test("줄은 52px 두 줄이고 종목코드 글자가 없으며 754px 높이 창에서 11종목 이상 보인다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario);
  await open(page);
  await shapeWindow(page, { height: 754 });
  await expect(rows(page).first()).toBeVisible();
  for (const code of ["005930", "000660"]) {
    expect((await rowOf(page, code).boundingBox())!.height).toBe(52);
    expect(await rowOf(page, code).innerText()).not.toMatch(/\d{6}/);
    await expect(rowOf(page, code).locator(".rk-name b")).toHaveAttribute("title", /^(?!.*\d{6})/);
  }
  await expect.poll(() => visibleRows(page)).toBeGreaterThanOrEqual(11);
});

test("시장을 바꾸면 저장된 순위 설정이 바뀐다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario);
  await open(page);
  await openRankingPicker(page);
  await expect(rankingChoice(page, "시장", "전체")).toBeChecked();
  await rankingChoice(page, "시장", "코스닥").click();
  await expect(rankingChoice(page, "시장", "코스닥")).toBeChecked();
  await closeRankingPicker(page);
  await saveLayout(page);
  await pollSaved(() => savedRanking(scenario)).toEqual({ ...TRADE_AMOUNT, market: "kosdaq" });
});

test("줄을 우클릭하면 넣을 곳 체크리스트에서 목록만 보이고 다른 목록에 더하고 빼며 새 목록을 바로 만들 수 있다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "semi", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "HBM", symbols: ["005930"] }] },
      { id: "ai", name: "AI", symbols: [], groups: [{ id: "g2", name: "LLM", symbols: [] }] },
    ],
  });
  serveRankings(scenario);
  openLayout(scenario);
  await open(page);

  await rowOf(page, "005930").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "삼성전자 행 동작" });
  await expect(menu.getByRole("menuitem")).toHaveText([/^관심종목에 넣기/, "순위 흐름에서 보기", /^코드 복사/]);
  await expect(menu.getByRole("menuitem", { name: /관심종목에 넣기/ })).toContainText("반도체");
  await menu.getByRole("menuitem", { name: /관심종목에 넣기/ }).click();

  const picker = page.getByRole("menu", { name: "삼성전자 관심종목에 넣기" });
  await expect(picker.getByRole("menuitemcheckbox")).toHaveCount(2);
  await expect(picker.getByRole("menuitemcheckbox", { name: /^반도체/ })).toHaveAttribute("aria-checked", "true");
  await expect(picker.getByRole("menuitemcheckbox", { name: /^AI/ })).toHaveAttribute("aria-checked", "false");
  await expect(picker.getByText("HBM")).toHaveCount(0);
  await expect(picker.getByText("LLM")).toHaveCount(0);

  await picker.getByRole("menuitemcheckbox", { name: /^AI/ }).click();
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("menuitemcheckbox", { name: /^AI/ })).toHaveAttribute("aria-checked", "true");
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols])).toEqual([
    ["반도체", ["005930"]],
    ["AI", ["005930"]],
  ]);

  await picker.getByRole("menuitem", { name: "새 목록에 넣기" }).click();
  const naming = picker.getByRole("textbox", { name: "새 목록 이름" });
  await expect(naming).toBeFocused();
  await naming.fill("AI");
  await expect(picker.getByRole("alert")).toHaveText("같은 이름의 목록이 이미 있습니다");
  await naming.fill("주도주");
  await naming.press("Enter");
  await expect(picker.getByRole("menuitemcheckbox", { name: /^주도주/ })).toHaveAttribute("aria-checked", "true");
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols])).toEqual([
    ["반도체", ["005930"]],
    ["AI", ["005930"]],
    ["주도주", ["005930"]],
  ]);
  await picker.getByRole("menuitem", { name: "새 목록에 넣기" }).click();
  await page.keyboard.press("Escape");
  await expect(naming).toHaveCount(0);
  await expect(picker.getByRole("menuitem", { name: "새 목록에 넣기" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "삼성전자 행 동작" })).toHaveCount(0);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
});

test("키보드 Shift+F10으로 연 순위 그룹 피커에서 Esc로 닫으면 해당 순위 줄로 초점이 돌아간다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario);
  await open(page);
  await scroller(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "000660")).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menu", { name: "SK하이닉스 행 동작" }).getByRole("menuitem", { name: /관심종목에 넣기/ }).click();
  const picker = page.getByRole("menu", { name: "SK하이닉스 관심종목에 넣기" });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(rowOf(page, "000660")).toBeFocused();
});

test("10초 갱신 응답에서 값의 자릿수가 바뀌어도 열의 x 좌표는 변하지 않는다", async ({ page, scenario }) => {
  serveRankings(scenario, {
    rows: (version) => rankingRows(30).map((row) => row.figures.kind === "tradeAmount" ? { ...row, figures: { ...row.figures, tradeAmount: version === 0 ? 123_400_000_000 : 9_800_000_000, volume: version === 0 ? 12_000_000 : 1_234 } } : row),
  });
  openLayout(scenario);
  await openStopped(page, scenario);
  await shapeWindow(page, { width: 520 });
  await expect(rows(page)).toHaveCount(30);
  const columns = () => rowOf(page, "005930").locator("td").evaluateAll((cells) => cells.map((c) => { const box = c.getBoundingClientRect(); return [box.left, box.right]; }));
  await expect.poll(async () => (await columns()).length).toBe(6);
  const before = await columns();
  const amount = await amountOf(page, "005930").innerText();
  await page.clock.runFor(10_000);
  await expect.poll(() => amountOf(page, "005930").innerText()).not.toBe(amount);
  expect(await columns()).toEqual(before);
});

test("순위 머리나 탭을 누른 뒤 방향키는 관심종목과 같은 활성 줄 표시로 종목을 바꾸고 양 끝과 목록 밖 종목 규칙을 따른다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(4) });
  openLayout(scenario, "a");
  await open(page);
  await expect(rows(page)).toHaveCount(4);

  await pickRankingKind(page, "거래대금");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "000660")).toHaveAttribute("data-active", "true");
  await expect(rowOf(page, "000660")).toBeFocused();
  await expect(rowOf(page, "000660")).toHaveCSS("outline-style", "none");
  await expect(rowOf(page, "000660")).toHaveCSS("box-shadow", "none");
  const activeStyle = await rowOf(page, "000660").evaluate((el) => ({
    bg: getComputedStyle(el.querySelector("td")!).backgroundColor,
    beforeContent: getComputedStyle(el, "::before").content,
    borderLeftWidth: getComputedStyle(el).borderLeftWidth,
  }));
  expect(activeStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(activeStyle.beforeContent).toBe("none");
  expect(activeStyle.borderLeftWidth).toBe("0px");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: LG화학 /);
  await expect(rowOf(page, "051910")).toHaveAttribute("aria-current", "true");

  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await expect(rowOf(page, "005930")).toHaveAttribute("aria-current", "true");

  await page.goto("/chart?symbol=086520");
  await expect(page.getByTestId("ranking-window")).toBeVisible();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 에코프로 /);
  await activateWindow(page, "순위");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await expect(rowOf(page, "005930")).toHaveAttribute("aria-current", "true");

  await page.goto("/chart?symbol=086520");
  await expect(page.getByTestId("ranking-window")).toBeVisible();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 에코프로 /);
  await activateWindow(page, "순위");
  await page.keyboard.press("ArrowUp");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: LG화학 /);
  await expect(rowOf(page, "051910")).toHaveAttribute("aria-current", "true");
});

test("방향키로 아래위로 이동하면 화면 밖 줄이 스크롤되고 위로 올라갈 때 목록 위 끝 안으로 드러난다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(40) });
  openLayout(scenario, "a");
  await open(page);
  await shapeWindow(page, { height: 280 });
  await expect(rows(page)).toHaveCount(40);

  const measureActive = () => scroller(page).evaluate((el) => {
    const active = el.querySelector<HTMLElement>("[data-testid=ranking-row][aria-current=true]")!;
    const room = el.getBoundingClientRect();
    const at = active.getBoundingClientRect();
    return {
      code: active.dataset.code,
      scrollTop: el.scrollTop,
      top: at.top,
      bottom: at.bottom,
      roomTop: room.top,
      roomBottom: room.bottom,
    };
  });

  await activateWindow(page, "순위");
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowDown");
  const down = await measureActive();
  expect(down.code).toBe("100010");
  expect(down.scrollTop).toBeGreaterThan(0);
  expect(down.bottom).toBeLessThanOrEqual(down.roomBottom + 0.5);
  expect(down.top).toBeGreaterThanOrEqual(down.roomTop - 0.5);

  await page.keyboard.press("End");
  const atEnd = await measureActive();
  expect(atEnd.code).toBe("100039");
  expect(atEnd.scrollTop).toBeGreaterThan(0);
  expect(atEnd.bottom).toBeLessThanOrEqual(atEnd.roomBottom + 0.5);

  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowUp");
  const up = await measureActive();
  expect(up.code).toBe("100029");
  expect(up.scrollTop).toBeGreaterThan(0);
  expect(up.top).toBeGreaterThanOrEqual(up.roomTop - 0.5);
  expect(up.bottom).toBeLessThanOrEqual(up.roomBottom + 0.5);
});

test("방향키를 누르고 있는 동안 줄 표시만 따라가고 떼거나 0.15초 멈추면 그 종목으로 바꾼다", async ({ page, scenario }) => {
  const barSymbols: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/bars") barSymbols.push(url.searchParams.get("symbol"));
  });
  serveRankings(scenario, { rows: () => rankingRows(5) });
  openLayout(scenario, "a");
  await page.clock.install();
  await open(page);
  await expect(rows(page)).toHaveCount(5);

  await pickRankingKind(page, "거래대금");
  await pauseClock(page);

  await page.keyboard.down("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await page.keyboard.down("ArrowDown");
  await page.keyboard.down("ArrowDown");
  await expect(rowOf(page, "051910")).toHaveAttribute("aria-current", "true");
  await expect(page.locator("[data-testid=ranking-row][aria-current=true]")).toHaveCount(1);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await page.keyboard.up("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: LG화학 /);
  await page.clock.resume();
  await expect.poll(() => barSymbols).toContain("051910");
  expect(barSymbols).not.toContain("035420");

  await pauseClock(page);
  await page.keyboard.down("ArrowUp");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await page.keyboard.down("ArrowUp");
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await page.clock.runFor(140);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await page.clock.runFor(20);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await page.keyboard.up("ArrowUp");
});

test("미연결 순위 창에서는 방향키가 차트를 바꾸지 않고 선택 줄과 초점을 옮기며 반복 뗌 뒤에도 유지된다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(4) });
  openLayout(scenario, null);
  await page.clock.install();
  await open(page);
  await expect(rows(page)).toHaveCount(4);

  await pickRankingKind(page, "거래대금");
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "005930")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "005930")).toHaveAttribute("data-active", "true");
  await expect(rowOf(page, "005930")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "000660")).toBeFocused();
  await expect(rowOf(page, "005930")).not.toHaveAttribute("aria-current", "true");

  await pauseClock(page);
  await page.keyboard.down("ArrowDown");
  await expect(rowOf(page, "035420")).toHaveAttribute("aria-current", "true");
  await page.keyboard.down("ArrowDown");
  await expect(rowOf(page, "051910")).toHaveAttribute("aria-current", "true");
  await page.keyboard.up("ArrowDown");
  await expect(rowOf(page, "051910")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "051910")).toBeFocused();
  await page.clock.resume();
  await page.keyboard.press("ArrowUp");
  await expect(rowOf(page, "035420")).toHaveAttribute("aria-current", "true");
  await expect(rowOf(page, "035420")).toBeFocused();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
});

test("다른 창이나 관심종목으로 옮기면 방향키 소유권이 전환되고 조건 팝오버·행 메뉴에서는 순위 줄이 바뀌지 않는다", async ({ page, scenario }) => {
  serveEmptyTrades(scenario);
  serveRankings(scenario, { rows: () => rankingRows(4) });
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols: ["005930", "086520", "005935"], groups: [] }],
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS };
  const watch: LayoutWindow = { id: "watchlist", link: "a", kind: "watchlist", list: "L" };
  const rankingWin: LayoutWindow = { id: "ranking", link: "a", kind: "ranking", ranking: TRADE_AMOUNT };
  const order: LayoutWindow = { id: "order", link: "a", kind: "order", venue: "krx" };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [chart, watch, rankingWin, order],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.3, h: 0.95 },
          watchlist: { x: 0.31, y: 0, w: 0.22, h: 0.95 },
          ranking: { x: 0.54, y: 0, w: 0.25, h: 0.95 },
          order: { x: 0.8, y: 0, w: 0.2, h: 0.95 },
        },
        order: ["cell-0", "order", "watchlist", "ranking"],
      },
    },
  });

  await open(page);
  await expect(rows(page)).toHaveCount(4);
  const watchPanel = page.getByRole("complementary", { name: "관심종목" });
  await expect(watchPanel.locator('li[data-code="086520"]')).toContainText("에코프로");

  await pickRankingKind(page, "거래대금");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await activateWindow(page, "호가주문");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await activateWindow(page, "순위");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);

  await activateWindow(page, "관심종목");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 에코프로 /);

  await activateWindow(page, "순위");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await openRankingPicker(page);
  await expect(rankingPicker(page)).toBeVisible();
  await rankingPicker(page).getByText("거래소", { exact: true }).click();
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await closeRankingPicker(page);
  await expect(rankingPicker(page)).toHaveCount(0);

  await rowOf(page, "000660").click({ button: "right" });
  await expect(page.getByRole("menu", { name: "SK하이닉스 행 동작" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(rowOf(page, "000660")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
});

test("우클릭과 관심종목 하위 메뉴를 닫으면 해당 줄로 초점이 돌아와 Shift+F10과 Enter가 바로 동작한다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => rankingRows(4) });
  openLayout(scenario, "a");
  await open(page);
  await expect(rows(page)).toHaveCount(4);

  await rowOf(page, "035420").click({ button: "right" });
  const actionsMenu = page.getByRole("menu", { name: "NAVER 행 동작" });
  await expect(actionsMenu).toBeVisible();
  await actionsMenu.getByRole("menuitem", { name: "관심종목에 넣기" }).click();
  await expect(page.getByRole("menu", { name: "NAVER 관심종목에 넣기" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "NAVER 관심종목에 넣기" })).toHaveCount(0);
  await expect(rowOf(page, "035420")).toBeFocused();

  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu", { name: "NAVER 행 동작" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "NAVER 행 동작" })).toHaveCount(0);
  await expect(rowOf(page, "035420")).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
});

test("이미 활성인 창에서 순위 리스트 위 마우스 이동·클릭·키 탐색과 차트 포커스를 해도 창 테두리가 달라지지 않는다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario, "a");
  await open(page);
  await expect(rows(page).first()).toBeVisible();

  const readBorderState = () =>
    scroller(page).evaluate((el) => {
      const group = el.closest<HTMLElement>("[data-canvas-window]")!;
      return {
        scrollShadow: getComputedStyle(el).boxShadow,
        scrollOutline: getComputedStyle(el).outlineStyle,
        groupBorder: getComputedStyle(group).borderColor,
        groupShadow: getComputedStyle(group).boxShadow,
      };
    });

  await page.locator("[data-canvas-window]").filter({ has: scroller(page) }).locator("[data-window-header]").click({ position: { x: 180, y: 20 } });
  const baseline = await readBorderState();
  expect(baseline.scrollShadow).toBe("none");
  expect(baseline.scrollOutline).toBe("none");

  await rows(page).nth(0).hover();
  expect(await readBorderState()).toEqual(baseline);
  await rows(page).nth(2).hover();
  expect(await readBorderState()).toEqual(baseline);

  await rows(page).nth(1).click();
  await page.keyboard.press("ArrowDown");
  await expect(rows(page).nth(2)).toHaveAttribute("aria-current", "true");
  expect(await readBorderState()).toEqual(baseline);

  await rows(page).nth(0).hover();
  await rows(page).nth(3).hover();
  expect(await readBorderState()).toEqual(baseline);

  await cell(page, 1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, 1)).toHaveCSS("outline-style", "none");
});

test("다른 페이지로 이동해 작업 영역이 가려진 동안 순위 창은 갱신 요청을 보내지 않고 돌아오면 다시 보낸다", async ({ page, scenario }) => {
  const server = serveRankings(scenario);
  openLayout(scenario);
  await openStopped(page, scenario);
  await expect(rows(page)).toHaveCount(100);

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "ETF", exact: true }).click();
  await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();

  const beforeHide = server.calls().length;
  await page.clock.runFor(30_000);
  expect(server.calls()).toHaveLength(beforeHide);

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await expect(page.getByTestId("ranking-window")).toBeVisible();
  await page.clock.runFor(100);
  await expect.poll(() => server.calls().length).toBe(beforeHide + 1);
});

test("순위 창에서 방향키로 넘기다가 연동 그룹이 같은 차트를 만진 뒤에도 방향키로 이어서 넘긴다", async ({ page, scenario }) => {
  serveRankings(scenario);
  openLayout(scenario, "a");
  await open(page);
  await rowOf(page, "005930").click();
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await cell(page, 1).click({ position: { x: 120, y: 120 } });
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);

  await cell(page, 1).click({ position: { x: 140, y: 140 } });
  await page.keyboard.press("ArrowUp");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
});
