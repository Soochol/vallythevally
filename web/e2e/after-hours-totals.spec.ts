import type { Locator, Page } from "@playwright/test";
import type { AfterHoursClose } from "../src/api/generated/AfterHoursClose";
import type { FeedAfterHoursTotals } from "../src/api/generated/FeedAfterHoursTotals";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Venue } from "../src/api/generated/Venue";
import { activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, pickDesktopVenue, pollSaved, type Scenario, test as plainTest } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, openOrderWindow, orderConnected, ordersOn, pinQuote, seedDirectRig, SETTINGS, snapshot, test as orderTest, tradingApi, win } from "./order-window";

type Target = "book" | "order";

interface TargetSpec {
  readonly title: string;
  readonly root: (page: Page) => Locator;
  readonly totals: string;
  readonly ask: string;
  readonly bid: string;
}

const TARGETS: Readonly<Record<Target, TargetSpec>> = {
  book: { title: "10호가창", root: (page) => page.getByTestId("book-window"), totals: "book-totals", ask: "book-total-ask", bid: "book-total-bid" },
  order: { title: "호가주문창", root: (page) => win(page), totals: "order-totals", ask: "order-total-ask", bid: "order-total-bid" },
};

const TESTS = { book: plainTest, order: orderTest } as const;
const STORAGE_KEY = "tikk.afterHours.v1";
const kstSeconds = (date: string, clock: string): number => Date.parse(`${date}T${clock}+09:00`) / 1000;

interface OpenOptions {
  readonly venue?: Venue;
  readonly nxtEnabled?: boolean;
  readonly kind?: "common" | "etf";
  readonly totals?: readonly [number, number];
  readonly closedDays?: readonly string[];
  readonly ticking?: boolean;
}

function seedWindows(scenario: Scenario, target: Target, options: OpenOptions): void {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, venue: options.venue ?? "combined", revision: state.revision + 1 });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: options.kind ?? "common", market: "kospi", nxtEnabled: options.nxtEnabled ?? false } });
  if (options.closedDays !== undefined) scenario.reply("/api/server-mode", { body: { mode: "local", marketClosedToday: false, closedDays: options.closedDays, openOverrides: [] } });
  const book = { ...snapshot(BASE), totalAskQuantity: options.totals?.[0] ?? 1_000, totalBidQuantity: options.totals?.[1] ?? 3_000 };
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: book });
  if (target === "book") {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
    const windows: LayoutWindow[] = [chart, ...layout.windows.filter((w) => w.kind !== "chart"), { id: "book", link: null, kind: "book" }];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
    pinQuote(scenario, CODE, BASE, 1000);
  }
}

async function open(page: Page, scenario: Scenario, target: Target, options: OpenOptions = {}): Promise<void> {
  seedWindows(scenario, target, options);
  if (options.ticking === true) await page.clock.install({ time: new Date(scenario.now) });
  else await page.clock.setFixedTime(new Date(scenario.now));
  if (target === "order") {
    ordersOn(scenario);
    tradingApi(scenario);
    await openOrderWindow(page, scenario, false, "krx", undefined, false, { ...snapshot(BASE), totalAskQuantity: options.totals?.[0] ?? 1_000, totalBidQuantity: options.totals?.[1] ?? 3_000 });
    return;
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "10호가");
  await canvasWindow(page, "book").evaluate((el) => {
    el.style.left = "960px";
    el.style.width = "380px";
  });
  await expect(page.getByTestId("price-ladder").locator(".mw-lr").first()).toBeVisible();
}

const bookSubs = (scenario: Scenario): string[] => scenario.live.messages.flatMap((m) => (m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE ? [m.sub] : []));

async function emitAfterHours(scenario: Scenario, totals: FeedAfterHoursTotals): Promise<void> {
  await pollSaved(() => bookSubs(scenario).length).toBeGreaterThan(0);
  for (const sub of bookSubs(scenario)) scenario.live.emit({ type: "feed_after_hours", sub, totals });
}

function afterHoursClose(scenario: Scenario, serve: (date: string, session: string) => FeedAfterHoursTotals | null): { readonly asked: () => string[] } {
  const asked: string[] = [];
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/after-hours`, (request) => {
    const query = new URL(request.url()).searchParams;
    const date = query.get("date") ?? "";
    const session = query.get("session") ?? "";
    asked.push(`${date}:${session}`);
    return { body: { symbol: CODE, date, session, totals: serve(date, session) } satisfies Omit<AfterHoursClose, "session"> & { session: string } };
  });
  return { asked: () => [...asked] };
}

async function shoot(locator: Locator, name: string): Promise<void> {
  const dir = process.env["VALLY_E2E_SHOT_DIR"];
  if (dir) await locator.screenshot({ path: `${dir}/${name}.png` });
}

const clockOf = (page: Page, target: Target): Locator => TARGETS[target].root(page).getByTestId("footer-clock");
const askOf = (page: Page, target: Target): Locator => TARGETS[target].root(page).getByTestId(TARGETS[target].ask);
const bidOf = (page: Page, target: Target): Locator => TARGETS[target].root(page).getByTestId(TARGETS[target].bid);
const stripOf = (page: Page, target: Target): Locator => TARGETS[target].root(page).getByTestId(TARGETS[target].totals);

for (const target of ["book", "order"] as const) {
  const T = TARGETS[target];
  const test = TESTS[target];

  test.describe(`${T.title} 가운데 보기 단추`, () => {
    test.use({ clockStart: "20261118083500" });

    test("누르면 장전 시간외 잔량과 정규 총잔량을 오가고 키보드로도 같다", async ({ page, scenario }) => {
      await open(page, scenario, target, { venue: "krx", nxtEnabled: true });
      const clock = clockOf(page, target);
      await expect(clock).toHaveText("장전 시간외");
      await expect(clock).toHaveAttribute("data-view", "after-hours");
      await expect(clock).not.toHaveAttribute("aria-pressed");
      await expect(askOf(page, target)).toHaveText("-");

      await emitAfterHours(scenario, { t: scenario.now / 1000, askQty: 13_770, bidQty: 0 });
      await expect(askOf(page, target)).toHaveText("13,770");
      await expect(bidOf(page, target)).toHaveText("0");
      await expect(askOf(page, target)).toHaveAttribute("data-source", "after-hours");
      await expect(T.root(page).getByRole("img", { name: "장전 시간외 매도 총잔량 13,770", exact: true })).toHaveText("13,770");
      await expect(T.root(page).getByRole("img", { name: "장전 시간외 매수 총잔량 0", exact: true })).toHaveText("0");
      await expect(T.root(page).getByRole("button", { name: "장전 시간외 종가 잔량 보는 중 · 누르면 호가 총잔량", exact: true })).toBeVisible();
      const height = (await stripOf(page, target).boundingBox())!.height;
      await shoot(T.root(page), `${target}-1-after-hours`);

      await clock.click();
      await expect(clock).toHaveAttribute("data-view", "regular");
      await expect(clock).not.toHaveAttribute("aria-pressed");
      await expect(clock).toHaveText("장전 동시호가", { useInnerText: true });
      await expect(askOf(page, target)).toHaveText("1,000");
      await expect(bidOf(page, target)).toHaveText("3,000");
      await expect(askOf(page, target)).toHaveAttribute("data-source", "regular");
      await expect(T.root(page).getByRole("img", { name: "매도 총잔량 1,000", exact: true })).toBeVisible();
      await expect(T.root(page).getByRole("button", { name: "장전 동시호가 · 누르면 장전 시간외 종가 잔량", exact: true })).toBeVisible();
      expect((await stripOf(page, target).boundingBox())!.height).toBe(height);
      await shoot(T.root(page), `${target}-2-regular`);

      await clock.focus();
      await page.keyboard.press("Space");
      await expect(clock).toHaveText("장전 시간외");
      await expect(askOf(page, target)).toHaveText("13,770");
      await page.keyboard.press("Enter");
      await expect(clock).toHaveText("장전 동시호가", { useInnerText: true });
      await expect(askOf(page, target)).toHaveText("1,000");
    });

    test("KRX 전용 종목을 통합 보기로 열면 시간외 보기가 기본이고 새 프레임이 올 때마다 조회 없이 값이 바뀐다", async ({ page, scenario }) => {
      const close = afterHoursClose(scenario, () => null);
      await open(page, scenario, target, { venue: "combined", nxtEnabled: false });
      await expect(clockOf(page, target)).toHaveAttribute("data-view", "after-hours");
      await expect(askOf(page, target)).toHaveText("-");
      await pollSaved(() => close.asked().length).toBeGreaterThan(0);
      const asked = close.asked().length;

      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:35:10"), askQty: 13_770, bidQty: 0 });
      await expect(askOf(page, target)).toHaveText("13,770");
      await expect(bidOf(page, target)).toHaveText("0");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:35:20"), askQty: 0, bidQty: 4_200 });
      await expect(askOf(page, target)).toHaveText("0");
      await expect(bidOf(page, target)).toHaveText("4,200");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:35:30"), askQty: 800, bidQty: 900 });
      await expect(askOf(page, target)).toHaveText("800");
      await expect(bidOf(page, target)).toHaveText("900");
      expect(close.asked().length).toBe(asked);
    });

    test("더 이른 시각의 시간외 값이 늦게 와도 화면은 이른 값으로 되돌아가지 않는다", async ({ page, scenario }) => {
      afterHoursClose(scenario, () => null);
      await open(page, scenario, target, { venue: "combined", nxtEnabled: true });
      await clockOf(page, target).click();
      await expect(clockOf(page, target)).toHaveAttribute("data-view", "after-hours");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:35:30"), askQty: 800, bidQty: 900 });
      await expect(askOf(page, target)).toHaveText("800");

      await askOf(page, target).evaluate((el) => {
        const seen: string[] = [];
        Object.assign(window, { __askSeen: seen });
        new MutationObserver(() => seen.push(el.textContent ?? "")).observe(el, { childList: true, characterData: true, subtree: true });
      });
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:35:10"), askQty: 1, bidQty: 2 });
      const level = { price: BASE + 100, qty: 321 };
      for (const sub of bookSubs(scenario)) scenario.live.emit({ type: "feed_book", sub, book: { t: scenario.now / 1000, asks: [level], bids: [{ price: BASE, qty: 654 }], totalAskQty: 321, totalBidQty: 654, expected: null } });
      await expect(T.root(page).getByTestId("price-ladder")).toContainText("321");
      await expect(askOf(page, target)).toHaveText("800");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:35:40"), askQty: 5, bidQty: 6 });
      await expect(askOf(page, target)).toHaveText("5");
      await expect(bidOf(page, target)).toHaveText("6");
      const seen = await page.evaluate(() => (window as unknown as { __askSeen: string[] }).__askSeen);
      expect(seen).not.toContain("1");
      expect(seen).not.toContain("-");
    });
  });
}

interface PastSlot {
  readonly name: string;
  readonly clockStart: string;
  readonly now: string;
  readonly date: string;
  readonly session: "pre" | "post";
  readonly closedDays?: readonly string[];
}

const PAST_SLOTS: readonly PastSlot[] = [
  { name: "수요일 10:00은 당일 장전 값", clockStart: "20261118100000", now: "정규장", date: "20261118", session: "pre" },
  { name: "수요일 17:00은 당일 장후 값", clockStart: "20261118170000", now: "애프터마켓", date: "20261118", session: "post" },
  { name: "다음 거래일 08:10은 전 거래일 장후 값", clockStart: "20261119081000", now: "장 시작 전", date: "20261118", session: "post" },
  { name: "토요일은 금요일 장후 값", clockStart: "20261121110000", now: "휴장", date: "20261120", session: "post" },
  { name: "공휴일 다음 날 08:10은 공휴일을 건너뛴 거래일 장후 값", clockStart: "20261120081000", now: "장 시작 전", date: "20261118", session: "post", closedDays: ["20261119"] },
];

const LAST_FRAME = { pre: "08:40:58", post: "15:59:58" } as const;
const SESSION_LABEL = { pre: "장전 시간외", post: "장후 시간외" } as const;

for (const slot of PAST_SLOTS) {
  const day = `${slot.date.slice(0, 4)}-${slot.date.slice(4, 6)}-${slot.date.slice(6, 8)}`;
  const served: FeedAfterHoursTotals = { t: kstSeconds(day, LAST_FRAME[slot.session]), askQty: 4_200, bidQty: 0 };

  plainTest.describe(`시간외 시간을 벗어난 뒤: ${slot.name}`, () => {
    plainTest.use({ clockStart: slot.clockStart });

    plainTest("저장이 없는 새 브라우저도 서버의 마지막 값을 보인다", async ({ page, scenario }) => {
      const close = afterHoursClose(scenario, (date, session) => (date === slot.date && session === slot.session ? served : null));
      await open(page, scenario, "book", { nxtEnabled: false, closedDays: slot.closedDays });
      expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
      const clock = clockOf(page, "book");
      await expect(clock).toHaveText(slot.now, { useInnerText: true });
      expect(close.asked()).toEqual([]);

      await clock.click();
      await expect(clock).toHaveText(SESSION_LABEL[slot.session]);
      await expect(askOf(page, "book")).toHaveText("4,200");
      await expect(bidOf(page, "book")).toHaveText("0");
      await expect(askOf(page, "book").locator("xpath=..")).toBeVisible();
      expect(close.asked()).toContain(`${slot.date}:${slot.session}`);
      expect(new Set(close.asked())).toEqual(new Set([`${slot.date}:${slot.session}`]));
    });
  });
}

plainTest.describe("서버에 값이 없는 종목(ETF·ETN)", () => {
  plainTest.use({ clockStart: "20261118100000" });

  const storedPre = { t: kstSeconds("2026-11-18", "08:40:58"), askQty: 7_700, bidQty: 120 };

  plainTest("이 브라우저가 받아 둔 장전 값이 있으면 다시 열어도 보인다", async ({ page, scenario }) => {
    afterHoursClose(scenario, () => null);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, JSON.stringify({ [CODE]: { pre: storedPre } })] as const);
    await open(page, scenario, "book", { nxtEnabled: true, kind: "etf" });
    await clockOf(page, "book").click();
    await expect(clockOf(page, "book")).toHaveText("장전 시간외");
    await expect(askOf(page, "book")).toHaveText("7,700");
    await expect(bidOf(page, "book")).toHaveText("120");
  });

  plainTest("받아 둔 값이 없으면 -로 보인다", async ({ page, scenario }) => {
    afterHoursClose(scenario, () => null);
    await open(page, scenario, "book", { nxtEnabled: true, kind: "etf" });
    await clockOf(page, "book").click();
    await expect(clockOf(page, "book")).toHaveText("장전 시간외");
    await expect(askOf(page, "book")).toHaveText("-");
    await expect(bidOf(page, "book")).toHaveText("-");
  });
});

plainTest.describe("실시간으로 받은 값은 이 브라우저에 남는다", () => {
  plainTest.use({ clockStart: "20261118083500" });

  plainTest("시간외 시간에 받은 값을 새로 열어도 보인다", async ({ page, scenario }) => {
    afterHoursClose(scenario, () => null);
    await open(page, scenario, "book", { venue: "krx", nxtEnabled: true, kind: "etf" });
    await emitAfterHours(scenario, { t: scenario.now / 1000, askQty: 13_770, bidQty: 0 });
    await expect(askOf(page, "book")).toHaveText("13,770");
    await pollSaved(() => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toContain("13770");

    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "10호가");
    await expect(clockOf(page, "book")).toHaveText("장전 시간외");
    await expect(askOf(page, "book")).toHaveText("13,770");
    await expect(bidOf(page, "book")).toHaveText("0");
  });
});

interface DefaultView {
  readonly name: string;
  readonly clockStart: string;
  readonly venue: Venue;
  readonly nxtEnabled: boolean;
  readonly shows: "after-hours" | "regular";
}

const DEFAULT_VIEWS: readonly DefaultView[] = [
  { name: "KRX 전용 종목 08:35는 시간외", clockStart: "20261118083500", venue: "combined", nxtEnabled: false, shows: "after-hours" },
  { name: "KRX 전용 종목 10:00은 정규장", clockStart: "20261118100000", venue: "combined", nxtEnabled: false, shows: "regular" },
  { name: "NXT 거래 종목의 통합 보기 08:35는 호가 총잔량", clockStart: "20261118083500", venue: "combined", nxtEnabled: true, shows: "regular" },
  { name: "NXT 거래 종목의 통합 보기 10:00은 정규장", clockStart: "20261118100000", venue: "combined", nxtEnabled: true, shows: "regular" },
  { name: "NXT 거래 종목의 KRX 보기 08:35는 시간외", clockStart: "20261118083500", venue: "krx", nxtEnabled: true, shows: "after-hours" },
];

for (const view of DEFAULT_VIEWS) {
  plainTest.describe(`처음 상태: ${view.name}`, () => {
    plainTest.use({ clockStart: view.clockStart });

    plainTest("누르면 그 선택이 먼저다", async ({ page, scenario }) => {
      afterHoursClose(scenario, () => null);
      await open(page, scenario, "book", { venue: view.venue, nxtEnabled: view.nxtEnabled });
      const clock = clockOf(page, "book");
      await expect(clock).toHaveAttribute("data-view", view.shows);
      await clock.click();
      await expect(clock).toHaveAttribute("data-view", view.shows === "regular" ? "after-hours" : "regular");
      await clock.click();
      await expect(clock).toHaveAttribute("data-view", view.shows);
    });
  });
}

plainTest.describe("NXT 보기", () => {
  plainTest.use({ clockStart: "20261118083500" });

  plainTest("시간외로 바꿀 수 없고 프리마켓만 보이며 KRX로 돌아오면 누른 선택이 남아 있다", async ({ page, scenario }) => {
    afterHoursClose(scenario, () => null);
    await open(page, scenario, "book", { nxtEnabled: true });
    const clock = clockOf(page, "book");
    await clock.click();
    await expect(clock).toHaveAttribute("data-view", "after-hours");

    await pickDesktopVenue(page, "NXT");
    await expect(clock).toHaveAttribute("data-view", "regular");
    await expect(clock).toHaveText("프리마켓", { useInnerText: true });
    expect(await clock.evaluate((el) => el.tagName)).toBe("SPAN");
    await expect(page.getByTestId("book-window").getByRole("button", { name: /시간외|정규장/ })).toHaveCount(0);
    await clock.click({ force: true });
    await expect(clock).toHaveAttribute("data-view", "regular");
    await expect(askOf(page, "book")).toHaveAttribute("data-source", "regular");

    await pickDesktopVenue(page, "KRX");
    await expect(clock).toHaveAttribute("data-view", "after-hours");
  });
});

for (const target of ["book", "order"] as const) {
  const T = TARGETS[target];
  const test = TESTS[target];
  const BIG = { regular: [98_765_432, 87_654_321], afterHours: { askQty: 98_000_000, bidQty: 87_000_000 } } as const;

  function minimalCanvas(scenario: Scenario): void {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
    const own: LayoutWindow = target === "book" ? { id: "book", link: null, kind: "book" } : { id: "order", link: null, kind: "order", venue: "krx" };
    const rects = { "cell-0": { x: 0, y: 0, w: 0.3, h: 0.9 }, [own.id]: { x: 0.31, y: 0, w: 0.01, h: 0.01 } };
    scenario.documents.saveLayout({ ...layout, windows: [chart, own], placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) } }, revision: layout.revision + 1 });
    const state = scenario.documents.uiState();
    scenario.documents.saveUiState({ ...state, placementMode: "canvas", revision: state.revision + 1 });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { ...snapshot(BASE), totalAskQuantity: BIG.regular[0], totalBidQuantity: BIG.regular[1] } });
    scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }));
    pinQuote(scenario, CODE, BASE);
  }

  const footerFindings = (strip: Locator) => strip.evaluate((footer) => {
    const findings: string[] = [];
    const rect = (el: Element) => el.getBoundingClientRect();
    const sides = [...footer.querySelectorAll<HTMLElement>(".mw-footer-side")];
    const clock = footer.querySelector<HTMLElement>("[data-testid=footer-clock]")!;
    const outer = rect(footer);
    const [left, right] = sides.map(rect) as [DOMRect, DOMRect];
    const middle = rect(clock);
    if (left.right > middle.left + 0.5) findings.push(`왼쪽 묶음이 가운데 글자를 가린다 ${left.right} > ${middle.left}`);
    if (middle.right > right.left + 0.5) findings.push(`가운데 글자가 오른쪽 묶음을 가린다 ${middle.right} > ${right.left}`);
    if (left.left < outer.left - 0.5 || right.right > outer.right + 0.5) findings.push("묶음이 줄 밖으로 나간다");
    for (const side of sides) {
      for (const child of side.children) if (rect(child).right > rect(side).right + 0.5 || rect(child).left < rect(side).left - 0.5) findings.push(`${child.className || child.tagName}이 묶음 밖으로 나간다`);
    }
    for (const el of [...footer.querySelectorAll<HTMLElement>(".mw-footer-side b"), clock]) if (el.scrollWidth > el.clientWidth + 1) findings.push(`${el.textContent}가 잘린다`);
    if (clock.getClientRects().length === 0) findings.push("가운데 글자가 보이지 않는다");
    return findings;
  });

  const rowsOf = (page: Page) => TARGETS[target].root(page).evaluate((root) => {
    const pick = (selector: string) => {
      const el = root.querySelector(selector);
      if (!el) return null;
      const box = el.getBoundingClientRect();
      return { y: Math.round(box.y * 10) / 10, h: Math.round(box.height * 10) / 10 };
    };
    return { head: pick(".mw-head, .od-head"), footer: pick(".mw-footer"), status: pick(".mw-status-slot"), ladder: pick(".mw-ladder, [data-testid=price-ladder]") };
  });

  test.describe(`${T.title} 시간외 구간이 끝날 때`, () => {
    test.use({ clockStart: "20261118084050" });

    test("누르지 않은 창은 08:41에 호가 총잔량으로 돌아간다", async ({ page, scenario }) => {
      afterHoursClose(scenario, () => null);
      await open(page, scenario, target, { venue: "combined", nxtEnabled: false, ticking: true });
      const clock = clockOf(page, target);
      await expect(clock).toHaveAttribute("data-view", "after-hours");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:40:45"), askQty: 700, bidQty: 800 });
      await expect(askOf(page, target)).toHaveText("700");

      await page.clock.fastForward(25_000);
      await expect(clock).toHaveAttribute("data-view", "regular");
      await expect(askOf(page, target)).toHaveAttribute("data-source", "regular");
    });

    test("시간외를 눌러 둔 창은 08:41이 지나도 시간외와 마지막 값을 보인다", async ({ page, scenario }) => {
      afterHoursClose(scenario, () => null);
      await open(page, scenario, target, { venue: "combined", nxtEnabled: false, ticking: true });
      const clock = clockOf(page, target);
      await clock.click();
      await expect(clock).toHaveAttribute("data-view", "regular");
      await clock.click();
      await expect(clock).toHaveAttribute("data-view", "after-hours");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:40:45"), askQty: 700, bidQty: 800 });
      await expect(askOf(page, target)).toHaveText("700");

      await page.clock.fastForward(25_000);
      await expect(clock).toHaveAttribute("data-view", "after-hours");
      await expect(askOf(page, target)).toHaveText("700");
      await expect(bidOf(page, target)).toHaveText("800");
    });
  });

  for (const { clockStart, name, short } of [
    { clockStart: "20261118153500", name: "애프터 동시호가", short: "동시" },
    { clockStart: "20261118170000", name: "애프터마켓", short: "애프터" },
  ]) {
    test.describe(`${T.title} 가장 작은 크기의 ${name}`, () => {
      test.use({ clockStart });

      test("장 이름을 줄여 쓰고 창을 넓혀 온 이름이 보여도 8자리 잔량과 겹치지 않는다", async ({ page, scenario }) => {
        afterHoursClose(scenario, () => null);
        scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
        minimalCanvas(scenario);
        if (target === "order") {
          ordersOn(scenario);
          tradingApi(scenario);
          await seedDirectRig(page, scenario);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.clock.setFixedTime(new Date(scenario.now));
        await page.goto("/chart");
        await expect(cell(page)).toHaveAttribute("aria-busy", "false");
        if (target === "order") {
          await activateWindow(page, "호가주문");
          await orderConnected(page);
        }
        const clock = clockOf(page, target);
        await expect(clock).toHaveText(short, { useInnerText: true });
        await expect(clock).toHaveAttribute("title", new RegExp(`^${name} · 누르면`));
        await expect(askOf(page, target)).toHaveText("98,765,432");
        expect(await footerFindings(stripOf(page, target))).toEqual([]);
        await shoot(canvasWindow(page, target), `${target}-5-min-${short}`);
        const overlaps: string[] = [];
        for (const width of [300, 312, 330, 345, 360, 380, 400, 420, 440]) {
          await canvasWindow(page, target).evaluate((el, px) => {
            el.style.width = `${px}px`;
          }, width);
          await expect.poll(async () => Math.round((await canvasWindow(page, target).boundingBox())!.width)).toBe(width);
          for (const finding of await footerFindings(stripOf(page, target))) overlaps.push(`${width}px ${await clock.innerText()}: ${finding}`);
        }
        expect(overlaps).toEqual([]);
        await expect(clock).toHaveText(name, { useInnerText: true });
        await shoot(canvasWindow(page, target), `${target}-6-wide-${short}`);
      });
    });
  }

  test.describe(`${T.title} 가장 작은 크기`, () => {
    test.use({ clockStart: "20261118100000" });

    test("8자리 잔량과 함께 보기 단추가 보이고 전환해도 줄 높이와 다른 줄 위치가 같다", async ({ page, scenario }) => {
      afterHoursClose(scenario, () => null);
      scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: false } });
      minimalCanvas(scenario);
      if (target === "order") {
        ordersOn(scenario);
        tradingApi(scenario);
        await seedDirectRig(page, scenario);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.clock.setFixedTime(new Date(scenario.now));
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      if (target === "order") {
        await activateWindow(page, "호가주문");
        await orderConnected(page);
      }
      const strip = stripOf(page, target);
      await expect(askOf(page, target)).toHaveText("98,765,432");
      const frame = canvasWindow(page, target);
      const size = (await frame.boundingBox())!;
      expect({ w: Math.round(size.width), h: Math.round(size.height) }).toEqual(target === "book" ? { w: 200, h: 516 } : { w: 280, h: 576 });

      const clock = clockOf(page, target);
      await expect(clock).toHaveAttribute("data-view", "regular");
      expect(await clock.evaluate((el) => (el as HTMLElement).innerText)).toBe("정규장");
      expect(await footerFindings(strip)).toEqual([]);
      const before = await rowsOf(page);
      await shoot(frame, `${target}-3-min-regular`);

      await clock.click();
      await expect(clock).toHaveAttribute("data-view", "after-hours");
      expect(await clock.evaluate((el) => (el as HTMLElement).innerText)).toBe("시간외");
      await emitAfterHours(scenario, { t: kstSeconds("2026-11-18", "08:40:58"), ...BIG.afterHours });
      await expect(askOf(page, target)).toHaveText("98,000,000");
      await expect(bidOf(page, target)).toHaveText("87,000,000");
      expect(await footerFindings(strip)).toEqual([]);
      expect(await rowsOf(page)).toEqual(before);
      await shoot(frame, `${target}-4-min-after-hours`);

      await expect(T.root(page).getByRole("button", { name: /누르면 호가 총잔량/ })).toBeVisible();
      await clock.click();
      await expect(clock).toHaveAttribute("data-view", "regular");
      expect(await rowsOf(page)).toEqual(before);
    });
  });
}
