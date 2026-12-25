import type { BrowserContext, Page } from "@playwright/test";
import { showDirectMeta, test } from "./fixtures/direct-app";
import type { ApiRequest, SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { fillDaysAsked, HISTORY_CLOCK_RATE, kiwoomFillsOf, openDirectJournal } from "./fixtures/journal-direct";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import type { SyntheticGateway } from "./fixtures/vault";
import { expect, type Scenario } from "./harness";

const TRADING_DAY_MORNING = new Date("2026-12-11T10:30:00+09:00");
const TODAY = "20261211";
const YESTERDAY = "20261210";

function holdDay(kiwoom: SyntheticKiwoom, answer: ReturnType<typeof kiwoomFillsOf>, day: string): () => void {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  kiwoom.apiAnswer = (request: ApiRequest) => {
    const reply = answer(request);
    return reply !== undefined && request.body.ord_dt === day ? released.then(() => reply) : reply;
  };
  return release;
}

async function prepare(page: Page, context: BrowserContext, scenario: Scenario, gateway: SyntheticGateway, phone: boolean) {
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(context, gateway);
  const sample = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  setupOperatorJournalRoutes(scenario, sample);
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1600, height: 900 });
  return sample;
}

for (const [layout, phone] of [["데스크톱", false], ["휴대폰", true]] as const) {
  const rowId = phone ? "phone-journal-trade-row" : "journal-trade-row-005930";
  const syncId = phone ? "phone-journal-sync-status" : "journal-sync-status";

  test(`${layout} 매매 복기는 둘째 날 답이 멈춰 있어도 첫 날의 거래를 먼저 보인다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    const sample = await prepare(page, context, scenario, gateway, phone);
    const answer = kiwoomFillsOf([{ ...sample.fillDays[0]!, day: TODAY }]);
    const release = holdDay(kiwoom, answer, YESTERDAY);
    await openDirectJournal(page, kiwoom);

    await expect(page.getByTestId(rowId)).toBeVisible();
    await expect(page.getByTestId(syncId)).toBeVisible();
    await expect.poll(() => fillDaysAsked(kiwoom)).toEqual([TODAY, YESTERDAY]);

    release();
    await expect(page.getByTestId(syncId)).toHaveCount(0);
    await expect(page.getByTestId(rowId)).toBeVisible();
  });

  test(`${layout} 매매 복기는 오늘 답이 멈춰 있어도 저장된 날의 거래를 보인다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    const sample = await prepare(page, context, scenario, gateway, phone);
    const answer = kiwoomFillsOf(sample.fillDays);
    kiwoom.apiAnswer = answer;
    await openDirectJournal(page, kiwoom);
    await expect(page.getByTestId(rowId)).toBeVisible();
    await expect(page.getByTestId(syncId)).toHaveCount(0);

    const askedBefore = fillDaysAsked(kiwoom).length;
    const release = holdDay(kiwoom, answer, TODAY);
    await page.reload();

    await expect.poll(() => fillDaysAsked(kiwoom).slice(askedBefore)).toEqual([TODAY]);
    await expect(page.getByTestId(rowId)).toBeVisible();
    release();
    await expect(page.getByTestId(syncId)).toHaveCount(0);
  });
}

test("받는 중에 쓴 메모는 앞날의 매수가 도착해 첫 매수가 바뀐 뒤와 새로고침 뒤에도 보인다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const sample = await prepare(page, context, scenario, gateway, false);
  const [sampleBuy, sampleSell] = sample.fillDays[0]!.items;
  const dayMs = 24 * 3_600_000;
  const answer = kiwoomFillsOf([
    { day: YESTERDAY, items: [{ ...sampleBuy!, quantity: 10, price: 69_000 }] },
    {
      day: TODAY,
      items: [
        { ...sampleBuy!, quantity: 10, filledAtMs: sampleBuy!.filledAtMs + dayMs },
        { ...sampleSell!, filledAtMs: sampleSell!.filledAtMs + dayMs },
      ],
    },
  ]);
  const release = holdDay(kiwoom, answer, YESTERDAY);
  await openDirectJournal(page, kiwoom);

  const row = page.getByTestId("journal-trade-row-005930");
  const memo = page.getByTestId("journal-memo-input");
  const fills = page.locator(".jrn-fills");
  await row.click();
  await expect(fills).toContainText("70,000");
  await expect(fills).not.toContainText("69,000");
  const saved = page.waitForResponse((res) => res.request().method() === "PUT" && new URL(res.url()).pathname === `/v1/documents/journal/${sample.pastMonth}` && res.ok());
  await memo.fill("받는 중에 쓴 메모");
  await memo.blur();
  await saved;

  release();
  await expect(page.getByTestId("journal-sync-status")).toHaveCount(0);
  await row.click();
  await expect(fills).toContainText("69,000");
  await expect(memo).toHaveValue("받는 중에 쓴 메모");

  await page.reload();
  await row.click();
  await expect(fills).toContainText("69,000");
  await expect(memo).toHaveValue("받는 중에 쓴 메모");
});
