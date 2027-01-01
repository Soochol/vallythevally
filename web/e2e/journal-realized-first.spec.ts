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
    if (phone) {
      await page.getByTestId("phone-journal-period-trigger").click();
      await page.getByRole("dialog").getByRole("button", { name: "월", exact: true }).click();
      await page.keyboard.press("Escape");
    } else {
      await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
    }

    const total = page.getByTestId(phone ? "phone-journal-hero" : "journal-summary-net");
    const sale = page.getByTestId(phone ? "phone-journal-sale-row" : "journal-sale-row-005930");
    const trade = page.getByTestId(phone ? "phone-journal-trade-row" : "journal-trade-row-005930");
    const syncing = page.getByTestId(phone ? "phone-journal-sync-status" : "journal-sync-status");
    const shownNet = `${net > 0 ? "+" : "−"}${Math.abs(net).toLocaleString("ko-KR")}원`;
    await expect(total).toContainText(shownNet);
    await expect(sale).toBeVisible();
    await expect(syncing).toBeVisible();
    await expect(trade).toHaveCount(0);
    expect([...new Set(fillDaysAsked(kiwoom))]).toEqual([TODAY]);

    await sale.click();
    if (!phone) await expect(page.getByTestId("journal-sale-detail")).toBeVisible();
    releases.get(TODAY)!();
    await expect.poll(() => [...new Set(fillDaysAsked(kiwoom))]).toEqual([TODAY, SOLD_DAY]);

    releases.get(SOLD_DAY)!();
    await expect(trade).toBeVisible();
    await expect(sale).toHaveCount(0);
    await expect.poll(() => fillDaysAsked(kiwoom)).toContain(YESTERDAY);
    await expect(syncing).toHaveCount(0);
    await expect(total).toContainText(shownNet);
  });
}

for (const [layout, phone] of [["데스크톱", false], ["휴대폰", true]] as const) {
  test(`${layout} 매매 복기의 전체 기간은 손익을 먼저 보이고 체결은 누른 거래와 모두 받기를 눌렀을 때만 받는다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.clock.setSystemTime(TRADING_DAY_MORNING);
    gateway.engineClockRate = HISTORY_CLOCK_RATE;
    await showDirectMeta(context, gateway);
    const sample = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
    setupOperatorJournalRoutes(scenario, sample);
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1600, height: 900 });
    const soldDays = ["20260205", "20260604"].map((day) => ({ ...sample.fillDays[0]!, day }));
    const amount = (side: "buy" | "sell") => soldDays.flatMap(({ items }) => items).filter((fill) => fill.side === side).reduce((sum, fill) => sum + fill.price * fill.quantity, 0);
    const net = amount("sell") - amount("buy") - (COST.fee + COST.tax) * soldDays.length;
    const fills = kiwoomFillsOf(soldDays);
    const realized = kiwoomRealizedOf(soldDays, COST);
    kiwoom.apiAnswer = (request) => realized(request) ?? fills(request);
    await openDirectJournal(page, kiwoom);

    if (phone) {
      await page.getByTestId("phone-journal-period-trigger").click();
      await page.getByRole("dialog").getByRole("button", { name: "전체", exact: true }).click();
      await page.keyboard.press("Escape");
    } else {
      await page.getByRole("radio", { name: "전체", exact: true }).or(page.getByRole("button", { name: "전체", exact: true })).first().click();
    }
    const total = page.getByTestId(phone ? "phone-journal-hero" : "journal-summary-net");
    const shownNet = `+${net.toLocaleString("ko-KR")}원`;
    await expect(total).toContainText(shownNet);
    const sales = page.getByTestId(phone ? "phone-journal-sale-row" : "journal-sale-row-005930");
    await expect(sales).toHaveCount(phone ? 2 : 1);
    const askAll = page.getByTestId("journal-all-fills");
    await expect(askAll).toBeVisible();
    const askedBefore = (day: string) => fillDaysAsked(kiwoom).filter((asked) => asked < day);
    expect(askedBefore("20261001")).toEqual([]);

    await sales.first().click();
    await expect(page.getByTestId(phone ? "phone-journal-trade-row" : "journal-trade-row-005930")).toBeVisible();
    await expect(sales).toHaveCount(phone ? 1 : 0);
    await expect(total).toContainText(shownNet);
    await expect.poll(() => askedBefore("20261001").length).toBe(phone ? 11 : 22);
    expect(askedBefore("20260521").length).toBe(phone ? 0 : 11);
    if (!phone) await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "2");

    await askAll.click();
    await expect.poll(() => askedBefore("20261001").length).toBeGreaterThan(22);
    await expect(askAll).toHaveCount(0);
    await expect(total).toContainText(shownNet);
  });
}

test("수익 현황은 체결을 받기 전에 실현손익으로 손익과 월별 표를 그리고 건수는 비운다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(context, gateway);
  const sample = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  setupOperatorJournalRoutes(scenario, sample);
  await page.setViewportSize({ width: 1600, height: 900 });
  const soldDays = [{ ...sample.fillDays[0]!, day: "20260604" }];
  const fills = kiwoomFillsOf(soldDays);
  const realized = kiwoomRealizedOf(soldDays, COST);
  kiwoom.apiAnswer = (request) => realized(request) ?? fills(request);
  await openDirectJournal(page, kiwoom);
  await page.goto("/journal/analytics");
  await expect(page.getByTestId("income-period")).toHaveText("2026년 6월");
  await page.getByRole("button", { name: "월간", exact: true }).click();
  const net = 20 * 2_000 - COST.fee - COST.tax;
  await expect(page.getByTestId("income-total")).toContainText(`+${net.toLocaleString("ko-KR")}원`);
  await expect(page.getByTestId("income-row-2026-06-01")).toContainText(net.toLocaleString("ko-KR"));
  await expect(page.getByTestId("income-row-2026-06-01")).toContainText("—");
  await expect(page.getByTestId("journal-all-fills")).toBeVisible();
  const openedMonthAndBuys = (day: string) => day >= "20260501" && day < "20260701";
  expect(fillDaysAsked(kiwoom).filter((day) => day < "20261001" && !openedMonthAndBuys(day))).toEqual([]);
});

test("키움 계좌는 오래된 기간의 손익도 묻는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(context, gateway);
  const sample = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  setupOperatorJournalRoutes(scenario, sample);
  await page.setViewportSize({ width: 1600, height: 900 });
  const soldDays = [{ ...sample.fillDays[0]!, day: "20190514" }];
  const fills = kiwoomFillsOf(soldDays);
  const realized = kiwoomRealizedOf(soldDays, COST);
  kiwoom.apiAnswer = (request) => realized(request) ?? fills(request);
  await openDirectJournal(page, kiwoom);
  await page.getByTestId("journal-go-analytics").click();
  await page.getByTestId("income-period").click();
  const picker = page.getByRole("dialog", { name: "기간 고르기" });
  for (let year = 2026; year > 2019; year -= 1) await picker.getByRole("button", { name: "이전 해" }).click();
  await picker.getByRole("button", { name: "2019년 5월" }).click();
  await expect(page.getByTestId("income-row-2019-05-14")).toBeVisible();
  await expect(page.getByTestId("income-total")).not.toHaveText("—");
});

test("매매복기에서 고른 긴 기간은 실현손익부터 보이고 체결은 묻지 않는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(context, gateway);
  const sample = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  setupOperatorJournalRoutes(scenario, sample);
  await page.setViewportSize({ width: 1600, height: 900 });
  const soldDays = [{ ...sample.fillDays[0]!, day: "20240514" }];
  const fills = kiwoomFillsOf(soldDays);
  const realized = kiwoomRealizedOf(soldDays, COST);
  kiwoom.apiAnswer = (request) => realized(request) ?? fills(request);
  await openDirectJournal(page, kiwoom);
  await page.getByTestId("journal-period-label").click();
  const picker = page.getByRole("dialog", { name: "기간 고르기" });
  await picker.getByRole("textbox", { name: "시작 날짜" }).fill("240301");
  await page.keyboard.press("Enter");
  await picker.getByRole("textbox", { name: "끝 날짜" }).fill("260630");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("journal-period-label")).toHaveText("2024.3.1 – 2026.6.30");
  await expect(page.getByRole("listbox", { name: "매매 목록" }).getByRole("option", { name: /삼성전자.*체결 내역 없음/ })).toBeVisible();
  expect(fillDaysAsked(kiwoom).filter((day) => day < "20260101")).toEqual([]);
});
