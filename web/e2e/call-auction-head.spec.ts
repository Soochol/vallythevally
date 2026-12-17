import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY, type Density } from "../src/persist/density";
import { chartReplayToggle, seedBookReplay } from "./book-replay-seed";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, ordersOn, pinQuote, SETTINGS, snapshot, test, tradingApi } from "./order-window";

function liveBook(base: number, t: number, expected: { price: number; qty: number } | null): FeedBook {
  return {
    t,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), qty: 50 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, qty: 60 + i * 10 })),
    totalAskQty: 950,
    totalBidQty: 1050,
    expected,
  };
}

function singlePriceBook(base: number, t: number, expected: { price: number; qty: number } | null): FeedBook {
  return {
    t,
    asks: Array.from({ length: 3 }, (_, i) => ({ price: base + 100 * (i + 1), qty: 120 + i * 30 })),
    bids: Array.from({ length: 3 }, (_, i) => ({ price: base - 100 * i, qty: 150 + i * 30 })),
    totalAskQty: 450,
    totalBidQty: 540,
    expected,
  };
}

async function openOrderAndBook(page: Page, scenario: Scenario, extra?: { replay?: boolean }): Promise<void> {
  ordersOn(scenario);
  tradingApi(scenario);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 },
  });
  if (extra?.replay) {
    const midnight = Date.parse("2026-11-18T00:00:00+09:00") / 1000;
    const at = (h: number, m: number) => midnight + h * 3600 + m * 60;
    const bars: Bar[] = Array.from({ length: 10 }, (_, i) => ({
      t: at(8, 30 + i * 5),
      o: BASE,
      h: BASE + 200,
      l: BASE - 200,
      c: BASE + 100,
      v: 1_000,
    }));
    const day: BookReplayDay = {
      symbol: CODE,
      date: "20261118",
      coverage: "collected",
      previousClose: BASE,
      covered: [[530, 540]],
      books: [],
      trades: [],
    };
    scenario.reply((url) => url.pathname === "/api/bars", {
      body: { symbol: CODE, venue: "combined", period: "5m", bars, current: null, nextBefore: at(8, 25), seq: null },
    });
    seedBookReplay(scenario, CODE, [day]);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, { body: day });
  }
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: extra?.replay ? "5m" : "D", chartSettings: SETTINGS },
    { id: "order", link: "a", kind: "order", venue: "krx" },
    { id: "book", link: "a", kind: "book" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.34,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.55,
            first: { kind: "group", id: "g2", tabs: ["order"], active: "order" },
            second: { kind: "group", id: "g3", tabs: ["book"], active: "book" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("order-window").getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(page.getByTestId("book-window").getByTestId("price-ladder").locator(".mw-lr").first()).toBeVisible();
}

async function bookSubs(scenario: Scenario): Promise<string[]> {
  let subs: string[] = [];
  await pollSaved(() => {
    subs = scenario.live.messages
      .filter((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE)
      .map((m) => (m.type === "subscribe_feed" ? m.sub : ""))
      .filter((s) => s !== "");
    return subs.length;
  }).toBeGreaterThan(0);
  return [...new Set(subs)];
}

async function tradeSubs(scenario: Scenario): Promise<string[]> {
  let subs: string[] = [];
  await pollSaved(() => {
    subs = scenario.live.messages
      .filter((m) => m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === CODE)
      .map((m) => (m.type === "subscribe_feed" ? m.sub : ""))
      .filter((s) => s !== "");
    return subs.length;
  }).toBeGreaterThan(0);
  return [...new Set(subs)];
}

test.describe("장전 동시호가 전환 점프 0과 전체호가 접근", () => {
  test.use({ clockStart: "20261118084800" });

  test("동시호가 전환 전후로 호가주문창과 10호가창의 사다리 세로 위치와 슬롯 높이가 같고 전체호가 전환이 동작한다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const orderColhead = orderWin.getByTestId("order-colhead");
    const bookColhead = bookWin.getByTestId("book-column-head");
    await expect(orderColhead).toBeVisible();
    await expect(bookColhead).toBeVisible();

    const orderHeadBefore = (await orderColhead.boundingBox())!;
    const bookHeadBefore = (await bookColhead.boundingBox())!;
    const orderLadderBefore = (await orderWin.getByTestId("order-ladder").boundingBox())!;
    const orderRowBefore = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowBefore = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;

    await page.clock.fastForward(155_000);

    const orderAuction = orderWin.getByTestId("order-auction-top");
    const bookAuction = bookWin.getByTestId("order-auction-top");
    await expect(orderAuction).toBeVisible();
    await expect(bookAuction).toBeVisible();
    await expect(orderWin.getByTestId("order-colhead")).toHaveCount(0);
    await expect(bookWin.getByTestId("book-column-head")).toHaveCount(0);

    const subs = await bookSubs(scenario);
    const nowSec = Math.floor((scenario.now + 155_000) / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, nowSec, { price: 71_200, qty: 10_000 }) });
    }
    await expect(orderAuction.getByTestId("order-auction-expected-latest")).toContainText("71,200");

    const orderHeadAfter = (await orderAuction.boundingBox())!;
    const bookHeadAfter = (await bookAuction.boundingBox())!;
    const orderRowAfter = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowAfter = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;

    expect(Math.abs(orderHeadAfter.y - orderHeadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(orderHeadAfter.height - orderHeadBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(orderRowAfter.y - orderRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(orderRowAfter.height - orderRowBefore.height)).toBeLessThanOrEqual(1);

    expect(Math.abs(bookHeadAfter.y - bookHeadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookHeadAfter.height - bookHeadBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookRowAfter.y - bookRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookRowAfter.height - bookRowBefore.height)).toBeLessThanOrEqual(1);

    await expect(orderAuction.locator("button button")).toHaveCount(0);
    await expect(bookAuction.locator("button button")).toHaveCount(0);

    const mainBtn = orderAuction.locator("button.od-xhead-main");
    await expect(mainBtn).toHaveAttribute("aria-haspopup", "dialog");
    await expect(mainBtn).toHaveAttribute("aria-expanded", "false");
    const label = (await mainBtn.getAttribute("aria-label")) ?? "";
    expect(label).toContain("장전 동시호가 · KRX");
    expect(label).toContain("남은 시간");
    expect(label).toContain("71,200원");
    expect(label).toContain("%");
    expect(label).toContain("1만주");

    await mainBtn.click();
    await expect(page.getByTestId("order-expected-popover")).toBeVisible();
    await expect(mainBtn).toHaveAttribute("aria-expanded", "true");
    await mainBtn.click();
    await expect(page.getByTestId("order-expected-popover")).toHaveCount(0);

    const explorerInHead = orderAuction.getByTestId("order-explorer");
    await expect(explorerInHead).toHaveAttribute("aria-pressed", "false");
    await expect(explorerInHead).toHaveAttribute("data-short", "전체");
    await explorerInHead.click();

    await expect(orderWin.getByTestId("order-auction-top")).toHaveCount(0);
    await expect(orderWin.getByTestId("order-colhead")).toBeVisible();
    await expect(orderWin.getByTestId("order-colhead").getByTestId("order-explorer")).toHaveAttribute("aria-pressed", "true");
    const orderLadderExploring = (await orderWin.getByTestId("order-ladder").boundingBox())!;
    const colheadExploring = (await orderWin.getByTestId("order-colhead").boundingBox())!;
    expect(Math.abs(orderLadderExploring.y - orderLadderBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(colheadExploring.y - orderHeadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(colheadExploring.height - orderHeadBefore.height)).toBeLessThanOrEqual(1);

    await orderWin.getByTestId("order-colhead").getByTestId("order-explorer").click();
    await expect(orderWin.getByTestId("order-auction-top")).toBeVisible();
    const orderRowReturned = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    expect(Math.abs(orderRowReturned.y - orderRowBefore.y)).toBeLessThanOrEqual(1);
  });
});

test.describe("정규장 VI 발동 점프 0과 함정 접근성", () => {
  test.use({ clockStart: "20261118100000" });

  test("VI 발동 전후로 두 창의 사다리 위치와 슬롯 높이가 같고 함정 경보와 전체호가 전환이 동작한다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const orderHeadBefore = (await orderWin.getByTestId("order-colhead").boundingBox())!;
    const bookHeadBefore = (await bookWin.getByTestId("book-column-head").boundingBox())!;
    const orderLadderBefore = (await orderWin.getByTestId("order-ladder").boundingBox())!;
    const orderRowBefore = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowBefore = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;

    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    const triggeredAt = nowSec - 110;
    scenario.live.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, triggeredAt + 10, { price: 78_000, qty: 600 }) });
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, nowSec, { price: 77_200, qty: 500 }) });
    }

    const orderVi = orderWin.getByTestId("order-vi-top");
    const bookVi = bookWin.getByTestId("order-vi-top");
    await expect(orderVi).toBeVisible();
    await expect(bookVi).toBeVisible();
    await expect(orderWin.getByTestId("order-colhead")).toHaveCount(0);
    await expect(bookWin.getByTestId("book-column-head")).toHaveCount(0);

    const trap = orderVi.getByTestId("order-vi-trap");
    await expect(trap).toBeVisible();
    await expect(trap).toHaveAttribute("role", "alert");
    await expect(trap).toHaveText("막판급락");

    const orderHeadAfter = (await orderVi.boundingBox())!;
    const bookHeadAfter = (await bookVi.boundingBox())!;
    const orderRowAfter = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowAfter = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;

    expect(Math.abs(orderHeadAfter.y - orderHeadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(orderHeadAfter.height - orderHeadBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(orderRowAfter.y - orderRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(orderRowAfter.height - orderRowBefore.height)).toBeLessThanOrEqual(1);

    expect(Math.abs(bookHeadAfter.y - bookHeadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookHeadAfter.height - bookHeadBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookRowAfter.y - bookRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookRowAfter.height - bookRowBefore.height)).toBeLessThanOrEqual(1);

    await expect(orderVi.locator("button button")).toHaveCount(0);
    const mainBtn = orderVi.locator("button.od-xhead-main");
    const label = (await mainBtn.getAttribute("aria-label")) ?? "";
    expect(label).toContain("상승 VI · KRX");
    expect(label).toContain("남은 시간");
    expect(label).toContain("77,200원");
    expect(label).toContain("%");
    expect(label).toContain("500주");
    expect(label).toContain("막판급락");

    await orderVi.getByTestId("order-explorer").click();
    await expect(orderWin.getByTestId("order-vi-top")).toHaveCount(0);
    await expect(orderWin.getByTestId("order-colhead").getByTestId("order-explorer")).toHaveAttribute("aria-pressed", "true");
    const orderLadderExploring = (await orderWin.getByTestId("order-ladder").boundingBox())!;
    expect(Math.abs(orderLadderExploring.y - orderLadderBefore.y)).toBeLessThanOrEqual(1);
  });
});

test.describe("동시호가 중 복기 잠금 우선순위", () => {
  test.use({ clockStart: "20261118085500" });

  test("동시호가 중 복기를 켜면 수량 줄 자리에 잠금 줄만 들어서고 동시호가 줄과 사다리 세로 위치는 유지된다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario, { replay: true });

    const orderWin = page.getByTestId("order-window");
    const auctionTop = orderWin.getByTestId("order-auction-top");
    await expect(auctionTop).toBeVisible();
    const headBefore = (await auctionTop.boundingBox())!;
    const quantityBefore = (await orderWin.getByTestId("order-quantity-row").boundingBox())!;
    const rowBefore = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;

    await chartReplayToggle(page).click();

    const lock = orderWin.getByTestId("order-replay-lock");
    await expect(lock).toBeVisible();
    await expect(orderWin.getByTestId("order-quantity-row")).toHaveCount(0);
    await expect(orderWin.getByTestId("order-replay-auction-chip")).toHaveCount(0);
    await expect(auctionTop).toBeVisible();

    const lockBox = (await lock.boundingBox())!;
    const headAfter = (await auctionTop.boundingBox())!;
    const rowAfter = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    expect(Math.abs(lockBox.y - quantityBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(lockBox.height - quantityBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(headAfter.y - headBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(headAfter.height - headBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(rowAfter.y - rowBefore.y)).toBeLessThanOrEqual(1);

    for (const width of [480, 410, 360, 320, 272]) {
      await page.evaluate((w) => {
        const group = document.querySelector('[data-testid="order-window"]')?.closest<HTMLElement>("[data-canvas-window]");
        if (group) group.style.width = `${w}px`;
      }, width);
      await assertSlotNoOverflowOrOverlap(lock);
    }
  });
});

async function assertSlotNoOverflowOrOverlap(locator: ReturnType<Page["locator"]>): Promise<void> {
  const result = await locator.evaluate((el) => {
    const slotRect = el.getBoundingClientRect();
    const overflow = el.scrollWidth - el.clientWidth;
    const isVisible = (node: Element) => {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const checkSiblings = (parent: Element): string[] => {
      const children = [...parent.children].filter(isVisible);
      const problems: string[] = [];
      for (let i = 0; i < children.length; i++) {
        const a = children[i]!.getBoundingClientRect();
        if (a.right > slotRect.right + 1) {
          problems.push(`child ${children[i]!.className} clips right (${a.right.toFixed(1)} > ${slotRect.right.toFixed(1)})`);
        }
        for (let j = i + 1; j < children.length; j++) {
          const b = children[j]!.getBoundingClientRect();
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 0.5 && overlapY > 0.5) {
            problems.push(`overlap ${children[i]!.className} vs ${children[j]!.className} (${overlapX.toFixed(1)}px)`);
          }
        }
      }
      return problems;
    };
    const problems = [...checkSiblings(el)];
    const main = el.querySelector(".od-xhead-main");
    if (main) {
      if (main.scrollWidth > main.clientWidth + 1) {
        problems.push(`main overflow (${main.scrollWidth} > ${main.clientWidth})`);
      }
      problems.push(...checkSiblings(main));
    }
    return { overflow, problems };
  });
  expect(result.overflow).toBeLessThanOrEqual(0);
  expect(result.problems).toEqual([]);
}

test.describe("좁은 폭 축약 규칙과 다크·화이트 대비", () => {
  test.use({ clockStart: "20261118085800" });

  test("호가주문창과 10호가창은 480·410·360·320·272 폭과 10호가 최소 폭 220px에서 넘침과 겹침이 0이고 다크·화이트 색 대비가 유지된다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const orderAuction = orderWin.getByTestId("order-auction-top");
    const bookAuction = bookWin.getByTestId("order-auction-top");
    await expect(orderAuction).toBeVisible();
    await expect(bookAuction).toBeVisible();

    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, nowSec, { price: 1_234_000, qty: 98_120_000 }) });
    }
    await expect(orderAuction.getByTestId("order-auction-expected-latest")).toContainText("1,234,000");

    for (const width of [480, 410, 360, 320, 272]) {
      await page.evaluate((w) => {
        for (const sel of ['[data-testid="order-window"]', '[data-testid="book-window"]']) {
          const group = document.querySelector(sel)?.closest<HTMLElement>("[data-canvas-window]");
          if (group) group.style.width = `${w}px`;
        }
      }, width);
      await assertSlotNoOverflowOrOverlap(orderAuction);
      await assertSlotNoOverflowOrOverlap(bookAuction);
    }

    await page.evaluate(() => {
      const group = document.querySelector('[data-testid="book-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      if (group) group.style.width = "220px";
    });
    await assertSlotNoOverflowOrOverlap(bookAuction);
    await expect(bookAuction.locator(".od-xbar-rate")).toBeVisible();

    await page.evaluate(() => {
      for (const sel of ['[data-testid="order-window"]', '[data-testid="book-window"]']) {
        const group = document.querySelector(sel)?.closest<HTMLElement>("[data-canvas-window]");
        if (group) group.style.width = "480px";
      }
    });

    const targetLateMs = Date.parse("2026-11-18T08:59:48+09:00");
    await page.clock.pauseAt(targetLateMs);
    await expect(orderAuction.getByTestId("order-auction-countdown")).toHaveAttribute("data-late", "");

    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      const contrast = await orderAuction.evaluate((el) => {
        const parse = (color: string): [number, number, number] => {
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const ctx = canvas.getContext("2d")!;
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const data = ctx.getImageData(0, 0, 1, 1).data;
          return [data[0]!, data[1]!, data[2]!];
        };
        const lum = ([r, g, b]: [number, number, number]) => {
          const f = (v: number) => {
            const x = v / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const ratio = (a: string, b: string) => {
          const la = lum(parse(a));
          const lb = lum(parse(b));
          return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const bg = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
        const badge = getComputedStyle(el.querySelector(".od-xbar-badge")!).color;
        const timer = getComputedStyle(el.querySelector(".od-xbar-timer")!).color;
        const rate = getComputedStyle(el.querySelector(".od-xbar-rate")!).color;
        return {
          badge: ratio(badge, bg),
          timer: ratio(timer, bg),
          rate: ratio(rate, bg),
        };
      });
      expect(contrast.badge, `${theme} badge`).toBeGreaterThanOrEqual(4.5);
      expect(contrast.timer, `${theme} timer`).toBeGreaterThanOrEqual(4.5);
      expect(contrast.rate, `${theme} rate`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

test.describe("VI 함정 좁은 폭 축약", () => {
  test.use({ clockStart: "20261118100000" });

  test("VI 함정 상태에서도 호가주문창과 10호가창이 480·410·360·320·272 폭에서 넘침과 겹침이 0이다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    const triggeredAt = nowSec - 110;
    scenario.live.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, triggeredAt + 10, { price: 78_000, qty: 600 }) });
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, nowSec, { price: 77_200, qty: 500 }) });
    }

    const orderVi = orderWin.getByTestId("order-vi-top");
    const bookVi = bookWin.getByTestId("order-vi-top");
    await expect(orderVi.getByTestId("order-vi-trap")).toBeVisible();
    await expect(bookVi.getByTestId("order-vi-trap")).toBeVisible();

    for (const width of [480, 410, 360, 320, 272]) {
      await page.evaluate((w) => {
        for (const sel of ['[data-testid="order-window"]', '[data-testid="book-window"]']) {
          const group = document.querySelector(sel)?.closest<HTMLElement>("[data-canvas-window]");
          if (group) group.style.width = `${w}px`;
        }
      }, width);
      await assertSlotNoOverflowOrOverlap(orderVi);
      await assertSlotNoOverflowOrOverlap(bookVi);
    }
  });
});

test.describe("단일가 적응형 빈 행 도킹 예상체결 패널", () => {
  test.use({ clockStart: "20261118085500" });

  test("단일가 호가에서 두 창 모두 빈 행 위에 패널이 자동 표시되고 주문 칸 클릭을 막지 않으며 220·272 폭 넘침이 0이다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const orderRowBefore = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowBefore = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;

    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, nowSec - 20, { price: 70_200, qty: 12_000 }) });
    }
    await expect(orderWin.getByTestId("order-auction-expected-latest")).toContainText("70,200");
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, nowSec, { price: 70_300, qty: 24_000 }) });
    }
    await expect(orderWin.getByTestId("order-auction-expected-latest")).toContainText("70,300");

    const orderPanel = orderWin.getByTestId("expected-history-panel");
    const bookPanel = bookWin.getByTestId("expected-history-panel");
    await expect(orderPanel).toBeVisible();
    await expect(bookPanel).toBeVisible();
    await expect(orderPanel).toHaveAttribute("data-mode", "docked");
    await expect(orderPanel).toHaveAttribute("role", "region");
    await expect(orderPanel).toHaveAttribute("aria-live", "off");
    await expect(orderPanel.locator("rect.od-vi-spark-bar")).toHaveCount(2);

    const orderRowAfter = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowAfter = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;
    expect(Math.abs(orderRowAfter.y - orderRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookRowAfter.y - bookRowBefore.y)).toBeLessThanOrEqual(1);

    const panelBox = (await orderPanel.boundingBox())!;
    const firstPricedBox = (await orderWin.getByTestId("order-ladder").locator(".mw-lr:not([data-empty])").first().boundingBox())!;
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(firstPricedBox.y + 1);

    const buyCell = orderWin.locator(`.od-cell[data-order-cell][data-side="buy"][data-price="${BASE}"]`);
    await buyCell.hover();
    await expect(buyCell.getByTestId("order-preview")).toBeVisible();
    await expect(orderPanel).toBeVisible();

    await orderPanel.getByTestId("expected-panel-collapse").click();
    await expect(orderPanel).toHaveCount(0);
    await expect(orderWin.getByTestId("order-auction-sparkline")).toBeVisible();
    await orderWin.getByTestId("order-auction-top").locator("button.od-xhead-main").click();
    await expect(orderPanel).toBeVisible();

    await page.evaluate(() => {
      const orderGroup = document.querySelector('[data-testid="order-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      const bookGroup = document.querySelector('[data-testid="book-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      if (orderGroup) orderGroup.style.width = "272px";
      if (bookGroup) bookGroup.style.width = "220px";
    });
    await assertSlotNoOverflowOrOverlap(orderWin.getByTestId("order-auction-top"));
    await assertSlotNoOverflowOrOverlap(bookWin.getByTestId("order-auction-top"));
    const orderPanelOverflow = await orderPanel.evaluate((el) => el.scrollWidth - el.clientWidth);
    const bookPanelOverflow = await bookPanel.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(orderPanelOverflow).toBeLessThanOrEqual(0);
    expect(bookPanelOverflow).toBeLessThanOrEqual(0);
  });

  test("빈 행이 3개 미만인 연속 호가에서는 머리 스파크로 접히고 비모달 미니 카드가 바깥 주문 칸을 가리지 않는다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, nowSec, { price: 70_400, qty: 18_000 }) });
    }

    await expect(orderWin.getByTestId("expected-history-panel")).toHaveCount(0);
    await expect(orderWin.getByTestId("order-auction-sparkline")).toBeVisible();

    await orderWin.getByTestId("order-auction-top").locator("button.od-xhead-main").click();
    const miniCard = orderWin.getByTestId("order-expected-popover");
    await expect(miniCard).toBeVisible();
    await expect(miniCard).toHaveAttribute("data-mode", "mini");
    await expect(miniCard.locator(".xh-title")).toHaveText("예상체결 추이");

    const buyCell = orderWin.locator(`.od-cell[data-order-cell][data-side="buy"][data-price="${BASE - 600}"]`);
    await buyCell.hover();
    await expect(buyCell.getByTestId("order-preview")).toBeVisible();
    await expect(miniCard).toBeVisible();

    await miniCard.getByTestId("expected-mini-close").click();
    await expect(miniCard).toHaveCount(0);
  });

  test("미니 카드는 공용 틀 안에 제목과 남은 시간이 있고 예상 가격 줄, 차트, 시작·종가·끝 시각 줄 순서로 쌓인다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, nowSec, { price: 70_400, qty: 18_000 }) });
    }
    await orderWin.getByTestId("order-auction-top").locator("button.od-xhead-main").click();
    const miniCard = orderWin.getByTestId("order-expected-popover");
    await expect(miniCard).toBeVisible();

    const shape = await miniCard.evaluate((card) => {
      const box = (selector: string) => {
        const rect = card.querySelector(selector)!.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      };
      const axis = [...card.querySelectorAll<HTMLElement>(".xh-mini-axis > span")].map((span) => ({ text: span.textContent ?? "", left: span.getBoundingClientRect().left, right: span.getBoundingClientRect().right }));
      return {
        title: box(".pop-frame-title"),
        aside: box(".pop-frame-aside"),
        asideText: card.querySelector(".pop-frame-aside")!.textContent ?? "",
        price: box(".xh-mini-price"),
        qty: box(".xh-mini-qty"),
        qtyText: card.querySelector(".xh-mini-qty")!.textContent ?? "",
        chart: box(".xh-chart-svg"),
        axisRow: box(".xh-mini-axis"),
        axis,
        body: box(".pop-frame-body"),
        bodyPadRight: parseFloat(getComputedStyle(card.querySelector(".pop-frame-body")!).paddingRight),
        bodyPadLeft: parseFloat(getComputedStyle(card.querySelector(".pop-frame-body")!).paddingLeft),
      };
    });
    expect(shape.asideText).toMatch(/\d{1,2}:\d{2} 남음$/);
    expect(shape.title.right).toBeLessThanOrEqual(shape.aside.left);
    expect(Math.abs((shape.title.top + shape.title.bottom) / 2 - (shape.aside.top + shape.aside.bottom) / 2)).toBeLessThanOrEqual(4);
    expect(shape.price.bottom).toBeLessThanOrEqual(shape.chart.top);
    expect(shape.chart.bottom).toBeLessThanOrEqual(shape.axisRow.top);
    expect(shape.price.right).toBeLessThanOrEqual(shape.qty.left);
    expect(Math.abs((shape.price.top + shape.price.bottom) / 2 - (shape.qty.top + shape.qty.bottom) / 2)).toBeLessThanOrEqual(6);
    expect(shape.qtyText).toBe("18,000주");
    expect(Math.abs(shape.body.right - shape.bodyPadRight - shape.qty.right)).toBeLessThanOrEqual(1);
    expect(shape.axis).toHaveLength(3);
    expect(shape.axis[1]!.text).toMatch(/^점선 전일 종가 /);
    expect(shape.axis[0]!.text).toMatch(/^\d{2}:\d{2}$/);
    expect(shape.axis[2]!.text).toMatch(/^\d{2}:\d{2}$/);
    expect(shape.axis[0]!.right).toBeLessThanOrEqual(shape.axis[1]!.left);
    expect(shape.axis[1]!.right).toBeLessThanOrEqual(shape.axis[2]!.left);
    expect(Math.abs(shape.axis[0]!.left - shape.body.left - shape.bodyPadLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(shape.axis[2]!.right - shape.body.right + shape.bodyPadRight)).toBeLessThanOrEqual(1);
  });

  test("220px 좁은 10호가창의 206px 미니 카드에 부분 이력 라벨이 떠도 헤더가 넘치지 않고 닫기 버튼을 클릭할 수 있다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const bookWin = page.getByTestId("book-window");
    const subs = await bookSubs(scenario);
    const lateSec = Math.floor(Date.parse("2026-11-18T08:52:45+09:00") / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, lateSec, { price: 70_400, qty: 18_000 }) });
    }

    await page.evaluate(() => {
      const bookGroup = document.querySelector('[data-testid="book-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      if (bookGroup) bookGroup.style.width = "220px";
    });

    await bookWin.getByTestId("order-auction-top").locator("button.od-xhead-main").click();
    const miniCard = bookWin.getByTestId("order-expected-popover");
    await expect(miniCard).toBeVisible();
    await expect(miniCard.getByTestId("expected-coverage")).toContainText("◔ 08:52:45부터");

    const layout = await miniCard.evaluate((card) => {
      const cardRect = card.getBoundingClientRect();
      const top = card.querySelector<HTMLElement>(".pop-frame-head")!;
      const closeBtn = card.querySelector<HTMLElement>('[data-testid="expected-mini-close"]')!;
      const closeRect = closeBtn.getBoundingClientRect();
      return {
        cardWidth: Math.round(cardRect.width),
        topOverflow: top.scrollWidth - top.clientWidth,
        closeRight: closeRect.right,
        cardRight: cardRect.right,
        closeWidth: closeRect.width,
        closeHeight: closeRect.height,
      };
    });
    expect(layout.cardWidth).toBeLessThanOrEqual(210);
    expect(layout.topOverflow).toBeLessThanOrEqual(0);
    expect(layout.closeRight).toBeLessThanOrEqual(layout.cardRight + 0.5);
    expect(layout.closeWidth).toBeGreaterThanOrEqual(16);
    expect(layout.closeHeight).toBeGreaterThanOrEqual(16);

    await miniCard.getByTestId("expected-mini-close").click();
    await expect(miniCard).toHaveCount(0);
  });

  test("도킹 예상체결 차트 SVG는 nano·compact·normal·spacious 밀도에서 가로 축소 없이 패널 폭을 채운다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const subs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    for (const sub of subs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, nowSec - 20, { price: 70_200, qty: 12_000 }) });
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, nowSec, { price: 70_300, qty: 24_000 }) });
    }
    const orderPanel = orderWin.getByTestId("expected-history-panel");
    await expect(orderPanel).toBeVisible();

    for (const density of ["nano", "compact", "normal", "spacious"] as const satisfies readonly Density[]) {
      await page.evaluate(
        ([key, value]) => {
          localStorage.setItem(key, value);
          window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
        },
        [DENSITY_STORAGE_KEY, density] as const,
      );
      await expect(page.locator("html")).toHaveAttribute("data-density", density);
      await expect(orderPanel.locator("svg.xh-chart-svg")).toBeVisible();

      await expect(async () => {
        const svgMetrics = await orderPanel.evaluate((panel) => {
          const body = panel.querySelector<HTMLElement>(".xh-panel-body")!;
          const svg = panel.querySelector<SVGSVGElement>("svg.xh-chart-svg")!;
          const bodyRect = body.getBoundingClientRect();
          const ctm = svg.getScreenCTM()!;
          const vb = svg.viewBox.baseVal;
          const renderedWidth = vb.width * ctm.a;
          return {
            scaleX: ctm.a,
            gapRight: (bodyRect.width - renderedWidth) / 2,
          };
        });
        expect(svgMetrics.scaleX, `${density} svgScaleX`).toBeGreaterThanOrEqual(0.99);
        expect(svgMetrics.gapRight, `${density} svgGapRight`).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 15_000 });
    }
  });
});

test.describe("종료 결과 60초 표시와 결과 칩 접기", () => {
  test.use({ clockStart: "20261118085950" });

  test("동시호가 종료 후 60초 동안 실제 체결가와 마지막 예상가 차이를 머리 자리에 표시하고 이후 칩으로 접는다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const bSubs = await bookSubs(scenario);
    const tSubs = await tradeSubs(scenario);
    const startSec = Math.floor(scenario.now / 1000);

    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, startSec, { price: 71_200, qty: 15_000 }) });
    }
    await expect(orderWin.getByTestId("expected-history-panel")).toBeVisible();
    await expect(orderWin.getByTestId("order-auction-expected-latest")).toContainText("71,200");

    const orderRowBefore = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowBefore = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;

    await page.clock.fastForward(12_000);
    const afterSec = Math.floor((scenario.now + 12_000) / 1000);
    for (const sub of tSubs) {
      scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: afterSec, price: 71_400, qty: 200, venue: null, strength: 105 }] });
    }
    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(71_400, afterSec, null) });
    }

    const orderEnded = orderWin.getByTestId("order-expected-ended");
    const bookEnded = bookWin.getByTestId("order-expected-ended");
    await expect(orderEnded).toBeVisible();
    await expect(bookEnded).toBeVisible();
    await expect(orderWin.getByTestId("order-auction-top")).toHaveCount(0);
    await expect(orderWin.getByTestId("expected-history-panel")).toHaveCount(0);
    await expect(orderEnded.getByTestId("order-expected-outcome")).toContainText("시가");
    await expect(orderEnded.getByTestId("order-expected-outcome")).toContainText("71,400");
    await expect(orderEnded.getByTestId("order-expected-outcome")).toContainText("예상 대비 +200");

    const orderRowEnded = (await orderWin.getByTestId("order-ladder").locator(".mw-lr").first().boundingBox())!;
    const bookRowEnded = (await bookWin.getByTestId("price-ladder").locator(".mw-lr").first().boundingBox())!;
    expect(Math.abs(orderRowEnded.y - orderRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bookRowEnded.y - bookRowBefore.y)).toBeLessThanOrEqual(1);

    await page.evaluate(() => {
      const orderGroup = document.querySelector('[data-testid="order-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      const bookGroup = document.querySelector('[data-testid="book-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      if (orderGroup) orderGroup.style.width = "272px";
      if (bookGroup) bookGroup.style.width = "220px";
    });
    await assertSlotNoOverflowOrOverlap(orderEnded);
    await assertSlotNoOverflowOrOverlap(bookEnded);

    await page.clock.fastForward(61_000);
    await expect(orderEnded).toHaveCount(0);
    await expect(bookEnded).toHaveCount(0);

    const orderChip = orderWin.getByTestId("expected-ended-chip");
    const bookChip = bookWin.getByTestId("expected-ended-chip");
    await expect(orderChip).toBeVisible();
    await expect(bookChip).toBeVisible();

    await orderChip.click();
    const endedCard = orderWin.getByTestId("order-expected-popover");
    await expect(endedCard).toBeVisible();
    await expect(endedCard).toHaveAttribute("data-ended", "");
    await expect(endedCard.locator("circle.xh-outcome-dot")).toHaveCount(1);
    await endedCard.getByTestId("expected-mini-close").click();
    await expect(endedCard).toHaveCount(0);
  });

  test("09:00 시가 체결이 1초 타이머 틱보다 먼저 도착해도 이후 정규 체결가가 시가 결과를 덮어쓰지 않는다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const bSubs = await bookSubs(scenario);
    const tSubs = await tradeSubs(scenario);
    const startSec = Math.floor(scenario.now / 1000);
    const openSec = Math.floor(Date.parse("2026-11-18T09:00:00+09:00") / 1000);

    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, startSec, { price: 71_200, qty: 15_000 }) });
    }
    await expect(orderWin.getByTestId("order-auction-expected-latest")).toContainText("71,200");

    for (const sub of tSubs) {
      scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: openSec, price: 71_400, qty: 200, venue: null, strength: 105 }] });
    }
    await expect(bookWin.locator(".mw-head-price")).toContainText("71,400");
    await expect(orderWin.getByTestId("order-auction-top")).toBeVisible();

    await page.clock.fastForward(12_000);
    const orderEnded = orderWin.getByTestId("order-expected-ended");
    await expect(orderEnded).toBeVisible();
    await expect(orderEnded.getByTestId("order-expected-outcome")).toContainText("71,400");

    for (const sub of tSubs) {
      scenario.live.emit({ type: "feed_trades", sub, seq: 2, trades: [{ t: openSec + 2, price: 72_500, qty: 150, venue: null, strength: 110 }] });
    }
    await expect(bookWin.locator(".mw-head-price")).toContainText("72,500");
    await expect(orderEnded.getByTestId("order-expected-outcome")).toContainText("71,400");
    await expect(orderEnded.getByTestId("order-expected-outcome")).not.toContainText("72,500");
  });
});

test.describe("VI 해제 대기 표시·함정 위치 이동·세션 접기 기억", () => {
  test.use({ clockStart: "20261118100000" });

  test("VI 00:00 이후 해제 대기 +n초를 표시하고 도킹 시 함정 경보가 패널로 이동하며 접기 기억은 그 세션에만 적용된다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const bSubs = await bookSubs(scenario);
    const nowSec = Math.floor(scenario.now / 1000);
    const triggeredAt = nowSec - 115;

    scenario.live.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, triggeredAt + 10, { price: 78_000, qty: 600 }) });
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, nowSec, { price: 77_200, qty: 500 }) });
    }

    const orderPanel = orderWin.getByTestId("expected-history-panel");
    const bookPanel = bookWin.getByTestId("expected-history-panel");
    await expect(orderPanel).toBeVisible();
    await expect(bookPanel).toBeVisible();
    await expect(orderPanel.getByTestId("order-vi-trap")).toHaveText("막판급락");
    await expect(orderPanel.getByTestId("order-vi-trap")).toHaveAttribute("role", "alert");
    await expect(orderWin.getByTestId("order-vi-top").getByTestId("order-vi-trap")).toHaveCount(0);

    await page.clock.fastForward(12_000);
    const orderCountdown = orderWin.getByTestId("order-vi-countdown");
    await expect(orderCountdown).toHaveAttribute("data-overtime", "");
    await expect(orderCountdown).toContainText(/해제 대기 \+[1-9]\d*초/);

    await page.evaluate(() => {
      const orderGroup = document.querySelector('[data-testid="order-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      const bookGroup = document.querySelector('[data-testid="book-window"]')?.closest<HTMLElement>("[data-canvas-window]");
      if (orderGroup) orderGroup.style.width = "272px";
      if (bookGroup) bookGroup.style.width = "220px";
    });
    await assertSlotNoOverflowOrOverlap(orderWin.getByTestId("order-vi-top"));
    await assertSlotNoOverflowOrOverlap(bookWin.getByTestId("order-vi-top"));

    await orderPanel.getByTestId("expected-panel-collapse").click();
    await expect(orderPanel).toHaveCount(0);
    await expect(bookPanel).toBeVisible();
    await expect(orderWin.getByTestId("order-vi-top").getByTestId("order-vi-trap")).toHaveText("막판급락");

    const releaseSec = nowSec + 12;
    scenario.live.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: false, direction: "up", triggerPrice: 77_000, base: null, triggeredAt, releasedAt: releaseSec },
    });
    await expect(orderWin.getByTestId("order-expected-ended")).toBeVisible();

    const secondTriggeredAt = releaseSec + 5;
    await page.clock.fastForward(5_000);
    scenario.live.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 78_500, base: 70_000, triggeredAt: secondTriggeredAt, releasedAt: null },
    });
    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, secondTriggeredAt + 1, { price: 78_600, qty: 400 }) });
    }
    await expect(orderPanel).toBeVisible();
  });
});
