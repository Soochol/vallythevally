import type { BrowserContext, Page } from "@playwright/test";
import type { MeasureBuffer } from "../src/feed/enginePort";
import {
  BUDGETS,
  dedupeFirstObservations,
  extractMarketSegments,
  isBaselineValid,
  latenciesOf,
  type SegmentSummary,
  summarizeOrderEntries,
  summarizeSeries,
} from "../src/feed/direct/measureStats";
import { ACK_OK, bookFrame, type SyntheticKiwoom, type SyntheticSocket } from "./fixtures/kiwoom-direct/synthetic";
import { BROKER_BROWSER_ARGS, CODE, hubStreams, kstMs, marketLayout, postToEngine, registeredSymbols, showDirectMeta, storeVaultKey, test, timedTrade } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE, KEY_TWO, ownerOf } from "./fixtures/vault-engine";
import { activateWindow, cell, expect } from "./harness";
import { BASE, openOrderWindow, win } from "./order-window";
import { openSystemSettings } from "./system-menu";

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const IDLE_COUNT = Number(process.env.VALLY_MEASURE_IDLE_COUNT ?? 100);
const EVEN_COUNT = Number(process.env.VALLY_MEASURE_EVEN_COUNT ?? 100);
const BURST_COUNT = Number(process.env.VALLY_MEASURE_BURST_COUNT ?? 100);
const ORDER_COUNT = Number(process.env.VALLY_MEASURE_ORDER_COUNT ?? 200);
const ORDER_PACE_MS = Number(process.env.VALLY_MEASURE_ORDER_PACE_MS ?? 220);
const BASELINE_COUNT = Number(process.env.VALLY_MEASURE_BASELINE_COUNT ?? 100);
const FILLERS_199 = Array.from({ length: 199 }, (_, index) => String(100_100 + index));
const ALL_200 = [CODE, ...FILLERS_199] as const;
const BIG_POWER = JSON.stringify({ aplc_rt: "100.00", min_ord_alow_amt: "100000000", min_ord_alowq: "1000", entr: "100000000", uncla: "0", return_code: 0, return_msg: "정상" });
const TRADE_PRICE_BASE = 50_000;
const BOOK_BASE = 1_000;
const ACCOUNT_TWO = "5000000200";
const BOOK_KEY = `book|combined|${CODE}`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const epochNow = (): number => performance.timeOrigin + performance.now();

const bookMarker = (code: string, marker: number): string => {
  const frame = JSON.parse(bookFrame(code, 70_000)) as { data: { values: Record<string, string> }[] };
  frame.data[0]!.values["121"] = String(marker);
  return JSON.stringify(frame);
};

async function showMeasureMeta(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const add = () => {
      if (!document.head) return false;
      if (document.querySelector('meta[name="tikk-measure"]')) return true;
      const meta = document.createElement("meta");
      meta.name = "tikk-measure";
      meta.content = "on";
      document.head.append(meta);
      return true;
    };
    if (!add()) {
      const observer = new MutationObserver(() => {
        if (add()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  });
}

interface Watch {
  readonly name: string;
  readonly selector: string;
  readonly attribute?: string;
  readonly base: number;
}

async function watch(page: Page, watches: readonly Watch[]): Promise<void> {
  await page.evaluate((targets) => {
    const previous = (window as unknown as { __measureObservers?: MutationObserver[] }).__measureObservers ?? [];
    for (const observer of previous) observer.disconnect();
    const observers: MutationObserver[] = [];
    const store: Record<string, [number, number][]> = {};
    const domStore: Record<string, [number, number][]> = {};
    (window as unknown as { measured: Record<string, [number, number][]>; measuredDom: Record<string, [number, number][]>; __measureObservers: MutationObserver[] }).measured = store;
    (window as unknown as { measuredDom: Record<string, [number, number][]> }).measuredDom = domStore;
    (window as unknown as { __measureObservers: MutationObserver[] }).__measureObservers = observers;
    for (const target of targets) {
      store[target.name] = [];
      domStore[target.name] = [];
      const seen = new Set<number>();
      const element = document.querySelector(target.selector);
      if (!element) throw new Error(`관찰할 요소가 없습니다: ${target.selector}`);
      const read = (): number => Number((target.attribute ? element.getAttribute(target.attribute) : element.textContent)?.replace(/[^0-9]/g, "") ?? "NaN") - target.base;
      const observer = new MutationObserver(() => {
        const value = read();
        if (!Number.isFinite(value) || value <= 0 || seen.has(value)) return;
        seen.add(value);
        const domAt = performance.timeOrigin + performance.now();
        domStore[target.name]!.push([value, domAt]);
        requestAnimationFrame(() => store[target.name]!.push([value, performance.timeOrigin + performance.now()]));
      });
      observer.observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
      observers.push(observer);
    }
  }, watches);
}

const observed = (page: Page, name: string): Promise<[number, number][]> => page.evaluate((key) => (window as unknown as { measured: Record<string, [number, number][]> }).measured[key]!, name);
const observedDom = (page: Page, name: string): Promise<[number, number][]> => page.evaluate((key) => (window as unknown as { measuredDom: Record<string, [number, number][]> }).measuredDom[key]!, name);

const drainMeasureMarket = (page: Page): Promise<MeasureBuffer["market"]> =>
  page.evaluate(() => {
    const buffer = (window as unknown as { __tikkMeasure?: MeasureBuffer }).__tikkMeasure;
    if (!buffer) return [];
    return buffer.market.splice(0);
  });

const readMeasureOrders = (page: Page): Promise<MeasureBuffer["orders"]> =>
  page.evaluate(() => (window as unknown as { __tikkMeasure?: MeasureBuffer }).__tikkMeasure?.orders ?? []);

function socketMapOf(kiwoom: SyntheticKiwoom): Map<string, SyntheticSocket> {
  const map = new Map<string, SyntheticSocket>();
  for (const socket of kiwoom.liveSockets()) {
    for (const message of socket.received) {
      if (message.trnm !== "REG") continue;
      for (const entry of (message.data as { item: string[] }[]) ?? []) {
        for (const item of entry.item) {
          if (item === "") continue;
          map.set(item.replace("_AL", ""), socket);
        }
      }
    }
  }
  return map;
}

function logSegments(label: string, segments: SegmentSummary, domSegments: SegmentSummary, codeBudgetMs: number): void {
  const codeOk = segments.t1ToT5.p99 <= codeBudgetMs;
  const paintOk = segments.t1ToT6.p99 <= BUDGETS.paintMs;
  console.log(`MEASURE_SEGMENTS ${JSON.stringify({ label, codeBudgetMs, codeOk, paintOk, t1ToDom: domSegments.t1ToT6, t5ToDom: domSegments.t5ToT6, ...segments })}`);
}

async function openDirectTwoKeys(page: Page, context: BrowserContext, scenario: Parameters<typeof marketLayout>[0], kiwoom: SyntheticKiwoom): Promise<void> {
  await showDirectMeta(context);
  await showMeasureMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT, [KEY_TWO.appKey]: ACCOUNT_TWO };
  marketLayout(scenario, { chart: { symbol: CODE, period: "1m" }, bars: { history: 5, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await storeVaultKey(page, KEY_TWO);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length, { timeout: 20_000 }).toBe(2);
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await postToEngine(page, { type: "command", command: { type: "want_symbols", symbols: [...ALL_200] } });
  await expect.poll(() => registeredSymbols(kiwoom).size, { timeout: 20_000 }).toBeGreaterThanOrEqual(200);
  await sleep(200);
  await drainMeasureMarket(page);
}

test("측정 기준선: 빈 페이지에서 DOM 값 하나를 바꿔 그리기까지 @measure", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setContent('<div id="measure-probe">0</div>');
  const latencies = await page.evaluate(
    (count) =>
      new Promise<number[]>((resolve) => {
        const probe = document.getElementById("measure-probe")!;
        const sent = new Map<number, number>();
        const seen = new Set<number>();
        const out: number[] = [];
        const observer = new MutationObserver(() => {
          const value = Number(probe.textContent);
          if (!Number.isFinite(value) || value <= 0 || seen.has(value)) return;
          seen.add(value);
          requestAnimationFrame(() => {
            const at = performance.timeOrigin + performance.now();
            const start = sent.get(value);
            if (start !== undefined && at >= start) out.push(at - start);
            if (out.length === count) {
              observer.disconnect();
              resolve(out);
            }
          });
        });
        observer.observe(probe, { childList: true, characterData: true, subtree: true });
        let tick = 0;
        const step = () => {
          tick += 1;
          sent.set(tick, performance.timeOrigin + performance.now());
          probe.textContent = String(tick);
          if (tick < count) setTimeout(step, 40);
        };
        setTimeout(step, 40);
      }),
    BASELINE_COUNT,
  );
  expect(latencies).toHaveLength(BASELINE_COUNT);
  const stats = summarizeSeries(latencies);
  const valid = isBaselineValid(stats.p99);
  console.log(`MEASURE_BASELINE ${JSON.stringify({ ...stats, valid })}`);
  expect(valid).toBe(true);
});

test("측정 표시가 없으면 __tikkMeasure 버퍼를 만들지 않는다 @measure", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  marketLayout(scenario, { chart: { symbol: CODE, period: "1m" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length, { timeout: 20_000 }).toBe(1);
  expect(await page.evaluate(() => "__tikkMeasure" in window)).toBe(false);
});

test("직결 시세 구간 분해: 한 종목 한가함 @measure", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  await showMeasureMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  marketLayout(scenario, { chart: { symbol: CODE, period: "1m" }, bars: { history: 5, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length, { timeout: 20_000 }).toBe(1);

  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE), { timeout: 15_000 }).toBe(true);
  await sleep(200);
  await drainMeasureMarket(page);

  await watch(page, [
    { name: "book", selector: '[data-testid="book-total-ask"]', base: BOOK_BASE },
    { name: "minute", selector: "[data-bar-count]", attribute: "data-last-volume", base: 1_000 },
  ]);
  const socket = socketMapOf(kiwoom).get(CODE) ?? ownerOf(kiwoom, KEY_ONE.appKey);
  const books = new Set<number>();
  const trades = new Set<number>();
  const origin = performance.now();
  for (let index = 1; index <= IDLE_COUNT; index += 1) {
    const waitBook = origin + (index - 1) * 60 - performance.now();
    if (waitBook > 0) await sleep(waitBook);
    books.add(index);
    socket.send(bookMarker(CODE, BOOK_BASE + index));
    const waitTrade = origin + (index - 1) * 60 + 30 - performance.now();
    if (waitTrade > 0) await sleep(waitTrade);
    trades.add(index);
    socket.send(timedTrade(CODE, TRADE_PRICE_BASE + index, "09:30:30", 1));
  }
  await sleep(400);
  const entries = await drainMeasureMarket(page);
  const bookSeg = extractMarketSegments(entries, dedupeFirstObservations(await observed(page, "book")), "book", CODE, BOOK_BASE, books);
  const bookDomSeg = extractMarketSegments(entries, dedupeFirstObservations(await observedDom(page, "book")), "book", CODE, BOOK_BASE, books);
  const minSeg = extractMarketSegments(entries, dedupeFirstObservations(await observed(page, "minute")), "trades", CODE, TRADE_PRICE_BASE, trades);
  const minDomSeg = extractMarketSegments(entries, dedupeFirstObservations(await observedDom(page, "minute")), "trades", CODE, TRADE_PRICE_BASE, trades);
  logSegments("한가함 호가 → 호가 창", bookSeg, bookDomSeg, BUDGETS.idleCodeMs);
  logSegments("한가함 체결 → 진행 중 분봉", minSeg, minDomSeg, BUDGETS.idleCodeMs);
  expect(bookSeg.t1ToT5.samples).toBe(IDLE_COUNT);
  expect(bookSeg.t1ToT6.samples).toBe(IDLE_COUNT);
  expect(minSeg.t1ToT5.samples).toBe(IDLE_COUNT);
  expect(minSeg.t1ToT6.samples).toBe(IDLE_COUNT);
});

test("직결 시세 구간 분해: 200종목 체결·호가 고르게 @measure", async ({ page, context, scenario, kiwoom }) => {
  await openDirectTwoKeys(page, context, scenario, kiwoom);
  const bySymbol = socketMapOf(kiwoom);
  const codeSocket = bySymbol.get(CODE)!;
  const fallbackSocket = ownerOf(kiwoom, KEY_ONE.appKey);
  await watch(page, [
    { name: "book", selector: '[data-testid="book-total-ask"]', base: BOOK_BASE },
    { name: "minute", selector: "[data-bar-count]", attribute: "data-last-volume", base: 1_000 },
  ]);
  const books = new Set<number>();
  const trades = new Set<number>();
  let bookSeq = 0;
  let tradeSeq = 0;
  const origin = performance.now();
  for (let tick = 0; tick < EVEN_COUNT * 12; tick += 1) {
    const wait = origin + tick * 5 - performance.now();
    if (wait > 0) await sleep(wait);
    const slot = tick % 12;
    if (slot === 0) {
      tradeSeq += 1;
      trades.add(tradeSeq);
      codeSocket.send(timedTrade(CODE, TRADE_PRICE_BASE + tradeSeq, "09:30:30", 1));
    } else if (slot === 6) {
      bookSeq += 1;
      books.add(bookSeq);
      codeSocket.send(bookMarker(CODE, BOOK_BASE + bookSeq));
    } else {
      const symbol = FILLERS_199[tick % FILLERS_199.length]!;
      (bySymbol.get(symbol) ?? fallbackSocket).send(tick % 2 === 0 ? bookFrame(symbol, 50_000) : timedTrade(symbol, 50_000, "09:30:30", 1));
    }
  }
  await sleep(500);
  const entries = await drainMeasureMarket(page);
  const bookSeg = extractMarketSegments(entries, dedupeFirstObservations(await observed(page, "book")), "book", CODE, BOOK_BASE, books);
  const bookDomSeg = extractMarketSegments(entries, dedupeFirstObservations(await observedDom(page, "book")), "book", CODE, BOOK_BASE, books);
  const minSeg = extractMarketSegments(entries, dedupeFirstObservations(await observed(page, "minute")), "trades", CODE, TRADE_PRICE_BASE, trades);
  const minDomSeg = extractMarketSegments(entries, dedupeFirstObservations(await observedDom(page, "minute")), "trades", CODE, TRADE_PRICE_BASE, trades);
  logSegments("200종목 고르게 호가 → 호가 창", bookSeg, bookDomSeg, BUDGETS.loadedCodeMs);
  logSegments("200종목 고르게 체결 → 진행 중 분봉", minSeg, minDomSeg, BUDGETS.loadedCodeMs);
  expect(bookSeg.t1ToT5.samples).toBe(EVEN_COUNT);
  expect(bookSeg.t1ToT6.samples).toBe(EVEN_COUNT);
  expect(minSeg.t1ToT5.samples).toBe(EVEN_COUNT);
  expect(minSeg.t1ToT6.samples).toBe(EVEN_COUNT);
});

test("직결 시세 구간 분해: 장 시작 몰림 @measure", async ({ page, context, scenario, kiwoom }) => {
  await openDirectTwoKeys(page, context, scenario, kiwoom);
  const bySymbol = socketMapOf(kiwoom);
  const codeSocket = bySymbol.get(CODE)!;
  const fallbackSocket = ownerOf(kiwoom, KEY_ONE.appKey);
  await watch(page, [
    { name: "book", selector: '[data-testid="book-total-ask"]', base: BOOK_BASE },
    { name: "minute", selector: "[data-bar-count]", attribute: "data-last-volume", base: 1_000 },
  ]);
  const books = new Set<number>();
  const trades = new Set<number>();
  const origin = performance.now();
  for (let wave = 1; wave <= BURST_COUNT; wave += 1) {
    const wait = origin + (wave - 1) * 60 - performance.now();
    if (wait > 0) await sleep(wait);
    for (let j = 0; j < 10; j += 1) {
      const symbol = FILLERS_199[(wave * 10 + j) % FILLERS_199.length]!;
      (bySymbol.get(symbol) ?? fallbackSocket).send(j % 2 === 0 ? bookFrame(symbol, 50_000) : timedTrade(symbol, 50_000, "09:30:30", 1));
    }
    books.add(wave);
    codeSocket.send(bookMarker(CODE, BOOK_BASE + wave));
    trades.add(wave);
    codeSocket.send(timedTrade(CODE, TRADE_PRICE_BASE + wave, "09:30:30", 1));
  }
  await sleep(500);
  const entries = await drainMeasureMarket(page);
  const bookSeg = extractMarketSegments(entries, dedupeFirstObservations(await observed(page, "book")), "book", CODE, BOOK_BASE, books);
  const bookDomSeg = extractMarketSegments(entries, dedupeFirstObservations(await observedDom(page, "book")), "book", CODE, BOOK_BASE, books);
  const minSeg = extractMarketSegments(entries, dedupeFirstObservations(await observed(page, "minute")), "trades", CODE, TRADE_PRICE_BASE, trades);
  const minDomSeg = extractMarketSegments(entries, dedupeFirstObservations(await observedDom(page, "minute")), "trades", CODE, TRADE_PRICE_BASE, trades);
  logSegments("장 시작 몰림 호가 → 호가 창", bookSeg, bookDomSeg, BUDGETS.loadedCodeMs);
  logSegments("장 시작 몰림 체결 → 진행 중 분봉", minSeg, minDomSeg, BUDGETS.loadedCodeMs);
  expect(bookSeg.t1ToT5.samples).toBe(BURST_COUNT);
  expect(bookSeg.t1ToT6.samples).toBe(BURST_COUNT);
  expect(minSeg.t1ToT5.samples).toBe(BURST_COUNT);
  expect(minSeg.t1ToT6.samples).toBe(BURST_COUNT);
});

test("주문 200건 이상 분해 측정: 감사·보냄 시작 표시 왕복과 내부 경로 분리 @measure", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  await showMeasureMeta(context);
  let ackSeq = 0;
  kiwoom.apiAnswer = (request) => {
    if (request.apiId === "kt10000") return { body: ACK_OK(String(1_000_000 + ++ackSeq)) };
    if (request.apiId === "kt00011") return { body: BIG_POWER };
    return undefined;
  };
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

  await page.evaluate(
    async ({ base, count, paceMs }) => {
      const buffer = (window as unknown as { __tikkMeasure?: MeasureBuffer }).__tikkMeasure;
      if (!buffer) throw new Error("__tikkMeasure missing");
      const origin = performance.now();
      for (let index = 0; index < count; index += 1) {
        const wait = origin + index * paceMs - performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        const price = base - 100 * (1 + (index % 5));
        const target = document.querySelector(`[data-order-cell][data-side="buy"][data-price="${price}"]`);
        if (!target) throw new Error(`주문 칸 없음: ${price}`);
        const want = buffer.orders.length + 1;
        target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
        const deadline = performance.now() + 10_000;
        while (buffer.orders.length < want) {
          if (performance.now() > deadline) throw new Error(`주문 ${want} 응답 대기 초과`);
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      }
    },
    { base: BASE, count: ORDER_COUNT, paceMs: ORDER_PACE_MS },
  );
  const orderEntries = await readMeasureOrders(page);
  const summary = summarizeOrderEntries(orderEntries);
  expect(summary.samples).toBe(ORDER_COUNT);
  const ok = summary.clickToSendExAudit.p99 <= BUDGETS.orderExAuditMs;
  const withAuditOk = summary.clickToSend.p50 <= BUDGETS.orderWithAuditP50Ms && summary.clickToSend.p99 <= BUDGETS.orderWithAuditP99Ms;
  console.log(`MEASURE_ORDERS ${JSON.stringify({ ok, withAuditOk, budgetMs: BUDGETS.orderExAuditMs, withAuditBudgetMs: { p50: BUDGETS.orderWithAuditP50Ms, p99: BUDGETS.orderWithAuditP99Ms }, ...summary })}`);
});

test("허브 경로의 호가가 화면에 반영되는 시간(비교) @measure", async ({ page, scenario, hub }) => {
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(true);
  hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 1 }], bids: [{ price: 71_400, quantity: 1 }], totalAskQuantity: 1_000, totalBidQuantity: 1, expected: null } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");
  await watch(page, [{ name: "book", selector: '[data-testid="book-total-ask"]', base: BOOK_BASE }]);
  const sent = new Map<number, number>();
  const origin = performance.now();
  for (let tick = 1; tick <= IDLE_COUNT; tick += 1) {
    const wait = origin + tick * 40 - performance.now();
    if (wait > 0) await sleep(wait);
    sent.set(tick, epochNow());
    hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 1 }], bids: [{ price: 71_400, quantity: 1 }], totalAskQuantity: BOOK_BASE + tick, totalBidQuantity: 1, expected: null } });
  }
  await sleep(400);
  const latencies = latenciesOf(await observed(page, "book"), sent);
  expect(latencies).toHaveLength(IDLE_COUNT);
  console.log(`MEASURE_HUB ${JSON.stringify(summarizeSeries(latencies))}`);
});
