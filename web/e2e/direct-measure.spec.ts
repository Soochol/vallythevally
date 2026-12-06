import type { Page } from "@playwright/test";
import { bookFrame, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { BROKER_BROWSER_ARGS, CODE, hubStreams, kstMs, marketLayout, showDirectMeta, storeVaultKey, test, timedTrade } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE, ownerOf } from "./fixtures/vault-engine";
import { activateWindow, cell, expect } from "./harness";
import { BASE, cellAt, openOrderWindow, status, win } from "./order-window";
import { openSystemSettings } from "./system-menu";
import { ACK_OK } from "./fixtures/kiwoom-direct/synthetic";

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const FRAME_INTERVAL_MS = 5;
const PHASE_MS = Number(process.env.VALLY_MEASURE_PHASE_MS ?? 15_000);
const FILLERS = Array.from({ length: 19 }, (_, index) => String(100_100 + index));
const BIG_POWER = JSON.stringify({ aplc_rt: "100.00", min_ord_alow_amt: "100000000", min_ord_alowq: "1000", entr: "100000000", uncla: "0", return_code: 0, return_msg: "정상" });
const TRADE_PRICE_BASE = 50_000;
const BOOK_KEY = `book|combined|${CODE}`;

interface Row {
  readonly path: string;
  readonly samples: number;
  readonly p50: number;
  readonly p99: number;
}

const rows: Row[] = [];

const percentile = (sorted: readonly number[], fraction: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? Number.NaN;

function summarize(path: string, latencies: readonly number[]): Row {
  const sorted = [...latencies].sort((a, b) => a - b);
  const row = { path, samples: sorted.length, p50: percentile(sorted, 0.5), p99: percentile(sorted, 0.99) };
  rows.push(row);
  console.log(`MEASURE_ROW ${JSON.stringify(row)}`);
  return row;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const epochNow = (): number => performance.timeOrigin + performance.now();

const bookMarker = (code: string, marker: number): string => {
  const frame = JSON.parse(bookFrame(code, 70_000)) as { data: { values: Record<string, string> }[] };
  frame.data[0]!.values["121"] = String(marker);
  return JSON.stringify(frame);
};

const fillerFrame = (index: number): string => (index % 2 === 0 ? bookFrame(FILLERS[index % FILLERS.length]!, 50_000) : timedTrade(FILLERS[index % FILLERS.length]!, 50_000, "09:30:30", 1));

interface Watch {
  readonly name: string;
  readonly selector: string;
  readonly attribute?: string;
  readonly newestRowPrice?: boolean;
  readonly base: number;
}

async function watch(page: Page, watches: readonly Watch[]): Promise<void> {
  await page.evaluate((targets) => {
    const store: Record<string, [number, number][]> = {};
    (window as unknown as { measured: Record<string, [number, number][]> }).measured = store;
    for (const target of targets) {
      store[target.name] = [];
      const element = document.querySelector(target.selector);
      if (!element) throw new Error(`관찰할 요소가 없습니다: ${target.selector}`);
      const newest = (): number => Math.max(0, ...Array.from(element.querySelectorAll('[data-testid="trade-row"]')).map((row) => Number(row.getAttribute("data-price"))));
      const read = (): number => (target.newestRowPrice ? newest() : Number((target.attribute ? element.getAttribute(target.attribute) : element.textContent)?.replace(/[^0-9]/g, "") ?? "NaN")) - target.base;
      new MutationObserver(() => {
        const value = read();
        requestAnimationFrame(() => store[target.name]!.push([value, performance.timeOrigin + performance.now()]));
      }).observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
    }
  }, watches);
}

const observed = (page: Page, name: string): Promise<[number, number][]> => page.evaluate((key) => (window as unknown as { measured: Record<string, [number, number][]> }).measured[key]!, name);

function latenciesOf(seen: readonly [number, number][], sentAt: ReadonlyMap<number, number>): number[] {
  const out: number[] = [];
  for (const [marker, at] of seen) {
    const sent = sentAt.get(marker);
    if (sent !== undefined && at >= sent) out.push(at - sent);
  }
  return out;
}

async function stream(kiwoom: SyntheticKiwoom, durationMs: number, trades: Map<number, number>, books: Map<number, number>, start: { trade: number; book: number }): Promise<void> {
  const socket = ownerOf(kiwoom, KEY_ONE.appKey);
  const origin = performance.now();
  for (let tick = 0; tick * FRAME_INTERVAL_MS < durationMs; tick += 1) {
    const wait = origin + tick * FRAME_INTERVAL_MS - performance.now();
    if (wait > 0) await sleep(wait);
    const slot = tick % 8;
    if (slot === 0) {
      start.trade += 1;
      trades.set(start.trade, epochNow());
      socket.send(timedTrade(CODE, TRADE_PRICE_BASE + start.trade, "09:30:30", 1));
    } else if (slot === 4) {
      start.book += 1;
      books.set(start.book, epochNow());
      socket.send(bookMarker(CODE, 1_000 + start.book));
    } else {
      socket.send(fillerFrame(tick));
    }
  }
  await sleep(500);
}

test("직결 사건이 호가·체결·진행 중 분봉 화면에 반영되는 시간 @measure", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "1m" }, bars: { history: 5, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length, { timeout: 30_000 }).toBe(1);
  void kstMs;

  const trades = new Map<number, number>();
  const books = new Map<number, number>();
  const counters = { trade: 0, book: 0 };

  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await watch(page, [
    { name: "book", selector: '[data-testid="book-total-ask"]', base: 1_000 },
    { name: "minute", selector: "[data-bar-count]", attribute: "data-last-volume", base: 1_000 },
  ]);
  await stream(kiwoom, PHASE_MS, trades, books, counters);
  summarize("호가 → 호가 창", latenciesOf(await observed(page, "book"), books));
  summarize("체결 → 진행 중 분봉", latenciesOf(await observed(page, "minute"), trades));

  const before = counters.trade;
  await activateWindow(page, "체결");
  await expect(page.getByTestId("trades-window")).toBeVisible();
  await watch(page, [{ name: "trades", selector: '[data-testid="trade-tape"]', newestRowPrice: true, base: TRADE_PRICE_BASE }]);
  const phaseTrades = new Map<number, number>();
  const counterTwo = { trade: before, book: counters.book };
  await stream(kiwoom, PHASE_MS, phaseTrades, new Map(), counterTwo);
  summarize("체결 → 체결 창", latenciesOf(await observed(page, "trades"), phaseTrades));
  expect(rows.every((row) => row.samples > 0)).toBe(true);
});

test("허브 경로의 호가가 화면에 반영되는 시간 @measure", async ({ page, scenario, hub }) => {
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(true);
  hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 1 }], bids: [{ price: 71_400, quantity: 1 }], totalAskQuantity: 1_000, totalBidQuantity: 1, expected: null } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");
  await watch(page, [{ name: "book", selector: '[data-testid="book-total-ask"]', base: 1_000 }]);
  const sent = new Map<number, number>();
  const origin = performance.now();
  for (let tick = 1; tick * 40 < PHASE_MS; tick += 1) {
    const wait = origin + tick * 40 - performance.now();
    if (wait > 0) await sleep(wait);
    sent.set(tick, epochNow());
    hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 1 }], bids: [{ price: 71_400, quantity: 1 }], totalAskQuantity: 1_000 + tick, totalBidQuantity: 1, expected: null } });
  }
  await sleep(500);
  summarize("허브 호가 → 호가 창(키 없는 사용자)", latenciesOf(await observed(page, "book"), sent));
});

test("주문 단추를 누른 때부터 접수가 보이기까지 @measure", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  kiwoom.apiAnswer = (request) => (request.apiId === "kt10000" ? { body: ACK_OK("0000999") } : request.apiId === "kt00011" ? { body: BIG_POWER } : undefined);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tab = dialog.getByRole("tab", { name: /^증권사 · 계좌/ });
  await expect(tab.or(page.getByTestId("key-connect")).first()).toBeVisible();
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  const panel = page.getByTestId("gateway-orders");
  await expect(panel).toContainText(`****-**${ACCOUNT.slice(-2)}`);
  await panel.getByRole("textbox").fill(ACCOUNT.slice(-2));
  await panel.getByRole("button", { name: "주문 켜기" }).click();
  await expect(panel.getByTestId("gateway-orders-state")).toContainText("주문 사용 켜짐");
  await page.keyboard.press("Escape");
  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();

  await page.evaluate(() => {
    const clicks: Record<string, number> = {};
    const acks: number[] = [];
    (window as unknown as { orderMeasure: { acks: number[] } }).orderMeasure = { acks };
    document.addEventListener("dblclick", (event) => {
      const price = (event.target as Element).closest("[data-order-cell]")?.getAttribute("data-price");
      if (price) clicks[price] = performance.now();
    }, true);
    const element = document.querySelector('[data-testid="order-window"]')!;
    new MutationObserver(() => {
      const matched = /접수 · 매수 10 · ([0-9,]+)원/.exec(element.querySelector('[data-testid="order-status"]')?.textContent ?? "");
      const price = matched?.[1]?.replace(/,/g, "");
      if (!price || clicks[price] === undefined) return;
      const started = clicks[price]!;
      delete clicks[price];
      requestAnimationFrame(() => acks.push(performance.now() - started));
    }).observe(element, { subtree: true, childList: true, characterData: true });
  });
  for (let index = 0; index < 9; index += 1) {
    const price = BASE - 100 * (index + 1);
    await cellAt(page, "buy", price).dblclick();
    await expect(status(page)).toContainText(`접수 · 매수 10 · ${price.toLocaleString("en-US")}원`);
    await expect.poll(() => page.evaluate(() => (window as unknown as { orderMeasure: { acks: number[] } }).orderMeasure.acks.length)).toBe(index + 1);
  }
  const acks = await page.evaluate(() => (window as unknown as { orderMeasure: { acks: number[] } }).orderMeasure.acks);
  summarize("주문 단추 → 접수 표시", acks);
});

test("측정 기준선: 화면 밖 전달 없이 DOM 값 바꾸기를 같은 방식으로 재는 시간 @measure", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.id = "measure-probe";
    probe.textContent = "0";
    document.body.append(probe);
  });
  await watch(page, [{ name: "probe", selector: "#measure-probe", base: 0 }]);
  const sent = new Map<number, number>();
  const origin = performance.now();
  for (let tick = 1; tick * 40 < PHASE_MS; tick += 1) {
    const wait = origin + tick * 40 - performance.now();
    if (wait > 0) await sleep(wait);
    sent.set(tick, epochNow());
    await page.evaluate((value) => {
      document.getElementById("measure-probe")!.textContent = String(value);
    }, tick);
  }
  await sleep(500);
  summarize("기준선(Node → 페이지 DOM 값 바꾸기, 전달 경로 없음)", latenciesOf(await observed(page, "probe"), sent));
});
