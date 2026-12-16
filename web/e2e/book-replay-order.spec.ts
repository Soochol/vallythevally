import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import { toChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { chartReplayBar, chartReplayToggle, seedBookReplay } from "./book-replay-seed";
import { cell, expect, pickDesktopVenue, pollSaved, type Scenario } from "./harness";
import { cellAt, chipAt, CODE, commandOf, holdOrderIntent, holdOrderWrite, openOrder, openOrderWindow, ordersOn, SETTINGS, status, test, tradingApi, win, writesTo, type Api } from "./order-window";

test.use({ clockStart: "20261123140000" });

const MIDNIGHT = Date.parse("2026-11-23T00:00:00+09:00") / 1000;
const at = (hour: number, minute: number) => MIDNIGHT + hour * 3600 + minute * 60;
const LOCK_TEXT = "호가 복기를 해제해야 주문이 들어갑니다";
const UNLOCK_LABEL = "실시간 복귀";

const BARS: Bar[] = Array.from({ length: 30 }, (_, i) => ({ t: at(8, 30 + i * 5), o: 70_000, h: 70_300, l: 69_800, c: 70_100, v: 1_000 }));

const DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261123",
  coverage: "collected",
  previousClose: 70_000,
  covered: [[540, 560], [570, 620]],
  books: [
    {
      minute: 540,
      asks: Array.from({ length: 10 }, (_, i): [number, number] => [70_300 + i * 100, 100 + i]),
      bids: Array.from({ length: 10 }, (_, i): [number, number] => [70_200 - i * 100, 200 + i]),
      totalAsk: 1_234,
      totalBid: 2_345,
    },
  ],
  trades: [[540, 32_410, 70_200, -15], [540, 32_420, 70_300, 25]],
};

const replayToggle = chartReplayToggle;
const exploreToolbar = chartReplayBar;
const lockRow = (page: Page) => win(page).getByTestId("order-replay-lock");

async function openReady(page: Page, scenario: Scenario, options?: { orderable?: { amount: number; cashAmount: number }; replayOn?: boolean }): Promise<Api> {
  await page.addInitScript(installChartProbe);
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 12)]);
  if (options?.orderable) api.orderable = options.orderable;
  scenario.reply((url) => url.pathname === "/api/bars", { body: { symbol: CODE, venue: "combined", period: "5m", bars: BARS, current: null, nextBefore: at(8, 25), seq: null } });
  seedBookReplay(scenario, CODE, [DAY]);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, { body: DAY });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) =>
    windows.map((window) => (window.kind === "chart" ? { ...window, period: "5m" as const, chartSettings: { ...SETTINGS, visibleBars: 40 } } : window)));
  await expect(chipAt(page, "buy", 70_000)).toBeVisible();
  if (options?.replayOn !== false) await replayToggle(page).click();
  return api;
}

async function pointAt(page: Page, time: number): Promise<void> {
  const point = await page.evaluate((time) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(time);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("가리킬 봉이 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.5 };
  }, toChartTime(time));
  await page.mouse.move(point.x, point.y);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function hoverAfterLastBar(page: Page): Promise<void> {
  const pos = await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    const box = probe.chart.chartElement().getBoundingClientRect();
    return { x: box.x + probe.chart.timeScale().width() - 10, y: box.y + box.height * 0.5 };
  });
  await page.mouse.move(pos.x, pos.y);
}

test("호가 복기 ON 직후와 과거 호가 동안 호가주문창은 수량 줄 자리에 잠금 줄을 보이고 높이를 늘리지 않으며 외곽선 강조가 없다", async ({ page, scenario }) => {
  const api = await openReady(page, scenario, { replayOn: false });
  const quantityBefore = (await win(page).getByTestId("order-quantity-row").boundingBox())!;
  const ladderBefore = (await win(page).getByTestId("order-ladder").boundingBox())!;

  await replayToggle(page).click();

  await expect(win(page)).toHaveAttribute("data-replay-locked", "");
  await expect(win(page)).not.toHaveAttribute("data-writable", "");
  await expect(lockRow(page)).toBeVisible();
  await expect(win(page).getByTestId("order-quantity-row")).toHaveCount(0);
  await expect(lockRow(page)).toContainText("복기 중 · 주문 잠금");
  await expect(lockRow(page).getByTestId("order-replay-exit")).toHaveText(UNLOCK_LABEL);
  const lockBox = (await lockRow(page).boundingBox())!;
  const ladderAfterOn = (await win(page).getByTestId("order-ladder").boundingBox())!;
  expect(Math.abs(lockBox.y - quantityBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(lockBox.height - quantityBefore.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(ladderAfterOn.y - ladderBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(ladderAfterOn.height - ladderBefore.height)).toBeLessThanOrEqual(1);
  expect(await win(page).evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  expect(await win(page).locator(".od-ladder-wrap").evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  await expect(cellAt(page, "buy", 70_000)).toHaveAttribute("data-disabled", "");

  await pointAt(page, at(9, 0));
  await expect(win(page)).toHaveAttribute("data-replay", "past");
  expect(await win(page).evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  expect(await win(page).locator(".od-ladder-wrap").evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  await expect(win(page).getByTestId("replay-head-time")).toHaveText("11/23 09:04:59");
  await expect(lockRow(page)).toBeVisible();
  const ladderDuring = (await win(page).getByTestId("order-ladder").boundingBox())!;
  expect(Math.abs(ladderDuring.y - ladderBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(ladderDuring.height - ladderBefore.height)).toBeLessThanOrEqual(1);
  await expect(win(page).getByTestId("order-total-ask")).toHaveText("1,234");
  await expect(win(page).getByTestId("order-total-bid")).toHaveText("2,345");
  await expect(win(page).getByTestId("footer-ratio")).toHaveText("매도/매수 0.53");
  await expect(win(page).getByTestId("order-symbol-price")).toHaveCount(0);
  await expect(win(page).locator(".mw-lr[data-current] .mw-px-num")).toHaveText("70,300");
  await expect(win(page).getByTestId("ladder-trade")).toHaveCount(2);

  await cellAt(page, "sell", 70_500).hover();
  await expect(win(page)).toHaveAttribute("data-replay", "past");
  await expect(cellAt(page, "sell", 70_500)).toHaveAttribute("data-disabled", "");
  await expect(cellAt(page, "sell", 70_500).getByTestId("order-preview")).toHaveCount(0);
  await cellAt(page, "sell", 70_500).dblclick();
  await expect(status(page)).toContainText(LOCK_TEXT);
  await cellAt(page, "buy", 70_100).dblclick();
  await expect(cellAt(page, "buy", 70_000)).toHaveAttribute("data-disabled", "");
  await expect(chipAt(page, "buy", 70_000)).toHaveCount(0);
  expect(api.writes).toEqual([]);

  await exploreToolbar(page).getByTestId("explore-replay-exit").click();
  await expect(win(page)).not.toHaveAttribute("data-replay");
  await expect(win(page)).not.toHaveAttribute("data-replay-locked");
  await expect(win(page)).toHaveAttribute("data-writable", "");
  await expect(lockRow(page)).toHaveCount(0);
  await expect(win(page).getByTestId("order-quantity-row")).toBeVisible();
  await expect(win(page).getByTestId("replay-head-time")).toHaveCount(0);
  await expect(status(page)).toHaveCount(0);
  await expect(win(page).getByTestId("order-total-ask")).toHaveText("1,000");
  await cellAt(page, "buy", 70_100).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "buy", price: 70_100, quantity: 10 });
});

test("호가 복기 ON 직후 차트를 가리키기 전에도 신규·정정·취소 전 경로가 즉시 차단된다", async ({ page, scenario }) => {
  const api = await openReady(page, scenario);
  await expect(win(page)).not.toHaveAttribute("data-replay");
  await expect(win(page)).toHaveAttribute("data-replay-locked", "");

  await cellAt(page, "buy", 70_100).hover();
  await expect(cellAt(page, "buy", 70_100).getByTestId("order-preview")).toHaveCount(0);
  await cellAt(page, "buy", 70_100).dblclick();
  await expect(status(page)).toContainText(LOCK_TEXT);
  await expect(status(page).getByTestId("order-status-action")).toHaveText(UNLOCK_LABEL);

  await expect(chipAt(page, "buy", 70_000)).toHaveCount(0);
  await expect(win(page).locator('[data-testid="order-chip"]')).toHaveCount(0);
  await expect(win(page)).not.toHaveAttribute("data-replay");

  await expect(win(page).getByTestId("order-total-buy")).toHaveCount(0);
  await expect(win(page).getByTestId("order-total-sell")).toHaveCount(0);
  await status(page).getByRole("button", { name: "닫기" }).click();
  await expect(status(page)).toHaveCount(0);

  await win(page).getByTestId("account-tab-open").click();
  const openRow = page.getByTestId("account-open-order");
  await expect(openRow.getByRole("button", { name: "취소" })).toBeDisabled();
  await expect(openRow.getByRole("button", { name: "취소" })).toHaveAttribute("title", LOCK_TEXT);
  expect(api.writes).toEqual([]);
});

test("마지막 봉 오른쪽 빈 영역에서 실시간 호가를 보는 동안에도 신규·정정·취소가 잠겨 있다", async ({ page, scenario }) => {
  const api = await openReady(page, scenario);
  await pointAt(page, at(9, 0));
  await expect(win(page)).toHaveAttribute("data-replay", "past");
  await hoverAfterLastBar(page);
  await expect(win(page)).not.toHaveAttribute("data-replay");
  await expect(win(page).getByTestId("order-total-ask")).toHaveText("1,000");
  await expect(win(page)).toHaveAttribute("data-replay-locked", "");

  await cellAt(page, "buy", 70_100).dblclick();
  await expect(status(page)).toContainText(LOCK_TEXT);
  await expect(win(page).locator('[data-testid="order-chip"]')).toHaveCount(0);
  await win(page).getByTestId("account-tab-open").click();
  await expect(page.getByTestId("account-open-order").getByRole("button", { name: "취소" })).toBeDisabled();
  await expect(win(page)).not.toHaveAttribute("data-replay");
  expect(api.writes).toEqual([]);
});

test("잠금 줄과 상태 막대의 원클릭 실시간 복귀 버튼으로 해제하면 즉시 주문이 들어간다", async ({ page, scenario }) => {
  const api = await openReady(page, scenario);

  await lockRow(page).getByTestId("order-replay-exit").click();
  await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(lockRow(page)).toHaveCount(0);
  await expect(win(page)).toHaveAttribute("data-writable", "");
  await cellAt(page, "buy", 70_100).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);

  await replayToggle(page).click();
  await expect(win(page)).toHaveAttribute("data-replay-locked", "");
  await cellAt(page, "sell", 70_200).dblclick();
  await expect(status(page)).toContainText(LOCK_TEXT);
  expect(writesTo(api, "place")).toHaveLength(1);

  await status(page).getByTestId("order-status-action").click();
  await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(lockRow(page)).toHaveCount(0);
  await expect(status(page)).toHaveCount(0);

  await cellAt(page, "sell", 70_200).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(2);
  expect(writesTo(api, "place")[1]!.body).toMatchObject({ side: "sell", price: 70_200, quantity: 10 });
});

test("과거 호가를 보는 동안 미체결 칩과 합계 칩은 그려지지 않고 계좌 목록 취소는 막힌다", async ({ page, scenario }) => {
  const api = await openReady(page, scenario);
  await pointAt(page, at(9, 0));
  await expect(win(page)).toHaveAttribute("data-replay", "past");

  await expect(win(page).locator('[data-testid="order-chip"]')).toHaveCount(0);
  await expect(win(page).getByTestId("order-total-buy")).toHaveCount(0);
  await expect(win(page).getByTestId("order-total-sell")).toHaveCount(0);
  await win(page).getByTestId("account-tab-open").click();
  const openRow = page.getByTestId("account-open-order");
  await expect(openRow).toHaveCount(1);
  await expect(openRow.getByRole("button", { name: "취소" })).toBeDisabled();
  await expect(openRow.getByRole("button", { name: "취소" })).toHaveAttribute("title", LOCK_TEXT);
  expect(api.writes).toEqual([]);
});

test("수집 호가가 없는 봉이면 호가주문창 사다리를 비우고 열 머리에 끊김 시각을 보이며 잠금 줄을 유지한다", async ({ page, scenario }) => {
  const api = await openReady(page, scenario);
  await pointAt(page, at(9, 25));
  await expect(win(page)).toHaveAttribute("data-replay", "none");
  await expect(lockRow(page)).toBeVisible();
  await expect(lockRow(page).getByTestId("order-replay-exit")).toBeVisible();
  await expect(win(page).getByTestId("replay-head-time")).toHaveAttribute("data-gap", "");
  await expect(win(page).getByTestId("replay-gap-range")).toHaveText("09:21 ~ 09:30");
  await expect(win(page).getByTestId("price-ladder")).toHaveCount(0);
  await expect(win(page).getByTestId("order-total-ask")).toHaveText("-");
  await expect(win(page).getByTestId("order-total-bid")).toHaveText("-");
  await expect(win(page).getByTestId("order-symbol-price")).toHaveCount(0);
  expect(api.writes).toEqual([]);
  await expect(cell(page)).toBeVisible();
});

test.describe("호가 복기 주문 추가", () => {
  test("과거 호가 동안 전체호가는 꺼지고 호가 복기를 끄면 전 상태로 돌아온다", async ({ page, scenario }) => {
    await openReady(page, scenario, { replayOn: false });
    const explorer = win(page).getByTestId("order-explorer");
    await explorer.click();
    await expect(explorer).toHaveAttribute("aria-pressed", "true");
    await expect(win(page).getByTestId("order-ladder")).toHaveAttribute("data-explorer", "");

    await replayToggle(page).click();
    await expect(lockRow(page)).toBeVisible();

    await pointAt(page, at(9, 0));
    await expect(win(page)).toHaveAttribute("data-replay", "past");
    await expect(win(page).getByTestId("order-ladder")).not.toHaveAttribute("data-explorer");

    await exploreToolbar(page).getByTestId("explore-replay-exit").click();
    await expect(win(page)).not.toHaveAttribute("data-replay");
    await expect(explorer).toBeEnabled();
    await expect(explorer).toHaveAttribute("aria-pressed", "true");
    await expect(win(page).getByTestId("order-ladder")).toHaveAttribute("data-explorer", "");
  });

  test("과거 호가 동안 사다리 칩은 그려지지 않고 계좌 미체결 목록 취소가 비활성이다", async ({ page, scenario }) => {
    const api = await openReady(page, scenario);
    await pointAt(page, at(9, 0));
    await expect(win(page)).toHaveAttribute("data-replay", "past");

    await expect(chipAt(page, "buy", 70_000)).toHaveCount(0);
    await win(page).getByTestId("account-tab-open").click();
    const openPanel = page.getByTestId("account-open-order");
    await expect(openPanel).toHaveCount(1);
    await expect(openPanel.getByRole("button", { name: "취소" })).toBeDisabled();
    expect(api.writes).toEqual([]);
  });

  test("상태 막대의 보내기 단추도 호가 복기를 켠 뒤 누르면 차트를 가리키기 전에도 주문을 보내지 않는다", async ({ page, scenario }) => {
    const api = await openReady(page, scenario, { orderable: { amount: 350_000, cashAmount: 350_000 }, replayOn: false });
    await cellAt(page, "buy", 70_100).dblclick();
    const sendAction = page.getByTestId("order-status-action");
    await expect(sendAction).toBeVisible();
    expect(api.writes).toEqual([]);

    await replayToggle(page).click();
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    await sendAction.click();
    await expect(status(page)).toContainText(LOCK_TEXT);
    expect(api.writes).toEqual([]);
  });

  test("503 실패 뒤 호가 복기를 켜면 상태 막대의 다시 보내기와 접수 직후 되돌리기가 모두 차단된다", async ({ page, scenario }) => {
    await page.clock.install({ time: new Date("2026-11-23T14:00:00+09:00") });
    const api = await openReady(page, scenario, { replayOn: false });
    const intent = holdOrderIntent(scenario);

    await cellAt(page, "buy", 70_100).dblclick();
    await intent.received;
    await page.clock.fastForward(31_000);
    await expect(status(page)).toContainText("서버의 답을 받지 못했습니다");
    const retryButton = status(page).getByRole("button", { name: /다시 보내기/ });
    await expect(retryButton).toBeVisible();
    intent.release();

    await replayToggle(page).click();
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    await retryButton.click();
    await expect(status(page)).toContainText(LOCK_TEXT);
    expect(api.writes).toEqual([]);

    await lockRow(page).getByTestId("order-replay-exit").click();
    await cellAt(page, "buy", 70_100).dblclick();
    await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
    const undoButton = status(page).getByRole("button", { name: "되돌리기" });
    await expect(undoButton).toBeVisible();
    api.open.push(openOrder("0000099", "buy", 70_100, 10));

    await replayToggle(page).click();
    await undoButton.click();
    await expect(status(page)).toContainText(LOCK_TEXT);
    expect(writesTo(api, "cancel")).toEqual([]);
  });

  test("첫 주문의 답을 기다리는 동안 다음 주문은 바로 나가고 호가 복기를 켠 뒤의 주문만 차단한다", async ({ page, scenario }) => {
    const api = await openReady(page, scenario, { replayOn: false });
    const places = holdOrderWrite(scenario, "place");
    const placePosts = () => writesTo(api, "place").length;

    await cellAt(page, "buy", 70_100).dblclick();
    await places.received;
    await cellAt(page, "buy", 70_200).dblclick();
    await expect.poll(placePosts).toBe(2);

    await replayToggle(page).click();
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    await cellAt(page, "buy", 70_000).dblclick();
    await expect(status(page)).toContainText(LOCK_TEXT);
    places.reply({ body: commandOf("buy", { orderNo: "0000010", price: 70_100 }) });

    await expect(page.getByTestId("order-queue")).toHaveCount(0);
    expect(placePosts()).toBe(2);
  });

  test("새로고침하면 호가 복기와 주문 잠금이 꺼지고 접근 확인 전에도 주문이 정상으로 들어간다", async ({ page, scenario }) => {
    const api = await openReady(page, scenario);
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    expect(scenario.publicMode.documents.body("settings", "main") as Record<string, unknown>).not.toMatchObject({ bookReplay: true });

    const heldAccess = scenario.hold("/api/book-replay/access");
    await page.reload();
    await expect(win(page)).toBeVisible();
    await expect(cellAt(page, "buy", 70_100)).toBeVisible();
    await heldAccess.received;

    await expect(win(page)).not.toHaveAttribute("data-replay-locked");
    await expect(win(page)).toHaveAttribute("data-writable", "");
    await expect(lockRow(page)).toHaveCount(0);
    await expect(win(page).getByTestId("order-quantity-row")).toBeVisible();

    heldAccess.reply({ body: { available: true } });
    await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(exploreToolbar(page)).toHaveCount(0);
    await expect(win(page)).not.toHaveAttribute("data-replay-locked");
    await cellAt(page, "buy", 70_100).dblclick();
    await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  });

  test("거래소를 바꾸면 호가 복기와 주문 잠금이 꺼지고 다시 켜면 통합 표시와 함께 잠긴다", async ({ page, scenario }) => {
    const api = await openReady(page, scenario);
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    await pickDesktopVenue(page, "KRX");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(win(page)).not.toHaveAttribute("data-replay-locked");
    await expect(lockRow(page)).toHaveCount(0);

    await replayToggle(page).click();
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    await pointAt(page, at(9, 0));
    await expect(win(page)).toHaveAttribute("data-replay", "past");
    await expect(win(page).getByTestId("replay-venue")).toHaveText("통합");
    await expect(lockRow(page)).toBeVisible();
    await cellAt(page, "buy", 70_100).dblclick();
    await expect(status(page)).toContainText(LOCK_TEXT);
    expect(api.writes).toEqual([]);
  });

  test("과거일 봉 호가 복기에서 호가주문창 가격 색상과 등락률이 해당 날짜 기준가로 적용된다", async ({ page, scenario }) => {
    const prevMidnight = MIDNIGHT - 86_400;
    const prevAt = (hour: number, minute: number) => prevMidnight + hour * 3600 + minute * 60;
    const prevBars: Bar[] = Array.from({ length: 30 }, (_, i) => ({
      t: prevAt(8, 30 + i * 5),
      o: 120_000,
      h: 120_300,
      l: 119_800,
      c: 120_100,
      v: 1_000,
    }));
    const prevDay: BookReplayDay = {
      symbol: CODE,
      date: "20261122",
      coverage: "collected",
      previousClose: 120_000,
      covered: [[540, 560]],
      books: [
        {
          minute: 540,
          asks: [[120_200, 100], [120_300, 120]],
          bids: [[120_000, 150], [119_900, 180]],
          totalAsk: 500,
          totalBid: 600,
        },
      ],
      trades: [[540, 32_420, 120_200, 20]],
    };
    await page.addInitScript(installChartProbe);
    ordersOn(scenario);
    tradingApi(scenario, []);
    scenario.reply((url) => url.pathname === "/api/bars", {
      body: { symbol: CODE, venue: "combined", period: "5m", bars: prevBars, current: null, nextBefore: prevAt(8, 25), seq: null },
    });
    seedBookReplay(scenario, CODE, [prevDay]);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay` && url.searchParams.get("date") === "20261122", {
      body: prevDay,
    });
    await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) =>
      windows.map((window) => (window.kind === "chart" ? { ...window, period: "5m" as const, chartSettings: { ...SETTINGS, visibleBars: 40 } } : window)));
    await replayToggle(page).click();

    await pointAt(page, prevAt(9, 0));
    await expect(win(page)).toHaveAttribute("data-replay", "past");
    await expect(win(page).locator(".mw-px.mw-up", { hasText: "120,200" })).toContainText("+0.17%");
    await expect(win(page).locator(".mw-px.mw-down", { hasText: "119,900" })).toContainText("−0.08%");
  });
});

test.describe("장전 동시호가 중 호가 복기 잠금", () => {
  test.use({ clockStart: "20261123084800" });

  test("동시호가 활성 상태에서 호가 복기를 켜면 수량 줄 자리에 잠금 줄이 같은 높이로 들어서고 동시호가 줄은 사라진다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openReady(page, scenario, { replayOn: false });
    const quantityBefore = (await win(page).getByTestId("order-quantity-row").boundingBox())!;

    await page.clock.fastForward(155_000);
    await expect(win(page).getByTestId("order-auction-top")).toBeVisible();

    await replayToggle(page).click();

    await expect(lockRow(page)).toBeVisible();
    await expect(win(page).getByTestId("order-replay-auction-chip")).toHaveCount(0);
    await pointAt(page, at(9, 0));
    await expect(win(page)).toHaveAttribute("data-replay", "none");
    await expect(win(page).getByTestId("order-auction-top")).toHaveCount(0);

    const lockBox = (await lockRow(page).boundingBox())!;
    expect(Math.abs(lockBox.y - quantityBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(lockBox.height - quantityBefore.height)).toBeLessThanOrEqual(1);
  });
});
