import { postToEngine, registeredSymbols, test, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { BALANCE_HOLDING, captureOpening, DAY_MS, type DayPrices, ETF, expectBlankLadders, expectBlankPriceCells, expectDayPrices, expectFilledLadders, expectNoQuantities, expectPriceCells, openOpening, sendBook, sendTrade, YESTERDAY, YESTERDAY_BEFORE_OPEN } from "./fixtures/krx-only-opening";
import { cell, expect, shellAlert } from "./harness";

const minutes = (count: number): number => count * 60_000;

for (const clock of ["08:37:00", "08:45:00"]) {
  test.describe(`${clock} 장전`, () => {
    test.use({ clockStart: tradingStamp(clock) });
    const name = clock.slice(0, 5).replace(":", "");

    test(`${clock} KRX 전용 ETF 관심종목 줄은 현재가·전일대비·등락률을 비우고 장전 시간외 종가 체결이 와도 채우지 않는다`, async ({ page, scenario, kiwoom, hub }) => {
      const app = await openOpening({ page, scenario, kiwoom, hub });
      await expectBlankPriceCells(app);
      sendTrade(app, "08:35:00", 35_400, 20_000);
      await expect(app.row.locator('[data-cell="tradedValue"]')).toHaveText(/^7(\.\d)?억$/);
      await expectBlankPriceCells(app);
      await captureOpening(app, `watch-${name}`);
    });

    test(`${clock} KRX 전용 ETF 관심종목 줄의 거래대금은 받은 값을 그대로 보인다`, async ({ page, scenario, kiwoom, hub }) => {
      const app = await openOpening({ page, scenario, kiwoom, hub });
      const tradedValue = app.row.locator('[data-cell="tradedValue"]');
      await expect(tradedValue).toHaveText("885억");
      sendTrade(app, "08:35:00", 35_400, 2_600_000);
      await expect(tradedValue).toHaveText("920억");
    });

    test(`${clock} 새로 연 10호가창·호가주문창은 전날 마감 호가의 10단 가격과 잔량을 비운다`, async ({ page, scenario, kiwoom, hub }) => {
      const app = await openOpening({ page, scenario, kiwoom, hub });
      await expectBlankLadders(app);
      await captureOpening(app, `ladders-${name}`);
    });
  });
}

test.describe("08:37:00 장전 실시간 종목 수 안내", () => {
  test.use({ clockStart: tradingStamp("08:37:00") });

  test("08:37:00 직결이 가능한 ETF는 호가·체결 프레임 없이도 10호가창과 차트에 종목 수 초과 안내를 보이지 않고, 밀리면 창은 그대로 두고 위 경고에만 보인다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub });
    await expect(app.book).not.toContainText("실시간 종목 수를 넘어");
    await expect(cell(page)).not.toContainText("실시간 한도 초과");

    await expect.poll(() => registeredSymbols(kiwoom).has(BALANCE_HOLDING)).toBe(true);
    const fillers = Array.from({ length: 200 }, (_, index) => `${100_000 + index}`);
    await postToEngine(page, { type: "command", id: 900, command: { type: "want_symbols", symbols: [...fillers, ETF] } });
    await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(false);
    await expect(shellAlert(page)).toHaveAttribute("data-alert", "overflow");
    await expect(app.book).not.toContainText("실시간 종목 수를 넘어");
    await expect(cell(page)).not.toContainText("실시간 한도 초과");

    await postToEngine(page, { type: "command", id: 901, command: { type: "want_symbols", symbols: [ETF] } });
    await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);
    await expect(shellAlert(page)).toHaveCount(0);
    await expect(app.book).not.toContainText("실시간 종목 수를 넘어");
    await expect(cell(page)).not.toContainText("실시간 한도 초과");
  });

  test("08:37:00 키가 없는 사용자는 10호가창에서 실시간 대상이 아니라는 안내를 본다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { keyless: true });
    await expect(app.book.getByTestId("relay-limit-notice")).toHaveText("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다");
    await expect(cell(page)).not.toContainText("실시간 한도 초과");
  });
});

test.describe("전날 장중부터 열어 둔 창", () => {
  test.use({ clockStart: tradingStamp("14:30:00") });

  test("전날 실시간 호가를 보이던 10호가창·호가주문창은 다음 거래일 08:37과 08:45에 10단을 비운다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { lastTradeMs: tradingMs("14:29:00") });
    sendTrade(app, "14:30:01", 35_400, 2_500_000, { previousClose: 35_000 });
    sendBook(app, "14:30:01", 35_400, null);
    await expectFilledLadders(app, 35_405, 35_400);
    await expect(app.row.locator('[data-cell="price"]')).toHaveText("35,400");

    await page.clock.fastForward(tradingMs("08:37:00") + DAY_MS - scenario.now);
    await expectBlankLadders(app);
    await expectBlankPriceCells(app);
    await captureOpening(app, "kept-open-0837");

    await page.clock.fastForward(minutes(8));
    await expectBlankLadders(app);
    await expectBlankPriceCells(app);
    await captureOpening(app, "kept-open-0845");
  });
});

for (const { start, clock } of [{ start: "08:49:20", clock: "08:49:30" }, { start: "08:50:05", clock: "08:50:10" }]) {
  test.describe(`${clock} 첫 동시호가`, () => {
    test.use({ clockStart: tradingStamp(start) });

    test(`${clock}에 온 직결 동시호가 호가는 바로 관심종목 예상체결가와 두 창의 10단을 채운다`, async ({ page, scenario, kiwoom, hub }) => {
      const app = await openOpening({ page, scenario, kiwoom, hub });
      await expectBlankPriceCells(app);
      await expectBlankLadders(app);
      sendBook(app, clock, 35_700, 35_700);
      await expectPriceCells(app, { price: "35,700*", change: "+300", changeRate: "+0.85%" });
      await expectFilledLadders(app, 35_705, 35_700);
      await captureOpening(app, `first-auction-${clock.replaceAll(":", "")}`);
    });
  });
}

test.describe("당일 동시호가가 오지 않는 종목", () => {
  test.use({ clockStart: tradingStamp("08:48:00") });

  test("08:49 전에 온 호가로는 열리지 않고 08:50 뒤와 09:00 뒤에도 빈 채로 남는다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub });
    const today: DayPrices = { open: "-", previousClose: "35,400", volume: "260만", tradedValue: "920억" };
    sendBook(app, "08:48:30", 35_700, 35_700);
    sendTrade(app, "08:39:00", 35_400, 2_600_000);
    await expect(app.row.locator('[data-cell="tradedValue"]')).toHaveText("920억");
    await expectBlankPriceCells(app);
    await expectBlankLadders(app, today);

    await page.clock.fastForward(minutes(3));
    await expectBlankPriceCells(app);
    await expectBlankLadders(app, today);

    await page.clock.fastForward(minutes(10));
    await expectBlankPriceCells(app);
    await expectBlankLadders(app, today);
    await captureOpening(app, "no-data-0901");
  });
});

test.describe("장전에서 정규장까지", () => {
  test.use({ clockStart: tradingStamp("08:37:00") });

  test("08:37의 빈 칸이 08:55 예상체결가와 등락률을 거쳐 09:00 체결가로 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub });
    await expectBlankPriceCells(app);

    await page.clock.fastForward(minutes(18));
    await expectBlankPriceCells(app);
    sendBook(app, "08:55:00", 35_700, 35_700);
    await expectPriceCells(app, { price: "35,700*", change: "+300", changeRate: "+0.85%" });
    await expectDayPrices(app, null, YESTERDAY_BEFORE_OPEN);
    await captureOpening(app, "flow-0855");

    await page.clock.fastForward(minutes(5) + 3_000);
    sendTrade(app, "09:00:03", 35_650, 50_000, { open: 35_600 });
    await expectPriceCells(app, { price: "35,650", change: "+250", changeRate: "+0.71%" });
    await expect(app.book.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "35650");
    await expectDayPrices(app, null, { open: "35,600", previousClose: "35,400", volume: "5만", tradedValue: "17억" });
    await captureOpening(app, "flow-0900");
  });

  test("NXT에서도 거래되는 종목은 08:37에 현재가는 그대로 두고 전날 호가의 잔량을 비웠다가 당일 호가가 오면 채운다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { nxtEnabled: true });
    await expectPriceCells(app, { price: "35,400", change: "+400", changeRate: "+1.14%" });
    await expectDayPrices(app, 35_400, YESTERDAY);
    await expectNoQuantities(app);
    await captureOpening(app, "nxt-0837");
    sendBook(app, "08:37:05", 35_400, null);
    await expectFilledLadders(app, 35_405, 35_400);
  });
});
