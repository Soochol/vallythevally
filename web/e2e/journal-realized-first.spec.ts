import { showDirectMeta, test } from "./fixtures/direct-app";
import { fillDaysAsked, HISTORY_CLOCK_RATE, kiwoomFillsOf, kiwoomRealizedOf, openDirectJournal } from "./fixtures/journal-direct";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import { expect } from "./harness";

const TRADING_DAY_MORNING = new Date("2026-12-11T10:30:00+09:00");
const TODAY = "20261211";
const YESTERDAY = "20261210";
const SOLD_DAY = "20261203";
const COST = { fee: 310, tax: 2_880 };

for (const [layout, phone] of [["데스크톱", false], ["휴대폰", true]] as const) {
  test(`${layout} 매매 복기는 체결 내역보다 먼저 손익을 보이고 고른 날의 체결부터 받는다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.clock.setSystemTime(TRADING_DAY_MORNING);
    gateway.engineClockRate = HISTORY_CLOCK_RATE;
    await showDirectMeta(context, gateway);
    const sample = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
    setupOperatorJournalRoutes(scenario, sample);
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1600, height: 900 });

    const soldDays = [{ ...sample.fillDays[0]!, day: SOLD_DAY }];
    const signed = (side: "buy" | "sell") => soldDays[0]!.items.filter((fill) => fill.side === side).reduce((sum, fill) => sum + fill.price * fill.quantity, 0);
    const net = signed("sell") - signed("buy") - COST.fee - COST.tax;
    const fills = kiwoomFillsOf(soldDays);
    const realized = kiwoomRealizedOf(soldDays, COST);
    const releases = new Map<string, () => void>();
    const held = new Map([TODAY, SOLD_DAY].map((day) => [day, new Promise<void>((resolve) => releases.set(day, resolve))]));
    kiwoom.apiAnswer = (request) => {
      const reply = realized(request) ?? fills(request);
      const wait = request.apiId === "kt00007" ? held.get(request.body.ord_dt ?? "") : undefined;
      return wait !== undefined && reply !== undefined ? wait.then(() => reply) : reply;
    };
    await openDirectJournal(page, kiwoom);

    const total = page.getByTestId(phone ? "phone-journal-hero" : "journal-summary-net");
    const sale = page.getByTestId(phone ? "phone-journal-sale-row" : "journal-sale-row-005930");
    const trade = page.getByTestId(phone ? "phone-journal-trade-row" : "journal-trade-row-005930");
    const syncing = page.getByTestId(phone ? "phone-journal-sync-status" : "journal-sync-status");
    const shownNet = `${net > 0 ? "+" : "−"}${Math.abs(net).toLocaleString("ko-KR")}원`;
    await expect(total).toContainText(shownNet);
    await expect(sale).toBeVisible();
    await expect(syncing).toBeVisible();
    await expect(trade).toHaveCount(0);
    expect(fillDaysAsked(kiwoom)).toEqual([TODAY]);

    await sale.click();
    if (!phone) await expect(page.getByTestId("journal-sale-detail")).toBeVisible();
    releases.get(TODAY)!();
    await expect.poll(() => fillDaysAsked(kiwoom)).toEqual([TODAY, SOLD_DAY]);

    releases.get(SOLD_DAY)!();
    await expect(trade).toBeVisible();
    await expect(sale).toHaveCount(0);
    await expect.poll(() => fillDaysAsked(kiwoom)).toContain(YESTERDAY);
    await expect(syncing).toHaveCount(0);
    await expect(total).toContainText(shownNet);
  });
}
