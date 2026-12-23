import { test, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { captureOpening, expectFilledLadders, expectPriceCells, openOpening, sendBook } from "./fixtures/krx-only-opening";

test.describe("장 시작 동시호가의 NXT 거래 종목", () => {
  test.use({ clockStart: tradingStamp("08:55:00") });

  test("08:55 직결 호가의 예상체결가가 관심종목 현재가·전일대비·등락률을 움직이고 다음 예상체결가로 다시 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { nxtEnabled: true, lastTradeMs: tradingMs("08:49:59") });
    await expectPriceCells(app, { price: "35,400", change: "+400", changeRate: "+1.14%" });
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectFilledLadders(app, 35_705, 35_700);
    await captureOpening(app, "nxt-opening-book");
    await expectPriceCells(app, { price: "35,700*", change: "+700", changeRate: "+2.00%" });
    await captureOpening(app, "nxt-opening-0855");
    sendBook(app, "08:55:02", 35_350, 35_350);
    await expectPriceCells(app, { price: "35,350*", change: "+350", changeRate: "+1.00%" });
  });
});
