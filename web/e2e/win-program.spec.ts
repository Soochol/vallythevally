import type { Page } from "@playwright/test";
import type { FeedProgramRow } from "../src/api/generated/FeedProgramRow";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { ProgramTradePoint } from "../src/api/generated/ProgramTradePoint";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, SEARCH_BUTTON_TITLE, test, pollSaved } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const kstSeconds = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;

const point = (time: string, netQuantity: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: 100, sellQuantity: 60, netQuantity, buyAmount: 0, sellAmount: 0, netAmount: netQuantity * 70_000_000 });
const liveRow = (clock: string, netQty: number, netQtyChange: number, netAmount: number): FeedProgramRow =>
  ({ t: kstSeconds(clock), price: 70_100, sellQty: 3_000, sellAmount: 0, buyQty: 5_000, buyAmount: 0, netQty, netQtyChange, netAmount, netAmountChange: 0 });

function linkStock(scenario: Scenario, symbol: string, points: ProgramTradePoint[]) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: "a", kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${symbol}/program-trades`, { body: { symbol, points, skippedRows: 0 } });
}

async function openProgramWindow(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^프로그램 체결/ }).click();
}

async function emitLive(scenario: Scenario, frame: (sub: string) => Parameters<Scenario["live"]["emit"]>[0]) {
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "program")).toBe(true);
  const subscribe = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "program");
  if (subscribe?.type !== "subscribe_feed") throw new Error("프로그램 구독이 없습니다");
  scenario.live.emit(frame(subscribe.sub));
}

function activeProgramSub(scenario: Scenario, symbol: string): string | undefined {
  const unsubscribed = new Set(
    scenario.live.messages.flatMap((m) => (m.type === "unsubscribe" ? [m.sub] : [])),
  );
  const matching = scenario.live.messages.filter(
    (m) => m.type === "subscribe_feed" && m.kind === "program" && m.symbol === symbol && !unsubscribed.has(m.sub),
  );
  const last = matching.at(-1);
  return last?.type === "subscribe_feed" ? last.sub : undefined;
}

async function emitLiveFor(scenario: Scenario, symbol: string, frame: (sub: string) => Parameters<Scenario["live"]["emit"]>[0]) {
  await pollSaved(() => activeProgramSub(scenario, symbol)).toBeDefined();
  const sub = activeProgramSub(scenario, symbol);
  if (!sub) throw new Error(`${symbol} 프로그램 구독이 없습니다`);
  scenario.live.emit(frame(sub));
}

async function switchSymbol(page: Page, code: string) {
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  const option = dialog.getByRole("option").filter({ hasText: code });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toBeHidden();
}

const rowsOf = (page: Page) => page.getByTestId("program-row");

test("조회 행 뒤에 실시간 행이 붙고 겹치는 조회 행은 사라지며 누적 숫자와 증감 부호·색이 맞다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10), point("09:01:00", 30), point("09:02:00", 20)]);
  await openProgramWindow(page);
  await page.locator('[data-canvas-window="program"]').evaluate((el) => { el.style.width = "420px"; });
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+20");
  await expect(page.getByTestId("program-window").getByRole("columnheader")).toHaveText(["시각", "현재가", "순매수 증감"]);

  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:02:00", 25, 5, 1_050) }));
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:03:00", 15, -10, 1_050) }));

  await expect(rowsOf(page)).toHaveCount(4);
  await expect(rowsOf(page).evaluateAll((rows) => rows.map((row) => `${row.getAttribute("data-source")} ${row.querySelector(".pg-time")?.textContent}`))).resolves.toEqual([
    "live 09:03:00",
    "live 09:02:00",
    "history 09:01:00",
    "history 09:00:00",
  ]);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+15");
  await expect(page.getByTestId("program-net-amount")).toHaveText("+10.50억원");
  await expect(page.getByTestId("program-buy-qty")).toHaveText("5,000");
  await expect(page.getByTestId("program-sell-qty")).toHaveText("3,000");
  await expect(page.locator(".pg-bar, .mw-ratio")).toHaveCount(0);
  const sellChange = rowsOf(page).nth(0).getByTestId("program-change").locator("em");
  const buyChange = rowsOf(page).nth(1).getByTestId("program-change").locator("em");
  await expect(sellChange).toHaveText(/^−10/);
  await expect(sellChange).toHaveClass(/mw-down/);
  await expect(buyChange).toHaveText(/^\+5/);
  await expect(buyChange).toHaveClass(/mw-up/);
  const headHeight = await page.locator(".pg-head").evaluate((el) => el.getBoundingClientRect().height);
  expect(headHeight).toBeLessThanOrEqual(52);
});

test("연결이 끊겼다 이어지면 실시간 행 사이에 끊김 줄이 생긴다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 12, 2, 100) }));
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-gap")).toHaveCount(0);
  await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: false, at: kstSeconds("09:02:00") }));
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:03:00", 20, 8, 200) }));
  await expect(page.getByTestId("program-gap")).toHaveCount(1);
  await expect(page.getByTestId("program-gap")).toContainText("09:02:00");
  await expect(page.getByTestId("program-gap")).toHaveAttribute("data-cause", "source_interrupted");
  await expect(rowsOf(page)).toHaveCount(3);
});

test("작업 영역으로 돌아오면 당일 프로그램 체결을 다시 받는 동안 실시간 행을 그대로 두고 응답이 오면 채운다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 12, 2, 100) }));
  await expect(rowsOf(page)).toHaveCount(2);

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await expect(page.getByTestId("program-net-qty")).toBeHidden();
  const refetch = scenario.hold((url) => url.pathname === "/api/symbols/005930/program-trades");
  await page.getByRole("navigation").getByRole("link", { name: "작업 영역" }).click();
  await refetch.received;
  await expect(page.getByTestId("program-net-qty")).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await rowsOf(page).count()).toBe(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+12");

  refetch.reply({ body: { symbol: "005930", points: [point("09:00:00", 10), point("09:01:00", 12), point("09:02:00", 18)], skippedRows: 0 } });
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+18");
});

test("돌아왔다가 재조회 응답 전에 다시 떠나면 숨은 동안 온 응답이 다음 복귀 화면을 비우지 않는다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 12, 2, 100) }));
  await expect(rowsOf(page)).toHaveCount(2);
  const heatmap = page.getByRole("navigation").getByRole("link", { name: "히트맵" });
  const workspace = page.getByRole("navigation").getByRole("link", { name: "작업 영역" });

  await heatmap.click();
  await expect(page.getByTestId("program-net-qty")).toBeHidden();
  const first = scenario.hold((url) => url.pathname === "/api/symbols/005930/program-trades");
  await workspace.click();
  await first.received;
  await heatmap.click();
  await expect(page.getByTestId("program-net-qty")).toBeHidden();
  first.reply({ body: { symbol: "005930", points: [point("09:00:00", 10)], skippedRows: 0 } });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const second = scenario.hold((url) => url.pathname === "/api/symbols/005930/program-trades");
  await workspace.click();
  await second.received;
  await expect(page.getByTestId("program-net-qty")).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await rowsOf(page).count()).toBe(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+12");
});

test("프로그램매매 자료가 없는 종목은 빈 상태를 보인다", async ({ page, scenario }) => {
  linkStock(scenario, "0000D0", []);
  await openProgramWindow(page);
  await expect(page.getByText("이 종목은 자료가 없습니다")).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(0);
});

test("장 종료 후 직전 마감일 폴백을 배지와 함께 보이고 실시간이 오면 전일 행을 지우고 전환한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  let calls = 0;
  scenario.on((url) => url.pathname === "/api/symbols/005930/program-trades", () => {
    calls += 1;
    if (calls === 1) {
      return { body: { symbol: "005930", date: "20261106", points: [point("09:00:00", 10), point("15:20:00", 80)], skippedRows: 0 } };
    }
    return { body: { symbol: "005930", points: [], skippedRows: 0 } };
  });

  await openProgramWindow(page);
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+80");
  await expect(page.getByTestId("program-fallback-date")).toHaveText("11-06 마감");
  const headHeight = await page.locator(".pg-head").evaluate((el) => el.getBoundingClientRect().height);
  expect(headHeight).toBeLessThanOrEqual(52);

  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 15, 15, 105) }));
  await expect(page.getByTestId("program-fallback-date")).toHaveCount(0);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+15");
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(rowsOf(page).first()).toHaveAttribute("data-source", "live");
});

test("종목을 바꿨다 돌아오면 캐시된 이력을 다시 조회하지 않고 즉시 보이며 실시간 행도 이어 붙는다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let callsA = 0;
  let callsB = 0;
  scenario.on((url) => url.pathname === "/api/symbols/005930/program-trades", () => {
    callsA += 1;
    return { body: { symbol: "005930", points: [point("09:00:00", 10), point("09:01:00", 30)], skippedRows: 0 } };
  });
  scenario.on((url) => url.pathname === "/api/symbols/000660/program-trades", () => {
    callsB += 1;
    return { body: { symbol: "000660", points: [point("09:00:00", 100)], skippedRows: 0 } };
  });

  await openProgramWindow(page);
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "005930");
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+30");
  expect(callsA).toBe(1);
  expect(callsB).toBe(0);

  await switchSymbol(page, "000660");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "000660");
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+100");
  expect(callsB).toBe(1);

  await switchSymbol(page, "005930");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "005930");
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+30");
  expect(callsA).toBe(1);

  await emitLiveFor(scenario, "005930", (sub) => ({ type: "feed_program", sub, row: liveRow("09:02:00", 45, 15, 2_000) }));
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(rowsOf(page).evaluateAll((rows) => rows.map((row) => `${row.getAttribute("data-source")} ${row.querySelector(".pg-time")?.textContent}`))).resolves.toEqual([
    "live 09:02:00",
    "history 09:01:00",
    "history 09:00:00",
  ]);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+45");
  expect(callsA).toBe(1);
});

test("프로그램 구독 거절과 링크 끊김을 바닥 상태 자리에 표시하고 복구 시 지운다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await expect(rowsOf(page)).toHaveCount(1);

  const slot = page.getByTestId("program-status-slot");
  await emitLive(scenario, (sub) => ({ type: "sub_error", sub, code: "realtime_limit" }));
  await expect(slot.getByTestId("feed-rejected")).toContainText("실시간 자리가 부족해 프로그램이 갱신되지 않습니다");

  await emitLive(scenario, (sub) => ({ type: "feed_subscribed", sub, kind: "program" }));
  await expect(slot.getByTestId("feed-rejected")).toHaveCount(0);

  await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: false, at: kstSeconds("09:02:00") }));
  await expect(slot.getByTestId("feed-down")).toContainText("실시간 끊김");

  await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: true, at: kstSeconds("09:02:30") }));
  await expect(slot.getByTestId("feed-down")).toHaveCount(0);
});

test.describe("장 마감 뒤", () => {
  test.use({ clockStart: "20261109213000" });

  test("프로그램 창은 끊김 알림에 끊김 줄도 상태 문구도 남기지 않는다", async ({ page, scenario }) => {
    linkStock(scenario, "005930", [point("09:00:00", 10)]);
    await openProgramWindow(page);
    await expect(rowsOf(page)).toHaveCount(1);
    await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("19:58:00", 25, 5, 1_050) }));
    await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: false, at: kstSeconds("21:30:00") }));
    await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("19:59:00", 35, 10, 1_060) }));
    await expect(rowsOf(page)).toHaveCount(3);
    await expect(page.getByTestId("program-gap")).toHaveCount(0);
    await expect(page.getByTestId("feed-down")).toHaveCount(0);
  });
});

test("프로그램 표는 400개 조회 점에서도 300줄로 잘리지 않고 맨 처음 시각까지 스크롤된다", async ({ page, scenario }) => {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const manyPoints: ProgramTradePoint[] = Array.from({ length: 400 }, (_, i) => {
    const mins = Math.floor(i / 60);
    const secs = i % 60;
    return point(`09:${pad2(mins)}:${pad2(secs)}`, (i + 1) * 10);
  });
  linkStock(scenario, "005930", manyPoints);
  await openProgramWindow(page);
  await expect(rowsOf(page).first()).toContainText("09:06:39");
  await page.locator(".pg-body").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByTestId("program-window").locator(".pg-time", { hasText: "09:00:00" })).toBeVisible();
});
