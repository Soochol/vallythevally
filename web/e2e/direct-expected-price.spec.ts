import { registeredSymbols, test, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { BALANCE_HOLDING, captureOpening, DAY_MS, ETF, expectFilledLadders, expectPhonePrice, expectPriceCells, type OpeningOptions, openOpening, openPhoneOpening, sendBook, sendTrade } from "./fixtures/krx-only-opening";
import { expect } from "./harness";
import { PHONE } from "./phone";

const NXT_STOCK: OpeningOptions = { nxtEnabled: true, lastTradeMs: tradingMs("08:49:59") };
const PREVIOUS_CLOSE = { previousClose: 35_000 };
const UNTRADED_TODAY: OpeningOptions = { nxtEnabled: true, lastTradeMs: tradingMs("19:59:00") - DAY_MS };
const KRX_PREVIOUS_CLOSE = 35_200;

const PHONE_STOCKS = [
  { name: "NXT 거래 종목", id: "nxt", options: NXT_STOCK, expectedRate: "+2.00%", tradedRate: "+1.86%", trade: PREVIOUS_CLOSE },
  { name: "KRX 전용 종목", id: "krx", options: { nxtEnabled: false }, expectedRate: "+0.85%", tradedRate: "+0.71%", trade: {} },
] as const;

test.describe("장 시작 동시호가의 NXT 거래 종목", () => {
  test.use({ clockStart: tradingStamp("08:55:00") });

  test("08:55 직결 호가의 예상체결가가 관심종목 현재가·전일대비·등락률을 움직이고 다음 예상체결가로 다시 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    await expectPriceCells(app, { price: "35,400", change: "+400", changeRate: "+1.14%" });
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectFilledLadders(app, 35_705, 35_700);
    await captureOpening(app, "nxt-opening-book");
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    await captureOpening(app, "nxt-opening-0855");
    sendBook(app, "08:55:02", 35_350, 35_350);
    await expectPriceCells(app, { price: "35,350*", change: "+350", changeRate: "+1.00%" });
  });

  test("전날 NXT 19:59 체결 뒤 당일 체결이 없는 종목도 예상체결가와 *로 바뀌고 KRX 전일 종가 기준 등락률을 보인다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, UNTRADED_TODAY);
    await expectPriceCells(app, { price: "35,400", change: "+400", changeRate: "+1.14%" });
    sendBook(app, "08:55:01", 35_700, 35_700, ETF, KRX_PREVIOUS_CLOSE);
    await expectFilledLadders(app, 35_705, 35_700);
    await captureOpening(app, "nxt-untraded-book");
    await expectPriceCells(app, { price: "35,700*", change: "+500", changeRate: "+1.42%" });
    await captureOpening(app, "nxt-untraded-0855");
  });

  test("당일 체결이 없는 NXT 종목의 호가 미니 그리드 머리도 KRX 전일 종가 기준 예상체결 등락률을 보인다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...UNTRADED_TODAY, tape: true });
    await expect(page.getByTestId("tape-price-0")).toHaveText("35,400");
    sendBook(app, "08:55:01", 35_700, 35_700, ETF, KRX_PREVIOUS_CLOSE);
    await expect(page.getByTestId("tape-expected-0")).toContainText("35,700");
    await expect(page.getByTestId("tape-price-0")).toHaveText("35,700*");
    await expect(page.getByTestId("tape-rate-0")).toHaveText("+1.42%");
    await expect(page.getByTestId("tape-expected-0")).toContainText("35,700 +1.42%");
  });

  test("예상체결가를 보이던 줄은 09:00이 지나도 그대로이고 09:00:20 첫 체결이 오면 체결가로 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    sendBook(app, "08:59:58", 35_700, 35_700);
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    await page.clock.fastForward(tradingMs("09:00:15") - scenario.now);
    await expect(app.book).not.toContainText("장전동시");
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    await captureOpening(app, "nxt-opening-0900-before-trade");
    sendTrade(app, "09:00:20", 35_650, 50_000, PREVIOUS_CLOSE);
    await expectPriceCells(app, { price: "35,650", change: "+650", changeRate: "+1.86%" });
    await captureOpening(app, "nxt-opening-0900-first-trade");
  });

  test("탭 제목의 가격과 등락률이 예상체결가와 *로 바뀌고 첫 체결에 체결가로 돌아간다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expect(page).toHaveTitle("KODEX 200 +2.00% 35,700*");
    sendTrade(app, "09:00:20", 35_650, 50_000, PREVIOUS_CLOSE);
    await expect(page).toHaveTitle("KODEX 200 +1.86% 35,650");
  });

  test("보유종목의 현재가·평가손익·수익률은 예상체결가가 와도 마지막 체결가 기준 값을 유지한다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...NXT_STOCK, watched: [ETF, BALANCE_HOLDING] });
    await page.getByTestId("account-tab-holdings").click();
    const holding = page.locator(`[data-testid="account-holding"][data-code="${BALANCE_HOLDING}"]`);
    const expectLastTradeValues = async () => {
      await expect(holding.locator(".od-h-px")).toHaveText("35,400");
      await expect(holding.locator(".od-h-price .od-h-rate")).toHaveText("+1.14%");
      await expect(holding.locator(".od-h-profit")).toHaveText("−346,000원");
      await expect(holding.locator(".od-h-pnl .od-h-rate")).toHaveText("−49.43%");
    };
    await expectLastTradeValues();
    sendBook(app, "08:55:01", 35_700, 35_700, BALANCE_HOLDING);
    await expect(page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${BALANCE_HOLDING}"] [data-cell="price"]`)).toHaveText("35,700*");
    await expectLastTradeValues();
  });

  test("앱 전체 거래소가 NXT이면 KRX 동시호가의 예상체결가가 현재가를 바꾸지 않는다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...NXT_STOCK, venue: "nxt" });
    sendBook(app, "08:55:01", 35_700, 35_700);
    sendTrade(app, "08:50:00", 35_450, 2_500_100, { ...PREVIOUS_CLOSE, exchange: "NXT" });
    await expectPriceCells(app, { price: "35,450", change: "+450", changeRate: "+1.29%" });
  });

  test("동시호가 중 키움 직결이 끊기면 관심종목은 마지막 체결가로 돌아간다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    for (const socket of kiwoom.liveSockets()) socket.close();
    await expectPriceCells(app, { price: "35,400", change: "+400", changeRate: "+1.14%" });
  });

  test("호가 미니 그리드 머리의 현재가와 등락률이 예상체결가와 *로 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...NXT_STOCK, tape: true });
    await expect(page.getByTestId("tape-price-0")).toHaveText("35,400");
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expect(page.getByTestId("tape-expected-0")).toContainText("35,700");
    await expect(app.row.locator('[data-cell="price"]')).toHaveText("35,700*");
    await expect(page.getByTestId("tape-price-0")).toHaveText("35,700*");
    await expect(page.getByTestId("tape-rate-0")).toHaveText("+2.00%");
    await captureOpening(app, "nxt-opening-tape");
  });

  test("예상체결가를 받아도 키움 실시간 등록 종목은 창과 보유종목 그대로다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    const registered = () => [...registeredSymbols(kiwoom)].sort();
    await expect.poll(registered).toEqual([BALANCE_HOLDING, ETF]);
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expect(app.row.locator('[data-cell="price"]')).toContainText("35,700");
    expect(registered()).toEqual([BALANCE_HOLDING, ETF]);
  });
});

test.describe("장 마감 동시호가", () => {
  test.use({ clockStart: tradingStamp("15:25:00") });

  test("15:25 예상체결가로 바뀌었다가 종가 체결이 오면 체결가로 돌아간다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { nxtEnabled: true, lastTradeMs: tradingMs("15:19:59") });
    sendBook(app, "15:25:01", 35_700, 35_700);
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    await captureOpening(app, "closing-1525");
    await page.clock.fastForward(tradingMs("15:30:10") - scenario.now);
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    sendTrade(app, "15:30:12", 35_650, 2_600_000, PREVIOUS_CLOSE);
    await expectPriceCells(app, { price: "35,650", change: "+650", changeRate: "+1.86%" });
  });
});

test.describe("정규장 중 VI", () => {
  test.use({ clockStart: tradingStamp("10:00:00") });

  test("체결과 예상체결가가 번갈아 와도 관심종목은 체결가만 보인다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { nxtEnabled: true, lastTradeMs: tradingMs("09:59:59") });
    for (const { second, bid, price, change, changeRate } of [
      { second: 1, bid: 36_000, price: 35_450, change: "+450", changeRate: "+1.29%" },
      { second: 3, bid: 36_100, price: 35_500, change: "+500", changeRate: "+1.43%" },
    ]) {
      const cells = { price: price.toLocaleString("ko-KR"), change, changeRate };
      sendTrade(app, `10:00:0${second}`, price, 2_600_000 + second, PREVIOUS_CLOSE);
      await expectPriceCells(app, cells);
      sendBook(app, `10:00:0${second + 1}`, bid, bid);
      await expectFilledLadders(app, bid + 5, bid);
      await expectPriceCells(app, cells);
    }
  });
});

test.describe("휴대폰의 장 시작 동시호가", () => {
  test.use({ ...PHONE, clockStart: tradingStamp("08:55:00") });

  test("09:00 뒤 첫 체결 전에 다른 목록을 보고 돌아와도 예상체결가를 유지하고 첫 체결에 체결가로 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const phone = await openPhoneOpening({ page, scenario, kiwoom, hub }, "watch", { nxtEnabled: false, otherList: { name: "다른 목록", symbols: [BALANCE_HOLDING] } });
    sendBook(phone, "08:59:58", 35_700, 35_700);
    await expectPhonePrice(phone, "35,700* 예상체결", "+0.85%");
    await page.clock.fastForward(tradingMs("09:00:10") - scenario.now);
    scenario.on(
      (url) => url.pathname === "/api/quotes",
      (request) => {
        const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
        return { body: symbols.map((symbol) => ({ symbol, price: 35_400, change: 0, changeRate: 0, volume: 0, tradedMillionWon: 0, t: tradingMs("09:00:05") / 1000, source: "polled", venue: "combined" })) };
      },
    );
    const openList = async (name: string) => {
      await page.getByRole("button", { name: /^목록 고르기/ }).click();
      await page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
    };
    await openList("다른 목록");
    await expect(phone.row).toHaveCount(0);
    await expect(page.locator(`li[data-code="${BALANCE_HOLDING}"] .phone-stock-row-price`)).toHaveText("35,400");
    await openList("기본");
    await expect(phone.price).toBeVisible();
    await expect(phone.row).not.toContainText("885억");
    await expectPhonePrice(phone, "35,700* 예상체결", "+0.85%");
    sendTrade(phone, "09:00:20", 35_650, 50_000);
    await expectPhonePrice(phone, "35,650", "+0.71%");
  });

  test("휴대폰 관심종목의 당일 체결이 없는 NXT 종목도 KRX 전일 종가 기준 예상체결가와 *로 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    const phone = await openPhoneOpening({ page, scenario, kiwoom, hub }, "watch", UNTRADED_TODAY);
    sendBook(phone, "08:55:01", 35_700, 35_700, ETF, KRX_PREVIOUS_CLOSE);
    await expectPhonePrice(phone, "35,700* 예상체결", "+1.42%");
  });

  for (const { screen, label } of [{ screen: "home", label: "시장" }, { screen: "watch", label: "관심종목" }, { screen: "rank", label: "순위" }] as const) {
    for (const { name, id, options, expectedRate, tradedRate, trade } of PHONE_STOCKS) {
      test(`휴대폰 ${label} 줄의 ${name}이 예상체결가와 *로 바뀌고 첫 체결에 체결가로 돌아간다`, async ({ page, scenario, kiwoom, hub }) => {
        const phone = await openPhoneOpening({ page, scenario, kiwoom, hub }, screen, options);
        sendBook(phone, "08:55:01", 35_700, 35_700);
        await expectPhonePrice(phone, "35,700* 예상체결", expectedRate);
        await captureOpening(phone, `phone-${screen}-${id}-0855`);
        sendTrade(phone, "09:00:20", 35_650, 50_000, trade);
        await expectPhonePrice(phone, "35,650", tradedRate);
      });
    }
  }
});
