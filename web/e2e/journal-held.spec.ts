import type { Page } from "@playwright/test";
import type { Fill } from "../src/api/generated/contract/Fill";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { HISTORY_CLOCK_RATE, kiwoomFillsOf, kiwoomRealizedOf, openDirectJournal } from "./fixtures/journal-direct";
import type { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import type { SyntheticGateway } from "./fixtures/vault";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import { expect, type Scenario } from "./harness";

const NOW = new Date("2026-12-11T13:30:00+09:00");
const BOUGHT_DAY = "20261210";
const at = (time: string) => Date.parse(`2026-12-10T${time}+09:00`);
const fill = (orderNo: string, side: "buy" | "sell", quantity: number, price: number, time: string): Fill => ({
  orderNo, symbol: "005930", side, quantity, price, filledAtMs: at(time), venue: "krx",
});

const BOUGHT = fill("B1", "buy", 90, 70_000, "11:12:00");
const PART_SOLD = fill("S1", "sell", 10, 71_000, "11:40:00");

const balanceOf = (quantity: number, price: number) =>
  JSON.stringify({
    tot_pur_amt: "0", tot_evlt_amt: "0", tot_evlt_pl: "0",
    acnt_evlt_remn_indv_tot: quantity === 0 ? [] : [{ stk_cd: "A005930", stk_nm: "삼성전자", evltv_prft: "0", prft_rt: "0.00", pur_pric: "70000", rmnd_qty: String(quantity), trde_able_qty: String(quantity), cur_prc: String(price), crd_tp: "00" }],
    return_code: 0, return_msg: "정상",
  });

interface Rig {
  readonly page: Page;
  readonly scenario: Scenario;
  readonly kiwoom: SyntheticKiwoom;
  readonly gateway: SyntheticGateway;
}

async function openWith({ page, scenario, kiwoom, gateway }: Rig, items: readonly Fill[], heldQuantity: number, boughtDay = BOUGHT_DAY): Promise<void> {
  await page.clock.setSystemTime(NOW);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(page.context(), gateway);
  setupOperatorJournalRoutes(scenario, createJournalSampleDay(NOW.getTime()));
  const days = [{ day: boughtDay, items: [...items] }];
  const fills = kiwoomFillsOf(days);
  const realized = kiwoomRealizedOf(days, { fee: 100, tax: 1_420 });
  kiwoom.apiAnswer = (request) => (request.apiId === "kt00018" ? { body: balanceOf(heldQuantity, 72_000) } : (realized(request) ?? fills(request)));
  await openDirectJournal(page, kiwoom);
}

test("사기만 한 종목은 산 주에 보유 중으로 열리고 메모를 쓸 수 있다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openWith({ page, scenario, kiwoom, gateway }, [BOUGHT], 90);

  await expect(page.getByTestId("journal-period-label")).toHaveText("12월 7일 – 11일");
  const held = page.getByTestId("journal-held-row-005930");
  await expect(held).toContainText("90주 보유");
  await expect(page.getByTestId("journal-list-count")).toHaveText("0종목");
  await expect(page.getByRole("listbox", { name: "매매 목록" })).toContainText("보유 중지금 평가손익");
  await expect(page.getByTestId("journal-summary-net")).toContainText("0원");
  await expect(page.getByText("12.10 11:12 매수 · 90주 보유")).toBeVisible();
  await expect(page.getByTestId("journal-detail-pnl")).toContainText("평가손익");
  await page.getByTestId("journal-memo-input").fill("눌림에서 샀다");
  await expect(page.getByTestId("journal-memo-input")).toHaveValue("눌림에서 샀다");

  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(held).toHaveCount(0);
});

test("일부만 판 종목은 판 수량과 남은 수량이 따로 보이고 실현손익에는 판 것만 든다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openWith({ page, scenario, kiwoom, gateway }, [BOUGHT, PART_SOLD], 80);

  await expect(page.getByTestId("journal-held-row-005930")).toContainText("80주 보유");
  await expect(page.getByTestId("journal-trade-row-005930")).toBeVisible();
  await expect(page.getByTestId("journal-list-count")).toHaveText("1종목");
  await expect(page.getByTestId("journal-summary-net")).toContainText("+8,480원");
  await expect(page.getByText("80주 보유 · 10주 매도")).toBeVisible();
  await expect(page.getByRole("listbox", { name: "매매 목록" })).toContainText("판 종목이번 주 실현손익");

  await page.getByTestId("journal-go-analytics").click();
  await expect(page.getByTestId("income-period")).toHaveText("2026년 12월");
  await expect(page.getByTestId("income-total")).toContainText("+8,480원");
  await page.getByRole("button", { name: "보유 포함", exact: true }).click();
  const heldRow = page.getByTestId("income-row-held:005930");
  await expect(heldRow).toContainText("평가5,760,000");
  await expect(heldRow).toContainText("5,600,000");
  await expect(page.getByTestId("income-total")).not.toContainText("+8,480원");
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(page.getByTestId("income-period")).toHaveText("2026년 11월");
  await expect(page.getByRole("button", { name: "보유 포함", exact: true })).toBeDisabled();
  await expect(heldRow).toHaveCount(0);
  await page.getByTestId("journal-back-btn").click();
  await expect(page.getByTestId("journal-period-label")).toHaveText("12월 7일 – 11일");
});

test("지난달에 사서 들고 있는 종목은 그 달을 열어도 그 뒤의 체결을 확인해 보유 중으로 보인다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openWith({ page, scenario, kiwoom, gateway }, [BOUGHT], 90, "20261120");
  await expect(page.getByTestId("journal-period-label")).toHaveText("12월 7일 – 11일");
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(page.getByTestId("journal-held-row-005930")).toBeVisible();

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await rail.getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await rail.getByRole("link", { name: "매매 복기", exact: true }).click();
  await expect(page.getByTestId("journal-period-label")).toContainText("2026년 11월");
  await expect(page.getByTestId("journal-held-row-005930")).toContainText("90주 보유");
});

test("이번 달에 판 종목이 없으면 수익 현황은 마지막으로 판 달로 열고, 기간을 고른 뒤에는 그대로 둔다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openWith({ page, scenario, kiwoom, gateway }, [BOUGHT, PART_SOLD], 80, "20261020");
  await page.getByTestId("journal-go-analytics").click();
  await expect(page.getByTestId("income-period")).toHaveText("2026년 10월");
  await expect(page.getByTestId("income-total")).toContainText("+8,480원");
  await page.getByRole("button", { name: "다음 기간", exact: true }).click();
  await expect(page.getByTestId("income-period")).toHaveText("2026년 11월");
  await expect(page.getByTestId("income-total")).toContainText("0원");
  await expect(page.getByTestId("income-period")).toHaveText("2026년 11월");
});

test("이번 달 매도가 오늘뿐이고 실현손익에 아직 없어도 수익 현황은 이번 달에 머문다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.clock.setSystemTime(NOW);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(page.context(), gateway);
  setupOperatorJournalRoutes(scenario, createJournalSampleDay(NOW.getTime()));
  const earlier = { day: "20261020", items: [BOUGHT, PART_SOLD] };
  const fills = kiwoomFillsOf([earlier, { day: "20261211", items: [BOUGHT, PART_SOLD] }]);
  const realized = kiwoomRealizedOf([earlier], { fee: 100, tax: 1_420 });
  kiwoom.apiAnswer = (request) => (request.apiId === "kt00018" ? { body: balanceOf(0, 72_000) } : (realized(request) ?? fills(request)));
  await openDirectJournal(page, kiwoom);
  await page.goto("/journal/analytics");
  await expect(page.getByTestId("income-row-2026-12-11")).toBeVisible();
  await expect(page.getByTestId("income-period")).toHaveText("2026년 12월");
});

test("잔고에 없는 종목은 보유 중으로 보이지 않는다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openWith({ page, scenario, kiwoom, gateway }, [BOUGHT], 0);
  await expect(page.getByTestId("journal-period-label")).toHaveText("12월 7일 – 11일");
  await expect(page.getByTestId("journal-sync-status")).toHaveCount(0);
  await expect(page.getByTestId("journal-empty-state")).toBeVisible();
  await expect(page.getByTestId("journal-held-row-005930")).toHaveCount(0);
});

test("휴대폰에서도 보유 중인 종목이 위에 보이고 거래 시트가 열린다", async ({ page, scenario, kiwoom, gateway }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWith({ page, scenario, kiwoom, gateway }, [BOUGHT, PART_SOLD], 80);
  await expect(page.getByTestId("phone-journal-held-heading")).toHaveText("보유 중 1건");
  await expect(page.getByTestId("phone-journal-trade-row")).toHaveCount(1);
  await page.getByTestId("phone-journal-held-row").click();
  const sheet = page.getByTestId("phone-journal-trade-sheet");
  await expect(sheet).toContainText("함께 산 10주는 팔았습니다");
  await expect(sheet).toContainText(/평단\s*70,000/);
  await expect(sheet).toContainText(/지금 값\s*72,000/);
});
