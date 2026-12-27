import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { installChartProbe } from "./chart-probe";
import { cell, expect, pollSaved, type Scenario, test } from "./harness";
import { pinQuote } from "./order-window";

const CODE = "005930";
const BASE = 70_000;
const DAY = 86_400;
const BARS = 60;

test.beforeEach(async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  pinQuote(scenario, CODE, BASE);
  const last = Math.floor((scenario.now / 1000 + 9 * 3600) / DAY) * DAY - 9 * 3600;
  const bars = Array.from({ length: BARS }, (_, i): Bar => ({ t: last - (BARS - 1 - i) * DAY, o: BASE - 500, h: BASE + 1_000, l: BASE - 1_000, c: BASE, v: 1_000 }));
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    return { body: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars, current: null, nextBefore: null, seq: null } };
  });
});

const line = (page: Page) => cell(page).getByTestId("price-alert-line");
const banner = (page: Page) => page.getByTestId("price-alert-banner");
const bell = (page: Page) => page.getByRole("button", { name: /^알림(, 안 본 알림 \d+개)?$/ });
const popover = (page: Page) => page.getByRole("dialog", { name: "알림", exact: true });

async function openChart(page: Page) {
  await page.goto(`/chart?symbol=${CODE}`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function pointOf(page: Page, price: number) {
  return page.evaluate((price) => {
    const probe = window.chartProbes.at(-1)!;
    const y = probe.chart.panes()[0]!.getSeries()[0]!.priceToCoordinate(price);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (y === null) throw new Error("가격이 화면 밖입니다");
    return { x: box.x + box.width * 0.5, y: box.y + y };
  }, price);
}

async function addAlert(page: Page, price: number) {
  const { x, y } = await pointOf(page, price);
  await page.mouse.move(x - 5, y);
  await page.mouse.move(x, y);
  await cell(page).getByTestId("chart-price-plus").click();
  await page.getByRole("dialog", { name: "이 가격 주문", exact: true }).getByRole("button", { name: "알림만 걸기" }).click();
}

async function trade(scenario: Scenario, seq: number, price: number) {
  const subs = () => scenario.live.messages.flatMap((message) => (message.type === "subscribe_feed" && message.kind === "trades" && message.symbol === CODE ? [message.sub] : []));
  await pollSaved(() => subs().length).toBeGreaterThan(0);
  for (const sub of subs()) scenario.live.emit({ type: "feed_trades", sub, seq, trades: [{ t: scenario.now / 1000 + 60 + seq, price, qty: 1, venue: null, strength: 100 }] });
}

test("+ 메뉴로 건 알림은 선으로 남고, 새로 넘을 때 한 번 울린다", async ({ page, scenario }) => {
  await openChart(page);
  await addAlert(page, BASE + 500);
  await expect(line(page)).toHaveAttribute("data-state", "waiting");
  await expect(line(page)).toHaveAttribute("data-price", String(BASE + 500));

  await trade(scenario, 1, BASE + 400);
  await expect(banner(page)).toHaveCount(0);
  await trade(scenario, 2, BASE + 600);
  await expect(banner(page).getByRole("alert")).toContainText("70,500원 넘음");
  await expect(banner(page)).toContainText("현재가 70,600원");
  await expect(line(page)).toHaveAttribute("data-state", "lit");
  await expect(bell(page)).toHaveAccessibleName("알림, 안 본 알림 1개");

  await banner(page).getByRole("button", { name: "확인", exact: true }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
  await expect(bell(page)).toHaveAccessibleName("알림");

  await trade(scenario, 3, BASE + 300);
  await trade(scenario, 4, BASE + 700);
  await expect(banner(page)).toHaveCount(0);
});

test("시장 화면에서 새로 열어도 걸어 둔 가격 알림이 울린다", async ({ page, scenario }) => {
  await openChart(page);
  await addAlert(page, BASE + 500);
  await expect(line(page)).toHaveAttribute("data-state", "waiting");
  scenario.live.messages.length = 0;
  await page.goto("/");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await trade(scenario, 1, BASE + 400);
  await trade(scenario, 2, BASE + 600);
  await expect(banner(page).getByRole("alert")).toContainText("70,500원 넘음");
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("선을 끌면 가격이 바뀌고, 새로 고쳐도 남고, 선에서 지운다", async ({ page }) => {
  await openChart(page);
  await addAlert(page, BASE + 500);
  await expect(line(page)).toBeVisible();
  const from = await pointOf(page, BASE + 500);
  const to = await pointOf(page, BASE - 300);
  await page.mouse.move(from.x - 80, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 80, (from.y + to.y) / 2);
  await page.mouse.move(from.x - 80, to.y);
  await page.mouse.up();
  await expect(line(page)).toHaveAttribute("data-price", String(BASE - 300));
  await expect(line(page)).toHaveAttribute("data-side", "down");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(line(page)).toHaveAttribute("data-price", String(BASE - 300));
  await line(page).hover({ position: { x: 200, y: 6 } });
  await line(page).getByRole("button", { name: "69,700원 알림 지우기" }).click();
  await expect(line(page)).toHaveCount(0);
});

test("종 팝오버에서 기다리는 알림과 울린 알림을 본다", async ({ page, scenario }) => {
  await openChart(page);
  await addAlert(page, BASE + 500);
  await addAlert(page, BASE - 500);
  await bell(page).click();
  await popover(page).getByRole("tab", { name: "걸어 둔 가격 2", exact: true }).click();
  await expect(popover(page).getByRole("listitem")).toHaveCount(2);
  await trade(scenario, 1, BASE + 500);
  await expect(popover(page).getByRole("tab", { name: "걸어 둔 가격 1", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);

  await bell(page).click();
  await popover(page).getByRole("tab", { name: "받은 알림", exact: true }).click();
  await expect(popover(page).getByRole("listitem")).toContainText("70,500원을 넘었습니다");
  await popover(page).getByRole("tab", { name: "걸어 둔 가격 1", exact: true }).click();
  await popover(page).getByRole("listitem").filter({ hasText: "69,500" }).hover();
  await popover(page).getByRole("button", { name: /69,500원 알림 지우기/ }).click();
  await expect(popover(page).getByRole("listitem")).toHaveCount(0);
});

test("지수 차트의 + 메뉴에는 알림이 없다", async ({ page }) => {
  await page.goto("/chart?symbol=IDX:001");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const { x, y } = await pointOf(page, BASE + 500);
  await page.mouse.move(x - 5, y);
  await page.mouse.move(x, y);
  await cell(page).getByTestId("chart-price-plus").click();
  const menu = page.getByRole("menu", { name: "이 가격 메뉴", exact: true });
  await expect(menu.getByRole("menuitem", { name: "이 가격에 수평선" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^알림/ })).toHaveCount(0);
});
