import { expect, pollSaved } from "./harness";
import { test } from "./order-window";
import type { Locator } from "@playwright/test";
import {
  activeFeedSubs, atSec, barOf, bookOf, brokersOf, clickTimelineAtSecond, clockOf, CLOCK_START, DEFAULT_SHAPE, FIRST_MINUTE, GAP_SHAPE, generateDay, GROUP_A, GROUP_B, MIDNIGHT, openExplore, openPlan, orderOf,
  playOf, pointAtBar, programOf, releaseFocus, saveShot, secOfDay, TWO_GROUPS, tradesOf,
} from "./group-replay-fixture";

test.use({ clockStart: CLOCK_START });

const POINTED_SECOND = secOfDay(9, 2, 59);
const group = (value: number) => value.toLocaleString("ko-KR");

test("같은 그룹의 차트·10호가·호가주문·체결·프로그램 체결·거래원 창은 같은 복기 시각을 따르고 다른 그룹 창은 실시간 값을 유지한다", async ({ page, scenario }) => {
  await openPlan(page, scenario);
  const day = generateDay(GROUP_A);
  await openExplore(page, "cell-0");
  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 2, 30));
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(POINTED_SECOND));

  const sameGroup = [bookOf(page, "book-a"), orderOf(page, "order-a"), tradesOf(page, "trades-a"), programOf(page, "program-a"), brokersOf(page, "brokers-a")];
  for (const root of sameGroup) await expect(root).toHaveAttribute("data-replay", "past");
  await expect(bookOf(page, "book-a").getByTestId("book-column-head")).toHaveCount(0);
  await expect(orderOf(page, "order-a").getByTestId("order-colhead")).toHaveCount(0);
  for (const root of [bookOf(page, "book-a"), orderOf(page, "order-a")]) {
    await expect(root.getByTestId("footer-clock")).toHaveAttribute("data-view", "replay");
    await expect(root.getByTestId("footer-clock")).toHaveAttribute("data-second", String(MIDNIGHT + POINTED_SECOND));
    await expect(root.getByTestId("footer-clock")).toHaveText("11/25 09:02:59");
  }
  const lastBook = day.dayBook.books.find((book) => book.minute === 542)!;
  await expect(bookOf(page, "book-a").getByTestId("book-total-ask")).toHaveText(group(lastBook.totalAsk));
  await expect(orderOf(page, "order-a").getByTestId("order-total-ask")).toHaveText(group(lastBook.totalAsk));
  const tradedVolume = day.trades.filter((row) => row.sec <= POINTED_SECOND).reduce((sum, row) => sum + Math.abs(row.qty), 0);
  await tradesOf(page, "trades-a").getByTestId("trade-figure-toggle").click();
  await expect(tradesOf(page, "trades-a").getByTestId("trade-cumulative")).toHaveText(group(tradedVolume));
  const program = [...day.programDay.rows].reverse().find((row) => row.secondOfDay <= POINTED_SECOND)!;
  await expect(programOf(page, "program-a").getByTestId("program-net-qty")).toHaveText(`${program.netQty >= 0 ? "+" : "-"}${group(Math.abs(program.netQty))}`);
  await expect(page.locator('[data-window-header="brokers-a"]').getByTestId("brokers-time")).toHaveText("09:02");

  const otherGroup = [bookOf(page, "book-b"), orderOf(page, "order-b"), tradesOf(page, "trades-b"), programOf(page, "program-b"), brokersOf(page, "brokers-b")];
  for (const root of otherGroup) await expect(root).not.toHaveAttribute("data-replay");
  await expect(bookOf(page, "book-b").getByTestId("footer-clock")).toHaveAttribute("data-view", "regular");
  await pollSaved(() => activeFeedSubs(scenario, "book", GROUP_B.code).length).toBeGreaterThan(0);

  const bookSub = activeFeedSubs(scenario, "book", GROUP_B.code).at(-1)!.sub;
  scenario.live.emit({
    type: "feed_book",
    sub: bookSub,
    book: { t: Math.floor(scenario.now / 1000), asks: [{ price: 190_100, qty: 77 }], bids: [{ price: 190_000, qty: 88 }], totalAskQty: 7_700, totalBidQty: 8_800, expected: null },
  });
  await expect(bookOf(page, "book-b").getByTestId("book-total-ask")).toHaveText("7,700");
  await expect(bookOf(page, "book-b")).not.toHaveAttribute("data-replay");
  await expect(bookOf(page, "book-a").getByTestId("book-total-ask")).toHaveText(group(lastBook.totalAsk));
});

const LONG_SHAPE = { ...DEFAULT_SHAPE, covered: [[FIRST_MINUTE, FIRST_MINUTE + 29]] satisfies [number, number][] };
const withDays = (shape: typeof DEFAULT_SHAPE) => ({ ...TWO_GROUPS, days: [generateDay(GROUP_A, shape), generateDay(GROUP_B, shape)] });

test("09:20 1분봉을 가리키면 막대와 그 그룹의 모든 창이 09:20:59를 보인다", async ({ page, scenario }) => {
  await openPlan(page, scenario, withDays(LONG_SHAPE));
  await openExplore(page, "cell-0");
  await pointAtBar(page, "cell-0", atSec(9, 20));
  const expectedSecond = secOfDay(9, 20, 59);
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(expectedSecond));
  await expect(clockOf(page, "cell-0")).toHaveText("11/25 09:20:59");
  for (const root of [bookOf(page, "book-a"), orderOf(page, "order-a")]) {
    await expect(root.getByTestId("footer-clock")).toHaveAttribute("data-view", "replay");
    await expect(root.getByTestId("footer-clock")).toHaveAttribute("data-second", String(MIDNIGHT + expectedSecond));
    await expect(root.getByTestId("footer-clock")).toHaveText("11/25 09:20:59");
  }
  await expect(page.locator('[data-window-header="brokers-a"]').getByTestId("brokers-time")).toHaveText("09:20");
  await expect(bookOf(page, "book-b").getByTestId("footer-clock")).toHaveAttribute("data-view", "regular");
});

const rowsOf = (root: Locator) => root.getByTestId("ladder-info").evaluateAll((rows): [string, string][] => rows.map((row) => [row.querySelector("span")?.textContent ?? "", row.querySelector("b")?.textContent ?? ""]));

test("복기 중 시가·고가·저가·기준가 카드는 그 시각의 값을 보이고 마지막 값이 아니다", async ({ page, scenario }) => {
  const day = generateDay(GROUP_A, LONG_SHAPE);
  await openPlan(page, scenario, { ...TWO_GROUPS, days: [day, generateDay(GROUP_B, LONG_SHAPE)] });
  await openExplore(page, "cell-0");
  await pointAtBar(page, "cell-0", atSec(9, 6));
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(secOfDay(9, 6, 59)));
  const atPointed = day.checkpoint(FIRST_MINUTE + 6);
  const atLast = day.checkpoint(FIRST_MINUTE + 29);
  expect(atPointed.dayHigh).not.toBe(atLast.dayHigh);
  const fmt = (value: number | null) => value!.toLocaleString("ko-KR");
  const expected = new Map([["시가", fmt(atPointed.dayOpen)], ["고가", fmt(atPointed.dayHigh)], ["저가", fmt(atPointed.dayLow)], ["기준가", fmt(day.meta.previousClose!)]]);
  for (const root of [bookOf(page, "book-a"), orderOf(page, "order-a")]) {
    await expect.poll(async () => Object.fromEntries(await rowsOf(root)), { message: "카드 값" }).toMatchObject(Object.fromEntries(expected));
    expect(Object.fromEntries(await rowsOf(root))["고가"]).not.toBe(fmt(atLast.dayHigh));
  }
});

test("자료가 끊긴 시각을 고르면 재생이 꺼지고 호가창에 끊긴 범위와 앞뒤 단추가 나오며 정규장 글자가 사라진다", async ({ page, scenario }) => {
  await openPlan(page, scenario, withDays(GAP_SHAPE));
  await openExplore(page, "cell-0");
  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 7, 30));
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(secOfDay(9, 7, 59)));
  await expect(barOf(page, "cell-0")).toHaveAttribute("data-mode", "explore");
  await expect(playOf(page, "cell-0")).toBeDisabled();
  await expect(bookOf(page, "book-a").getByTestId("book-column-head")).toHaveCount(0);
  await expect(orderOf(page, "order-a").getByTestId("order-colhead")).toHaveCount(0);
  for (const root of [bookOf(page, "book-a"), orderOf(page, "order-a")]) {
    await expect(root.getByTestId("footer-clock")).toHaveAttribute("data-view", "replay");
    await expect(root.getByTestId("footer-clock")).toHaveAttribute("data-gap", "");
    await expect(root.getByTestId("replay-gap-range")).toHaveText("09:05 ~ 09:10");
    await expect(root.getByTestId("replay-gap-before")).toHaveText("09:04 보기");
    await expect(root.getByTestId("replay-gap-after")).toHaveText("09:10 보기");
  }
  await expect(bookOf(page, "book-b").getByTestId("footer-clock")).toHaveAttribute("data-view", "regular");
  await releaseFocus(page);
  await page.keyboard.press("Space");
  await expect(barOf(page, "cell-0")).toHaveAttribute("data-mode", "explore");
  await expect(playOf(page, "cell-0")).toBeDisabled();
  await saveShot(page, "group-replay-8-gap");
  await bookOf(page, "book-a").getByTestId("replay-gap-after").click();
  await expect(clockOf(page, "cell-0")).toHaveAttribute("data-second", String(secOfDay(9, 10, 59)));
  await expect(playOf(page, "cell-0")).toBeEnabled();
});
