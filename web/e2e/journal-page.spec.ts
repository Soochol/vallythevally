import type { BrowserContext, Locator, Page } from "@playwright/test";
import { installChartProbe } from "./chart-probe";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { fillDaysAsked, HISTORY_CLOCK_RATE, openDirectJournal } from "./fixtures/journal-direct";
import type { ApiRequest, SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import type { SyntheticGateway } from "./fixtures/vault";
import { expect, fixedWait, type Scenario } from "./harness";
import { PATTERN_AXES } from "../src/features/journal-page/journalPatternConditions";
import { PHONE, PHONE_LANDSCAPE, expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, phoneView } from "./phone";

interface HistoryDayFixture {
  readonly day: string;
  readonly executions: readonly {
    readonly orderNo: string;
    readonly code: string;
    readonly name: string;
    readonly side: "buy" | "sell";
    readonly quantity: number;
    readonly price: number;
    readonly time: string;
    readonly venue: "krx" | "nxt" | "combined";
  }[];
}

const DEFAULT_TODAY_DAYS: readonly HistoryDayFixture[] = [
  {
    day: "2026-11-02",
    executions: [
      { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx" },
      { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_000, time: "09:22:00", venue: "krx" },
      { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 200_000, time: "11:45:00", venue: "krx" },
      { orderNo: "B3", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 198_000, time: "12:02:00", venue: "krx" },
      { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 20, price: 195_000, time: "12:35:00", venue: "krx" },
    ],
  },
];

const MULTI_PERIOD_TODAY = "2026-03-17";
const MULTI_PERIOD_NOW = new Date("2026-03-17T10:30:00+09:00");
const MULTI_PERIOD_OLDEST = "20251231";

const MULTI_PERIOD_DAYS: readonly HistoryDayFixture[] = [
  {
    day: "2025-12-31",
    executions: [
      { orderNo: "Y0B1", code: "035420", name: "NAVER", side: "buy", quantity: 5, price: 180_000, time: "09:10:00", venue: "krx" },
      { orderNo: "Y0S1", code: "035420", name: "NAVER", side: "sell", quantity: 5, price: 190_000, time: "10:15:00", venue: "krx" },
    ],
  },
  {
    day: "2026-01-15",
    executions: [
      { orderNo: "M3B1", code: "005380", name: "현대차", side: "buy", quantity: 10, price: 240_000, time: "09:08:00", venue: "krx" },
      { orderNo: "M3S1", code: "005380", name: "현대차", side: "sell", quantity: 10, price: 252_000, time: "09:42:00", venue: "krx" },
    ],
  },
  {
    day: "2026-02-12",
    executions: [
      { orderNo: "M10B1", code: "042700", name: "한미반도체", side: "buy", quantity: 10, price: 110_000, time: "09:12:00", venue: "krx" },
      { orderNo: "M10S1", code: "042700", name: "한미반도체", side: "sell", quantity: 10, price: 116_000, time: "10:05:00", venue: "krx" },
    ],
  },
  {
    day: "2026-03-05",
    executions: [
      { orderNo: "N5B1", code: "064350", name: "현대로템", side: "buy", quantity: 20, price: 60_000, time: "09:06:00", venue: "krx" },
      { orderNo: "N5S1", code: "064350", name: "현대로템", side: "sell", quantity: 20, price: 62_500, time: "09:28:00", venue: "krx" },
    ],
  },
  {
    day: "2026-03-16",
    executions: [
      { orderNo: "W1B1", code: "012450", name: "한화에어로스페이스", side: "buy", quantity: 4, price: 350_000, time: "09:15:00", venue: "krx" },
      { orderNo: "W1S1", code: "012450", name: "한화에어로스페이스", side: "sell", quantity: 4, price: 360_000, time: "10:20:00", venue: "krx" },
    ],
  },
  {
    day: MULTI_PERIOD_TODAY,
    executions: DEFAULT_TODAY_DAYS[0]!.executions,
  },
];

const RICH_DAYS: readonly HistoryDayFixture[] = [
  {
    day: "2026-11-02",
    executions: [
      { orderNo: "T1B", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:00", venue: "krx" },
      { orderNo: "T1S", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_500, time: "09:15:00", venue: "krx" },
      { orderNo: "T2B", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 200_000, time: "09:10:00", venue: "krx" },
      { orderNo: "T2S", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 204_000, time: "09:25:00", venue: "krx" },
      { orderNo: "T3B1", code: "042700", name: "한미반도체", side: "buy", quantity: 10, price: 110_000, time: "09:35:00", venue: "krx" },
      { orderNo: "T3B2", code: "042700", name: "한미반도체", side: "buy", quantity: 10, price: 112_000, time: "09:42:00", venue: "krx" },
      { orderNo: "T3S", code: "042700", name: "한미반도체", side: "sell", quantity: 20, price: 116_000, time: "10:10:00", venue: "krx" },
      { orderNo: "T4B1", code: "035420", name: "NAVER", side: "buy", quantity: 5, price: 180_000, time: "10:05:00", venue: "krx" },
      { orderNo: "T4B2", code: "035420", name: "NAVER", side: "buy", quantity: 5, price: 182_000, time: "10:15:00", venue: "krx" },
      { orderNo: "T4S", code: "035420", name: "NAVER", side: "sell", quantity: 10, price: 178_000, time: "10:40:00", venue: "krx" },
      { orderNo: "T5B1", code: "005380", name: "현대차", side: "buy", quantity: 5, price: 240_000, time: "11:40:00", venue: "krx" },
      { orderNo: "T5B2", code: "005380", name: "현대차", side: "buy", quantity: 5, price: 236_000, time: "11:55:00", venue: "krx" },
      { orderNo: "T5S", code: "005380", name: "현대차", side: "sell", quantity: 10, price: 230_000, time: "13:10:00", venue: "krx" },
      { orderNo: "T6B", code: "064350", name: "현대로템", side: "buy", quantity: 20, price: 60_000, time: "13:40:00", venue: "krx" },
      { orderNo: "T6S", code: "064350", name: "현대로템", side: "sell", quantity: 20, price: 59_000, time: "14:20:00", venue: "krx" },
      { orderNo: "T7B", code: "012450", name: "한화에어로스페이스", side: "buy", quantity: 4, price: 350_000, time: "14:05:00", venue: "krx" },
      { orderNo: "T7S", code: "012450", name: "한화에어로스페이스", side: "sell", quantity: 4, price: 358_000, time: "14:50:00", venue: "krx" },
      { orderNo: "T8B", code: "328130", name: "루닛", side: "buy", quantity: 15, price: 54_000, time: "15:21:00", venue: "krx" },
      { orderNo: "T8S", code: "328130", name: "루닛", side: "sell", quantity: 15, price: 54_800, time: "15:28:00", venue: "krx" },
    ],
  },
];

const JOURNAL_NOW = new Date("2026-11-02T10:30:00+09:00");

function kt00007Answer(days: readonly HistoryDayFixture[], oldestCompact?: string): (request: ApiRequest) => { body: string } | undefined {
  const byDay = new Map(days.map((entry) => [entry.day.replaceAll("-", ""), entry.executions]));
  return (request) => {
    if (request.apiId !== "kt00007") return undefined;
    const day = request.body.ord_dt ?? "";
    if (oldestCompact !== undefined && day < oldestCompact) {
      return { body: JSON.stringify({ return_code: 20, return_msg: "[2000](500001:조회 기간 초과)" }) };
    }
    const items = byDay.get(day) ?? [];
    return {
      body: JSON.stringify({
        acnt_ord_cntr_prps_dtl: items.map((ex, index) => ({
          ord_no: String(index + 1).padStart(7, "0"),
          stk_cd: `A${ex.code}`,
          io_tp_nm: ex.side === "buy" ? "+매수" : "-매도",
          cntr_qty: String(ex.quantity),
          cntr_uv: String(ex.price),
          cnfm_tm: ex.time,
          dmst_stex_tp: ex.venue === "nxt" ? "NXT" : ex.venue === "combined" ? "SOR" : "KRX",
        })),
        return_code: 0,
        return_msg: "정상",
      }),
    };
  };
}

async function setupDirectJournal(
  page: Page,
  context: BrowserContext,
  scenario: Scenario,
  kiwoom: SyntheticKiwoom,
  gateway: SyntheticGateway,
  days: readonly HistoryDayFixture[] = DEFAULT_TODAY_DAYS,
  now: Date = JOURNAL_NOW,
  oldestCompact?: string,
): Promise<void> {
  await page.clock.setSystemTime(now);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(context, gateway);
  const symbols = new Map<string, string>();
  for (const day of days) {
    for (const ex of day.executions) symbols.set(ex.code, ex.name);
  }
  for (const [code, name] of symbols) {
    scenario.on((url) => url.pathname === `/api/symbols/${code}`, () => ({
      body: { code, name, kind: "common", market: "kospi", nxtEnabled: true },
    }));
  }
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/(program-series|micro-events)$/.test(url.pathname), () => ({
    status: 404,
    body: { error: { code: "not_found", message: "자료 없음" } },
  }));
  kiwoom.apiAnswer = kt00007Answer(days, oldestCompact);
  await openDirectJournal(page, kiwoom);
  await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
  await expect(
    page
      .getByTestId("journal-list-count")
      .or(page.getByTestId("phone-journal-list-heading"))
      .or(page.getByRole("button", { name: "다시 시도" })),
  ).toBeVisible();
  const retry = page.getByRole("button", { name: "다시 시도" });
  if (await retry.isVisible()) await retry.click();
}

test("/journal에서 타점 복기 스튜디오와 어디서 벌고 잃었나가 즉시 필터 연동된다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway);

  await expect(page.getByTestId("journal-page")).toBeVisible();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");
  await expect(page.getByTestId("journal-candle-chart")).toBeVisible();
  await expect(page.getByTestId("journal-where-section")).toBeVisible();
  await expect(page.getByTestId("journal-chart-ribbon")).toBeVisible();
  await expect(page.getByTestId("journal-chart-strip")).toBeVisible();
  await expect(page.getByTestId("journal-chart-mirror")).toBeVisible();
  await expect(page.getByTestId("journal-where-tags-card")).toBeVisible();
  await expect(page.getByTestId("journal-where-symbols-card")).toHaveCount(0);

  await page.getByTestId("journal-ribbon-slot-1").hover();
  await expect(page.getByTestId("journal-where-tooltip")).toContainText("장초반");

  await page.getByTestId("journal-ribbon-slot-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-token-slot")).toBeVisible();
  await expect(page.getByTestId("journal-where-jump-top")).toContainText("1건");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");

  await page.getByRole("group", { name: "매매시간 차트" }).getByRole("button", { name: "산 시각과 판 시각", exact: true }).click();
  await expect(page.getByTestId("journal-chart-matrix")).toBeVisible();
  await page.getByTestId("journal-matrix-cell-1-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-token-matrixCell")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");

  await page.getByRole("group", { name: "보유기간 차트" }).getByRole("button", { name: "한 건씩", exact: true }).click();
  await expect(page.getByTestId("journal-chart-scatter")).toBeVisible();

  await page.getByTestId("journal-memo-input").fill("시초 거래대금 돌파 확인");
  await expect(page.getByTestId("journal-memo-input")).toHaveValue("시초 거래대금 돌파 확인");

  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "일봉", exact: true }).click();
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-tf", "D");
});

test("어디서 벌고 잃었나는 표본이 8건 이상이면 기대값 지도를 기본 표시하고 방식·보유 카드 필터를 연동한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, RICH_DAYS);

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");
  await expect(page.getByTestId("journal-chart-quad")).toBeVisible();
  await expect(page.getByTestId("journal-where-style-auto-note")).toHaveCount(0);
  await expect(page.getByTestId("journal-where-time-conclusion")).not.toBeEmpty();
  await expect(page.getByTestId("journal-where-style-conclusion")).not.toBeEmpty();
  await expect(page.getByTestId("journal-where-hold-conclusion")).not.toBeEmpty();

  await expect(page.getByTestId("journal-where-time-card").getByTestId(/journal-time-row-/)).toHaveCount(8);
  await expect(page.getByTestId("journal-where-hold-card").getByTestId("journal-hold-row-5")).toContainText("–");
  await expect(page.getByTestId("journal-where-hold-card").getByTestId("journal-hold-row-5")).toBeDisabled();

  await page.getByTestId("journal-style-card-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");
  await expect(page.getByTestId("journal-token-style")).toBeVisible();
  await expect(page.getByTestId("journal-where-style-card").getByTestId("journal-filtered-results")).toContainText("고른 매매 2건");

  await page.getByRole("group", { name: "진입방식 차트" }).getByRole("button", { name: "한 건씩", exact: true }).click();
  await expect(page.getByTestId("journal-chart-strip")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");

  await page.getByTestId("journal-mirror-hold-1").click();
  await expect(page.getByTestId("journal-token-hold")).toBeVisible();
});

test("/journal과 /journal/analytics 2페이지가 분리되어 오가며 날짜·행 클릭 시 복기로 점프한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway);

  await page.getByTestId("journal-go-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("journal-analytics-view")).toBeVisible();
  await expect(page.getByTestId("journal-where-section")).toHaveCount(0);

  const afterCostText = await page.getByTestId("analytics-net-pnl").innerText();
  await page.getByTestId("analytics-cost-switch").click();
  await expect(page.getByTestId("analytics-net-pnl")).not.toHaveText(afterCostText);
  await page.getByTestId("analytics-cost-switch").click();

  await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "달력", exact: true }).click();
  await page.getByTestId("analytics-cal-day-2026-11-02").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-period-label")).toContainText("2026.11.02");

  await page.getByTestId("journal-go-analytics").click();
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "종목별 표", exact: true }).click();
  await page.getByTestId("analytics-table-row-005930").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
});

test("/journal과 /journal/analytics에서 과거 기간(주·월·이전월·년·전체) 체결이 모두 조회된다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, MULTI_PERIOD_DAYS, MULTI_PERIOD_NOW, MULTI_PERIOD_OLDEST);
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 4건");
  await expect(page.getByTestId("journal-trade-row-064350")).toBeVisible();
  await expect(page.getByTestId("journal-trade-row-012450")).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 3건");
  await expect(page.getByTestId("journal-trade-row-012450")).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(page.getByTestId("journal-period-label")).toContainText("2026년 2월");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-trade-row-042700")).toBeVisible();
  expect(fillDaysAsked(kiwoom)).toContain("20260212");

  await page.getByTestId("journal-go-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("analytics-period-label")).toContainText("2026년 2월");

  await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "달력", exact: true }).click();
  await expect(page.getByTestId("analytics-cal-day-2026-02-12")).toContainText("1건");

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
  await expect(page.getByTestId("analytics-period-label")).toContainText("2026년");
  await expect(page.getByTestId("period-pnl-row-2026-01")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("period-pnl-row-2026-02")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-03")).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await expect(page.getByTestId("period-pnl-row-2025-12")).toBeVisible({ timeout: 30_000 });
  expect(fillDaysAsked(kiwoom)).toContain("20251231");

  await page.getByTestId("period-pnl-jump-2025-12").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-period-label")).toContainText("2025년 12월");
  await expect(page.getByTestId("journal-trade-row-035420")).toBeVisible();
});

test("/journal 상단 S1 요약 띠가 기간 탭별 전체 실현손익·매수/매도·거래/승률·스파크라인과 전체 기간 안내를 보인다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, MULTI_PERIOD_DAYS, MULTI_PERIOD_NOW, MULTI_PERIOD_OLDEST);
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();

  const band = page.getByTestId("journal-summary-band");
  await expect(band).toBeVisible();
  await expect(band).not.toContainText("대비");
  await expect(band).not.toContainText("최근 365일 + 저장분");
  await expect(page.getByTestId("journal-summary-trades")).toContainText("4건");
  await expect(page.getByTestId("journal-summary-volume")).toContainText("매수 · 매도");
  const dayBars = page.getByTestId("journal-summary-spark");
  await expect(dayBars.getByRole("button", { name: /^3\.16 .*1건$/ })).toBeEnabled();
  await expect(dayBars.getByRole("button", { name: /^3\.04 .*0건$/ })).toBeDisabled();
  await dayBars.getByRole("button", { name: /^3\.16 / }).click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-token-day")).toContainText("3.16");
  await page.getByTestId("journal-token-day").click();

  const monthNet = await page.getByTestId("journal-summary-net").innerText();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "일", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("2건");
  await expect(page.getByTestId("journal-summary-net")).not.toHaveText(monthNet);

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("3건");

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("6건", { timeout: 30_000 });

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("7건", { timeout: 30_000 });
  await expect(band).toContainText("최근 365일 + 저장분");

  await page.getByTestId("journal-go-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("period-pnl-section")).toBeVisible();
});

test("/journal/analytics 기간별 손익 표가 년→월→주→일→/journal 드릴다운·빵부스러기·정렬·빈 기간·접기를 지원한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, MULTI_PERIOD_DAYS, MULTI_PERIOD_NOW, MULTI_PERIOD_OLDEST);
  await page.getByTestId("journal-go-analytics").click();

  const section = page.getByTestId("period-pnl-section");
  await expect(section).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await expect(section).toContainText("최근 365일 + 저장분");

  await page.getByRole("group", { name: "기간 묶음 단위" }).getByRole("button", { name: "년별", exact: true }).click();
  await expect(page.getByTestId("period-pnl-row-2026")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("period-pnl-row-2025")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("period-pnl-total")).toContainText("7건", { timeout: 30_000 });
  await expect(page.getByTestId("period-pnl-avg")).toContainText("행 평균 (2개 기간)");

  await page.getByTestId("period-pnl-sort-pnl").click();
  await page.getByTestId("period-pnl-col-rr").click();
  await expect(section.locator("thead")).toContainText("손익비");

  await page.getByTestId("period-pnl-row-2026").click();
  await expect(page.getByTestId("period-pnl-crumbs")).toContainText("2026년");
  await expect(page.getByTestId("period-pnl-row-2026-03")).toBeVisible();

  await page.getByTestId("period-pnl-row-2026-03").click();
  await expect(page.getByTestId("period-pnl-crumbs")).toContainText("2026년 3월");
  await expect(page.getByTestId("period-pnl-row-2026-03-16")).toContainText("진행 중");
  await expect(page.getByTestId("period-pnl-row-2026-03-02")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-03-09")).toHaveCount(0);

  await page.getByTestId("period-pnl-empty-toggle").click();
  await expect(page.getByTestId("period-pnl-row-2026-03-09")).toBeVisible();
  await page.getByTestId("period-pnl-empty-toggle").click();
  await expect(page.getByTestId("period-pnl-row-2026-03-09")).toHaveCount(0);

  await page.getByTestId("period-pnl-row-2026-03-16").click();
  await expect(page.getByTestId("period-pnl-row-2026-03-17")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-03-16")).toBeVisible();

  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("period-pnl-row-2026-03-16")).toBeVisible();

  await page.getByTestId("period-pnl-crumb-0").click();
  await expect(page.getByTestId("period-pnl-row-2025")).toBeVisible();

  await page.getByTestId("period-pnl-collapse").click();
  await expect(page.getByTestId("period-pnl-row-2025")).toHaveCount(0);
  await page.getByTestId("period-pnl-collapse").click();
  await expect(page.getByTestId("period-pnl-row-2025")).toBeVisible();

  await page.getByTestId("period-pnl-row-2026").click();
  await page.getByTestId("period-pnl-row-2026-03").click();
  await page.getByTestId("period-pnl-row-2026-03-16").click();
  await page.getByTestId("period-pnl-row-2026-03-17").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-period-label")).toContainText("2026.03.17");
});

test("장기 과거 기간이 나눠 동기화되면 자동으로 이어 받아 과거 거래를 채운다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, MULTI_PERIOD_DAYS, MULTI_PERIOD_NOW, MULTI_PERIOD_OLDEST);
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 4건");
  const beforeYear = fillDaysAsked(kiwoom).length;

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 6건", { timeout: 30_000 });
  await expect(page.getByTestId("journal-trade-row-005380")).toBeVisible();
  expect(fillDaysAsked(kiwoom).length - beforeYear).toBeGreaterThan(20);
});

test("매매복기 차트가 1·3·5·10분·일봉을 모두 지원하고 왼쪽 스크롤 시 과거 봉을 제한 없이 이어 받는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const periodsRequested: string[] = [];
  const beforeRequested: string[] = [];

  const baseT = Math.floor(Date.parse("2026-11-02T09:00:00+09:00") / 1000);
  const makeMinuteBars = (start: number, stepSec: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      t: start + i * stepSec,
      o: 70_000 + (i % 5) * 100,
      h: 72_200,
      l: 69_800,
      c: 71_000 + (i % 4) * 100,
      v: 1_200 + i * 10,
      s: "query" as const,
    }));

  scenario.on(
    (url) => url.pathname === "/api/bars",
    (request) => {
      const url = new URL(request.url());
      const symbol = url.searchParams.get("symbol") ?? "005930";
      const venue = url.searchParams.get("venue") ?? "krx";
      const period = url.searchParams.get("period") ?? "1m";
      const before = url.searchParams.get("before");
      periodsRequested.push(period);
      const stepSec =
        period === "D" ? 86_400 : period === "10m" ? 600 : period === "5m" ? 300 : period === "3m" ? 180 : 60;
      if (before !== null) {
        beforeRequested.push(before);
        const beforeNum = Number(before);
        return {
          status: 200,
          body: {
            symbol,
            venue,
            period,
            bars: makeMinuteBars(beforeNum - 60 * stepSec, stepSec, 60),
            current: null,
            nextBefore: null,
            seq: 1,
          },
        };
      }
      const firstT = baseT - 20 * stepSec;
      return {
        status: 200,
        body: {
          symbol,
          venue,
          period,
          bars: makeMinuteBars(firstT, stepSec, 60),
          current: null,
          nextBefore: firstT,
          seq: 1,
        },
      };
    },
  );

  await setupDirectJournal(page, context, scenario, kiwoom, gateway);
  const chart = page.getByTestId("journal-candle-chart");
  await expect(chart).toBeVisible();

  const tfButtons = page.getByRole("group", { name: "봉 주기" });
  for (const [label, tf, period] of [
    ["1분", "1", "1m"],
    ["3분", "3", "3m"],
    ["5분", "5", "5m"],
    ["10분", "10", "10m"],
    ["일봉", "D", "D"],
  ] as const) {
    await tfButtons.getByRole("button", { name: label, exact: true }).click();
    await expect(chart).toHaveAttribute("data-tf", tf);
    await expect(chart).toHaveAttribute("data-period", period);
    await expect.poll(() => periodsRequested).toContain(period);
  }

  await tfButtons.getByRole("button", { name: "1분", exact: true }).click();
  await expect(chart).toHaveAttribute("data-bar-count", "120");
  expect(beforeRequested.length).toBeGreaterThan(0);

  const initialFrom = Number(await chart.getAttribute("data-visible-from"));
  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  const cx = box!.x + box!.width * 0.5;
  const cy = box!.y + box!.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 220, cy, { steps: 8 });
  await page.mouse.up();

  await expect.poll(async () => Number(await chart.getAttribute("data-visible-from"))).toBeLessThan(initialFrom);
});

test("과거일 분봉 점프가 비어 있으면 당일 봉이나 합성 봉을 그리지 않고 안내를 띄우며, 월 경계 스윙 거래도 표시한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const crossMonthDays: readonly HistoryDayFixture[] = [
    {
      day: "2026-10-30",
      executions: [
        { orderNo: "SW1", code: "035420", name: "NAVER", side: "buy", quantity: 10, price: 180_000, time: "14:30:00", venue: "krx" },
      ],
    },
    {
      day: "2026-11-02",
      executions: [
        { orderNo: "SW2", code: "035420", name: "NAVER", side: "sell", quantity: 10, price: 192_000, time: "09:20:00", venue: "krx" },
      ],
    },
  ];

  scenario.on(
    (url) => url.pathname === "/api/bars/jump",
    (request) => {
      const url = new URL(request.url());
      return {
        status: 200,
        body: {
          symbol: url.searchParams.get("symbol") ?? "035420",
          venue: url.searchParams.get("venue") ?? "krx",
          period: url.searchParams.get("period") ?? "1m",
          date: url.searchParams.get("date") ?? "2026-11-02",
          bars: [],
          nextBefore: null,
          unadjustedDays: [],
        },
      };
    },
  );

  await setupDirectJournal(page, context, scenario, kiwoom, gateway, crossMonthDays, new Date("2026-11-03T10:30:00+09:00"));
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-trade-row-035420")).toBeVisible();

  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "1분", exact: true }).click();
  await expect(page.getByTestId("journal-chart-notice")).toBeVisible();
  await expect(page.getByTestId("journal-chart-notice")).toContainText("2026-11-02 분봉 데이터가 없습니다");
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-bar-count", "0");
});

test("같은 날 같은 종목 다회 거래를 좌측 슬림 카드로 묶고 우측 회차 탭과 체결 행 스포트라이트로 복기한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const groupedDays: readonly HistoryDayFixture[] = [
    {
      day: "2026-11-02",
      executions: [
        { orderNo: "L0B1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 51_000, time: "09:10:00", venue: "krx" },
        { orderNo: "L0S1", code: "328130", name: "루닛", side: "sell", quantity: 10, price: 52_500, time: "09:30:00", venue: "krx" },
      ],
    },
    {
      day: "2026-11-03",
      executions: [
        { orderNo: "L1B1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 54_000, time: "09:06:05", venue: "krx" },
        { orderNo: "L1B2", code: "328130", name: "루닛", side: "buy", quantity: 15, price: 54_200, time: "09:06:22", venue: "krx" },
        { orderNo: "L1B3", code: "328130", name: "루닛", side: "buy", quantity: 15, price: 54_400, time: "09:06:48", venue: "krx" },
        { orderNo: "L1S1", code: "328130", name: "루닛", side: "sell", quantity: 20, price: 56_000, time: "09:22:10", venue: "krx" },
        { orderNo: "L1S2", code: "328130", name: "루닛", side: "sell", quantity: 20, price: 56_200, time: "09:22:42", venue: "krx" },
        { orderNo: "L2B1", code: "328130", name: "루닛", side: "buy", quantity: 20, price: 55_600, time: "13:12:00", venue: "krx" },
        { orderNo: "L2S1", code: "328130", name: "루닛", side: "sell", quantity: 20, price: 54_800, time: "13:40:00", venue: "krx" },
        { orderNo: "S1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "10:05:00", venue: "krx" },
        { orderNo: "S1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_500, time: "10:25:00", venue: "krx" },
      ],
    },
  ];
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, groupedDays, new Date("2026-11-03T10:30:00+09:00"));
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 4건");
  const lunitRows = page.getByTestId("journal-trade-row-328130");
  await expect(lunitRows).toHaveCount(2);

  const lunitTodayRow = page.locator('[data-group-key="2026-11-03|328130"]');
  await expect(lunitTodayRow).toHaveAttribute("data-group-count", "2");
  await expect(lunitTodayRow).toContainText("2건");
  await expect(lunitTodayRow).toHaveAttribute("aria-selected", "true");

  await expect(page.getByTestId("journal-rt-tabs")).toBeVisible();
  await expect(page.getByTestId("journal-rt-tab-all")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "2");
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-marker-mode", "minimal");
  await expect(page.getByTestId("journal-group-memos")).toBeVisible();

  await page.getByTestId("journal-rt-tab-1").click();
  await expect(page.getByTestId("journal-rt-tab-1")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "1");
  await page.getByTestId("journal-memo-input").fill("09:06 3분할 돌파 진입");
  await expect(page.getByTestId("journal-memo-input")).toHaveValue("09:06 3분할 돌파 진입");
  await page.getByTestId("journal-memo-input").blur();

  const firstFillRow = page.locator(".jrn-fills tbody tr").first();
  await firstFillRow.hover();
  await expect(firstFillRow).toHaveAttribute("data-fill-highlighted", "true");

  await page.getByTestId("journal-rt-tab-all").click();
  await expect(page.getByTestId("journal-group-memos")).toContainText("09:06 3분할 돌파 진입");

  await page.getByRole("group", { name: "정렬" }).getByRole("button", { name: "손익", exact: true }).click();
  await expect(page.locator('[data-group-key="2026-11-03|328130"]')).toHaveAttribute("data-group-count", "2");
  await page.getByRole("group", { name: "정렬" }).getByRole("button", { name: "수익률", exact: true }).click();
  await expect(page.locator('[data-group-key="2026-11-03|328130"]')).toHaveAttribute("data-group-count", "2");
});

test("같은 날 KRX+NXT 혼합 거래 그룹을 선택하면 combined 거래소로 봉을 조회하고 단일 거래 탭에서는 해당 거래소를 조회한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const mixedDays: readonly HistoryDayFixture[] = [
    {
      day: "2026-11-02",
      executions: [
        { orderNo: "K1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:00", venue: "krx" },
        { orderNo: "K1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_000, time: "09:20:00", venue: "krx" },
        { orderNo: "N1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 71_500, time: "16:10:00", venue: "nxt" },
        { orderNo: "N1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 72_000, time: "16:30:00", venue: "nxt" },
      ],
    },
  ];
  const requestedVenues: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930") {
      requestedVenues.push(url.searchParams.get("venue") ?? "");
    }
  });

  await setupDirectJournal(page, context, scenario, kiwoom, gateway, mixedDays);
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "2");
  await expect.poll(() => requestedVenues.includes("combined")).toBe(true);

  await page.getByTestId("journal-rt-tab-1").click();
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "1");
  await expect.poll(() => requestedVenues.includes("krx")).toBe(true);

  await page.getByTestId("journal-rt-tab-2").click();
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "1");
  await expect.poll(() => requestedVenues.includes("nxt")).toBe(true);
});

test("선택한 봉 주기가 다른 거래 선택, 다른 페이지 왕복, 새로고침 뒤에도 유지된다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const requestedBars: Array<{ symbol: string; period: string }> = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars") {
      requestedBars.push({
        symbol: url.searchParams.get("symbol") ?? "",
        period: url.searchParams.get("period") ?? "",
      });
    }
  });

  await setupDirectJournal(page, context, scenario, kiwoom, gateway);
  const chart = page.getByTestId("journal-candle-chart");
  const tfGroup = page.getByRole("group", { name: "봉 주기" });
  await expect(chart).toBeVisible();
  await expect(chart).toHaveAttribute("data-tf", "5");

  requestedBars.length = 0;
  await tfGroup.getByRole("button", { name: "10분", exact: true }).click();
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.symbol === "000660" && r.period === "10m")).toBe(true);

  requestedBars.length = 0;
  await page.getByTestId("journal-trade-row-005930").click();
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.symbol === "005930" && r.period === "10m")).toBe(true);

  await page.getByTestId("journal-go-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("journal-analytics-view")).toBeVisible();

  requestedBars.length = 0;
  await page.getByTestId("journal-back-btn").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.period === "10m")).toBe(true);

  const nav = page.getByRole("navigation", { name: "옆 막대" });
  await nav.getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();

  requestedBars.length = 0;
  await nav.getByRole("link", { name: "매매 복기", exact: true }).click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.period === "10m")).toBe(true);

  requestedBars.length = 0;
  await page.reload();
  await expect(
    page
      .getByTestId("journal-list-count")
      .or(page.getByTestId("phone-journal-list-heading"))
      .or(page.getByRole("button", { name: "다시 시도" })),
  ).toBeVisible();
  const reloadRetry = page.getByRole("button", { name: "다시 시도" });
  if (await reloadRetry.isVisible()) await reloadRetry.click();
  await expect(chart).toBeVisible();
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.period === "10m")).toBe(true);
});

test("저장된 봉 주기 값이 잘못되어도 기본 봉 주기로 안전하게 복구하고 이후 선택한 주기를 유지한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const requestedPeriods: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars") {
      requestedPeriods.push(url.searchParams.get("period") ?? "");
    }
  });

  await page.addInitScript(() => {
    if (!sessionStorage.getItem("__seeded_invalid_journal_tf")) {
      sessionStorage.setItem("__seeded_invalid_journal_tf", "1");
      localStorage.setItem("vally.journal.tf.v1", "invalid");
    }
  });

  await setupDirectJournal(page, context, scenario, kiwoom, gateway);
  const chart = page.getByTestId("journal-candle-chart");
  const tfGroup = page.getByRole("group", { name: "봉 주기" });
  await expect(chart).toBeVisible();
  await expect(tfGroup.getByRole("button", { name: "5분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "5");
  await expect(chart).toHaveAttribute("data-period", "5m");
  await expect.poll(() => requestedPeriods.includes("5m")).toBe(true);

  await tfGroup.getByRole("button", { name: "일봉", exact: true }).click();
  await expect(tfGroup.getByRole("button", { name: "일봉", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "D");
  await expect(chart).toHaveAttribute("data-period", "D");

  requestedPeriods.length = 0;
  await page.reload();
  await expect(chart).toBeVisible();
  await expect(tfGroup.getByRole("button", { name: "일봉", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "D");
  await expect(chart).toHaveAttribute("data-period", "D");
  await expect.poll(() => requestedPeriods.includes("D")).toBe(true);
});

test.describe("휴대폰 매매 복기", () => {
  test.use(PHONE);

  test("390×844에서 휴대폰 매매 복기와 거래 상세 시트 차트 높이가 400px 이하이고 터치 대상과 넘침 기준을 지킨다", async ({ page, context, scenario, kiwoom, gateway }) => {
    await setupDirectJournal(page, context, scenario, kiwoom, gateway, [
      {
        day: "2026-11-02",
        executions: [
          { orderNo: "M1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:15:00", venue: "krx" },
          { orderNo: "M1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 72_000, time: "10:10:00", venue: "krx" },
        ],
      },
    ]);
    await expect(page.getByTestId("phone-journal-list-heading")).toHaveText("거래 1건");
    await expect(page.getByTestId("phone-journal-hero")).toBeVisible();
    await expect(page.getByTestId("phone-journal-day-bars")).toBeVisible();
    await expect(page.getByTestId("phone-view-row").getByRole("tab")).toHaveText(["거래", "분석"]);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await page.getByTestId("phone-journal-trade-row").first().click();
    const sheet = page.getByTestId("phone-journal-trade-sheet");
    await expect(sheet).toBeVisible();

    const chartBox = sheet.locator(".phone-jrn-chart-box");
    await chartBox.scrollIntoViewIfNeeded();
    const box = (await chartBox.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(400);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await expectInputsReadable(page);
  });

  test("390×844 /journal/analytics 기간별 표는 분석 탭에서 카드 목록과 고정 합계로 표시되고 탭으로 드릴다운된다", async ({ page, context, scenario, kiwoom, gateway }) => {
    await setupDirectJournal(page, context, scenario, kiwoom, gateway, MULTI_PERIOD_DAYS, MULTI_PERIOD_NOW, MULTI_PERIOD_OLDEST);
    await page.goto("/journal/analytics");
    await expect(page.getByTestId("phone-journal-analytics")).toBeVisible();

    await page.getByTestId("phone-journal-period-trigger").click();
    const periodSheet = page.getByTestId("phone-journal-period-sheet");
    await expect(periodSheet).toBeVisible();
    await periodSheet.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
    await periodSheet.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(periodSheet).toHaveCount(0);

    await expect(page.locator(".jrn-psec-tbl")).toBeHidden();
    await expect(page.getByTestId("period-pnl-cards")).toBeVisible({ timeout: 30_000 });

    const totalPos = await page.getByTestId("period-pnl-card-total").evaluate((el) => getComputedStyle(el).position);
    expect(totalPos).toBe("sticky");

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await page.getByTestId("period-pnl-card-2026-03").click();
    await expect(page.getByTestId("period-pnl-card-2026-03-16")).toBeVisible();
  });
});

const ZOOM_START = Date.parse("2000-01-03T00:00:00+09:00") / 1000;
const JOURNAL_END = Date.parse("2026-11-02T15:30:00+09:00") / 1000;
const BAR_STEP: Record<string, number> = { "1m": 60, "3m": 180, "5m": 300, "10m": 600, D: 86_400 };

test("일지 차트도 줌아웃하면 비는 만큼 과거 봉을 이어 받는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const days: readonly HistoryDayFixture[] = [{
    day: "2026-11-02",
    executions: [
      { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 5000, time: "14:05:00", venue: "krx" },
      { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 5100, time: "14:22:00", venue: "krx" },
    ],
  }];
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const url = new URL(request.url());
    const step = BAR_STEP[url.searchParams.get("period")!]!;
    const limit = Number(url.searchParams.get("limit") ?? 500);
    const end = Number(url.searchParams.get("before") ?? JOURNAL_END);
    const bars = Array.from({ length: limit }, (_, i) => ({
      t: end - (limit - i) * step,
      o: 5000 + (i % 50),
      h: 5060,
      l: 4950,
      c: 5000 + ((i * 7) % 50),
      v: 1000,
    }));
    void ZOOM_START;
    return { body: { symbol: "005930", venue: "krx", period: url.searchParams.get("period"), bars, current: null, nextBefore: bars[0]!.t, seq: null } };
  });
  await page.addInitScript(installChartProbe);
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, days);
  const chart = page.getByTestId("journal-candle-chart");
  await expect(chart).toHaveAttribute("data-bar-count", "500");
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);
  await page.evaluate((span) => {
    const scale = window.chartProbe.chart.timeScale();
    const range = scale.getVisibleLogicalRange()!;
    scale.setVisibleLogicalRange({ from: range.to - span, to: range.to });
  }, 1200);
  await expect.poll(() => page.evaluate(() => {
    const range = window.chartProbe.chart.timeScale().getVisibleLogicalRange()!;
    return range.from / (range.to - range.from);
  })).toBeGreaterThanOrEqual(1);
});

const PATTERN_AXIS_COUNT = PATTERN_AXES.length;
const JOURNAL_DOCUMENT_PATH = /^\/v1\/documents\/journal\/(\d{4}-\d{2})$/;
const journalMonthReads = (scenario: Scenario, month?: string) =>
  scenario.requests.filter((request) => {
    if (request.method() !== "GET") return false;
    const match = JOURNAL_DOCUMENT_PATH.exec(new URL(request.url()).pathname);
    return match !== null && (month === undefined || match[1] === month);
  }).length;
const journalDocumentFailure = { status: 500, body: { code: "internal", message: "일지 문서를 읽지 못했습니다" } };

test("직결 일지의 매매패턴 분석은 화면에 들어올 때 일지 문서에서 진입 자리를 받아 축 카드를 그린다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, RICH_DAYS);
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");

  const section = page.getByTestId("journal-pattern-section");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole("group", { name: "자리 종류" }).getByRole("button")).toHaveCount(PATTERN_AXIS_COUNT);
  await expect(page.getByTestId("journal-pattern-axis-daily")).toBeVisible();
  for (const axis of PATTERN_AXES) {
    await page.getByTestId(`journal-pattern-tab-${axis.id}`).click();
    await expect(page.getByTestId(`journal-pattern-axis-${axis.id}`)).toBeVisible();
    await expect(page.locator("[data-testid^='journal-pattern-axis-']")).toHaveCount(1);
  }
  await expect(page.getByTestId("journal-pattern-state")).toHaveCount(0);
  expect(journalMonthReads(scenario, "2026-11")).toBeGreaterThan(0);
  expect(scenario.requests.filter((request) => new URL(request.url()).pathname.startsWith("/api/trading"))).toEqual([]);
});

test("직결 일지에서 기간을 바꾸면 새 기간의 일지 문서를 한 번만 읽는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, RICH_DAYS);
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("journal-pattern-axis-daily")).toBeVisible();
  expect(journalMonthReads(scenario, "2026-09")).toBe(0);

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간" }).first().click();
  await page.getByRole("button", { name: "이전 기간" }).first().click();
  await expect(page.getByTestId("journal-period-label")).toContainText("2026년 9월");
  await expect.poll(() => journalMonthReads(scenario, "2026-09")).toBe(1);
  await fixedWait(page, 1_000, "기간을 바꾼 뒤 같은 범위로 일지 문서를 다시 읽지 않음을 본다");
  expect(journalMonthReads(scenario, "2026-09")).toBe(1);
});

test("직결 일지의 진입 자리를 받지 못하면 섹션에 다시 시도를 띄우고 다시 시도하면 축 카드가 나온다", async ({ page, context, scenario, kiwoom, gateway }) => {
  let failing = true;
  scenario.on(
    (url) => JOURNAL_DOCUMENT_PATH.test(url.pathname),
    () => (failing ? journalDocumentFailure : { status: 404, body: { code: "document_not_found", message: "문서가 없습니다" } }),
  );
  await setupDirectJournal(page, context, scenario, kiwoom, gateway);
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("journal-pattern-state")).toContainText("진입 자리를 불러오지 못했습니다");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");

  failing = false;
  await page.getByTestId("journal-pattern-state").getByRole("button", { name: "다시 시도" }).click();
  await expect(page.getByTestId("journal-pattern-axis-daily")).toBeVisible();
  await expect(page.getByTestId("journal-pattern-state")).toHaveCount(0);
});

for (const [name, device] of [["390×844", PHONE], ["844×390 가로", PHONE_LANDSCAPE]] as const) {
  test.describe(`직결 휴대폰 ${name} 매매패턴 분석`, () => {
    test.use(device);

    test(`${name}에서 축 카드와 겹쳐 보기 선택이 터치 대상·넘침·입력 글자 기준을 지킨다`, async ({ page, context, scenario, kiwoom, gateway }) => {
      await setupDirectJournal(page, context, scenario, kiwoom, gateway, RICH_DAYS);
      await phoneView(page, "분석").click();
      await expect(page.getByTestId("phone-journal-analytics")).toBeVisible();
      const expectPhoneRulesAt = async (target: Locator) => {
        await target.scrollIntoViewIfNeeded();
        await expect(target).toBeInViewport();
        await expectTouchTargets(page);
        await expectNoHorizontalScroll(page);
        await expectInputsReadable(page);
      };
      const section = page.getByTestId("journal-pattern-section");
      await section.scrollIntoViewIfNeeded();
      await expect(section.getByRole("heading", { level: 2 })).toHaveText("내 매매패턴 분석");
      await expect(page.getByTestId("journal-pattern-summary")).toContainText("많이 번 자리");
      await expect(section.getByRole("group", { name: "자리 종류" })).toHaveCount(0);
      const axisCards = page.locator("[data-testid^='journal-pattern-axis-']");
      await expect(axisCards).toHaveCount(PATTERN_AXIS_COUNT);
      for (let k = 0; k < PATTERN_AXIS_COUNT; k += 1) await expectPhoneRulesAt(axisCards.nth(k));
      await expectPhoneRulesAt(page.getByRole("combobox", { name: "세로 조건" }));
    });
  });
}function serveSessionMinuteBars(scenario: Scenario): void {
  const held = ["2026-11-01", "2026-11-02"]
    .flatMap((day) => Array.from({ length: 720 }, (_, index) => Date.parse(`${day}T08:00:00+09:00`) / 1000 + index * 60))
    .map((t) => ({ t, o: 100_000, h: 400_000, l: 1_000, c: 100_000, v: 1 }));
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", (request) => {
    const query = new URL(request.url()).searchParams;
    const before = Number(query.get("before") ?? Number.MAX_SAFE_INTEGER);
    const older = held.filter((bar) => bar.t < before);
    const bars = older.slice(-Number(query.get("limit") ?? 500));
    return { body: { symbol: query.get("symbol"), venue: query.get("venue") ?? "combined", period: "1m", bars, current: null, nextBefore: older.length > bars.length ? bars[0]!.t : null, seq: null } };
  });
}

test("이렇게 했다면은 규칙의 효과를 다시 계산해 저장하고, 팔기 규칙은 종목마다 분봉 한 번으로 계산한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  serveSessionMinuteBars(scenario);
  const ruleBars: string[] = [];
  const receivedBars = new Set<string>();
  const ruleBarSymbol = (address: string): string | null => {
    const url = new URL(address);
    return url.pathname === "/api/bars" && url.searchParams.get("limit") === "1000" && url.searchParams.get("venue") === "krx" ? url.searchParams.get("symbol") : null;
  };
  page.on("request", (request) => {
    const symbol = ruleBarSymbol(request.url());
    if (symbol !== null) ruleBars.push(symbol);
  });
  page.on("requestfinished", (request) => {
    const symbol = ruleBarSymbol(request.url());
    if (symbol !== null) receivedBars.add(symbol);
  });
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, RICH_DAYS, new Date("2026-11-02T20:00:00+09:00"));
  await expect(page.getByTestId("journal-summary-trades")).toContainText("8건");
  await expect(page.getByTestId("journal-sync-status")).toHaveCount(0);

  const section = page.getByTestId("journal-rules");
  await section.scrollIntoViewIfNeeded();
  const addButton = section.getByTestId("journal-rule-add");
  await addButton.click();
  await expect.poll(() => receivedBars.size).toBe(8);
  const savedRules = page.waitForRequest((request) => request.method() === "PUT" && new URL(request.url()).pathname === "/v1/documents/settings/main" && (request.postData() ?? "").includes("no_add_down"));
  await page.getByRole("menuitem").filter({ hasText: "내릴 때 더 사지 않기" }).click();
  await savedRules;
  const added = section.getByTestId("journal-rule").filter({ hasText: "내릴 때 더 사지 않기" });
  await expect(added).toContainText("1건");
  await expect(added.getByTestId("journal-rule-effect")).toHaveText(/^\+[\d,.]+(원|만)$/);
  await expect(section.getByTestId("journal-rule-result")).toContainText("더 벌었습니다");

  await addButton.click();
  await page.keyboard.press("Escape");
  await expect(addButton).toBeFocused();

  await addButton.click();
  await page.getByRole("menuitem").filter({ hasText: "내리면 팔기" }).click();
  const stop = section.getByTestId("journal-rule").filter({ hasText: "팔기" });
  await expect(stop.getByTestId("journal-rule-effect")).not.toHaveText("—");
  expect(ruleBars.length).toBe(8);
  expect(new Set(ruleBars).size).toBe(8);

  await page.reload();
  await expect(page.getByTestId("journal-rules").getByTestId("journal-rule")).toHaveCount(2);
});

test("다시 보기는 앞으로의 봉을 가리고 그 자리의 손익을 보여 주며 닫으면 돌아온다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, [], JOURNAL_NOW);
  await page.getByTestId("journal-enable-demo").click();
  const chart = page.getByTestId("journal-candle-chart");
  await expect.poll(async () => Number(await chart.getAttribute("data-visible-from"))).toBeGreaterThanOrEqual(-1);
  const replay = page.getByTestId("journal-replay");
  await replay.getByTestId("journal-replay-play").click();
  await expect(replay.getByTestId("journal-replay-play")).toHaveText("❚❚ 멈춤");
  await replay.getByTestId("journal-replay-play").click();
  const scrub = replay.getByRole("slider", { name: "다시 보기 위치" });
  await scrub.press("Home");
  await expect(replay.getByTestId("journal-replay-status")).toContainText(/사기 전|이때 팔았다면/);
  await scrub.press("End");
  await expect(replay.getByTestId("journal-replay-status")).toContainText("판 값보다");
  await replay.getByRole("button", { name: "닫기" }).click();
  await expect(replay.getByRole("button", { name: "닫기" })).toHaveCount(0);
  await expect(replay.getByRole("slider")).toBeEnabled();
  await expect(replay.getByTestId("journal-replay-status")).toContainText("판 값보다");
});

test("다시 보기에서 팔기 전에는 결과를 가리고, 판 봉에 닿으면 돌아온다", async ({ page, context, scenario, kiwoom, gateway }) => {
  serveSessionMinuteBars(scenario);
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, DEFAULT_TODAY_DAYS, new Date("2026-11-02T20:00:00+09:00"));
  const head = page.locator(".jrn-d-head");
  const facts = page.locator(".jrn-d-stats").first();
  const fills = page.locator(".jrn-fills tbody tr");
  const slider = page.getByRole("slider", { name: "다시 보기 위치" });
  await expect(head).toContainText("뒤 팔았습니다");
  await expect(page.getByTestId("journal-replay-play")).toBeEnabled();

  await slider.press("Home");
  await expect(head).toContainText("에 샀습니다");
  await expect(head.locator(".jrn-d-pnl-pair")).toHaveCount(0);
  for (const hidden of ["판 값", "비용", "산 뒤 5분"]) await expect(facts).not.toContainText(hidden);
  await expect(fills.filter({ hasText: "매도" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "눈에 띄는 점" })).toHaveCount(0);

  await slider.press("End");
  await expect(head).toContainText("뒤 팔았습니다");
  await expect(head.locator(".jrn-d-pnl-pair")).toBeVisible();
  await expect(facts).toContainText("판 값");
  await expect(fills.filter({ hasText: "매도" })).not.toHaveCount(0);
});

test("단축키는 매매를 오가고 메모로 옮기며, 단축키 창을 닫으면 연 자리로 초점이 돌아온다", async ({ page, context, scenario, kiwoom, gateway }) => {
  serveSessionMinuteBars(scenario);
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, RICH_DAYS, new Date("2026-11-02T20:00:00+09:00"));
  const position = page.getByRole("group", { name: "거래 이동" });
  await expect(page.getByTestId("journal-replay-play")).toBeEnabled();
  await expect(position).toContainText("1 / 8");
  await page.keyboard.press("j");
  await expect(position).toContainText("2 / 8");
  await page.keyboard.press("k");
  await expect(position).toContainText("1 / 8");
  const tf = page.getByRole("group", { name: "봉 주기" });
  await page.keyboard.press("d");
  await expect(tf.locator("[aria-pressed=true]")).toHaveText("일봉");
  await page.keyboard.press("1");
  await expect(tf.locator("[aria-pressed=true]")).toHaveText("1분");

  const replayPlay = page.getByTestId("journal-replay-play");
  await expect(replayPlay).toBeEnabled();
  await page.keyboard.press(" ");
  await expect(replayPlay).toHaveText("❚❚ 멈춤");
  await page.keyboard.press(" ");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-replay").getByRole("button", { name: "닫기" })).toHaveCount(0);

  const dialog = page.getByRole("dialog", { name: "단축키", exact: true });
  const opener = page.getByTestId("journal-shortcuts");
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "단축키 판 닫기" }).click();
  await expect(dialog).toHaveCount(0);

  await page.keyboard.press("m");
  await expect(page.getByRole("textbox", { name: /메모/ })).toBeFocused();
  await page.keyboard.type("시험 메모");
  await page.keyboard.press("Control+Enter");
  await expect(position).not.toContainText("1 / 8");
});

test("종목 이름이 아주 길고 움직임 줄이기를 켜도 화면이 옆으로 넘치지 않는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const longName = "아주긴이름의합성상장지수펀드커버드콜액티브월배당플러스(합성)".repeat(2);
  const days = RICH_DAYS.map((day) => ({ ...day, executions: day.executions.map((fill) => (fill.code === "005930" ? { ...fill, name: longName } : fill)) }));
  await setupDirectJournal(page, context, scenario, kiwoom, gateway, days);
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoHorizontalScroll(page);
  }
});

const sameSlotDay = (count: number): readonly HistoryDayFixture[] => [
  {
    day: "2026-11-02",
    executions: Array.from({ length: count }, (_, index) => {
      const at = (seconds: string) => `09:${String(index % 25).padStart(2, "0")}:${seconds}`;
      const base = { code: String(100_000 + index), name: `아주긴이름의시험종목${index}`, quantity: 1, venue: "krx" as const };
      return [
        { ...base, orderNo: `S${index}B`, side: "buy" as const, price: 10_000, time: at("10") },
        { ...base, orderNo: `S${index}S`, side: "sell" as const, price: 10_100 + index, time: at("40") },
      ];
    }).flat(),
  },
];

for (const count of [5, 12, 40]) {
  test(`고른 매매 ${count}건은 잘리지 않고 목록 단추 두 개가 한 줄에 있다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupDirectJournal(page, context, scenario, kiwoom, gateway, sameSlotDay(count), new Date("2026-11-02T20:00:00+09:00"));
    await page.getByTestId("journal-time-row-1").click();
    const hits = page.getByTestId("journal-filtered-results");
    await expect(hits.locator(".jrn-hit-trades button")).toHaveCount(Math.min(count, 12));
    expect(await hits.locator(".jrn-hit-trades").evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    const actions = hits.getByRole("button", { name: /^(목록에서 보기|조건 지우기)$/ });
    await expect(actions).toHaveText(["목록에서 보기", "조건 지우기"]);
    const [showList, clear] = await actions.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON() as DOMRect));
    expect(clear!.y).toBe(showList!.y);
  });
}

for (const width of [1920, 1440, 1100]) {
  test(`${width}px 시간 그래프의 이름표는 점과 다른 이름표를 가리지 않는다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.setViewportSize({ width, height: 900 });
    await setupDirectJournal(page, context, scenario, kiwoom, gateway, [], JOURNAL_NOW);
    await page.getByTestId("journal-enable-demo").click();
    await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
    const chart = page.getByTestId("journal-chart-ribbon");
    await expect(chart.locator("[data-ribbon-label]").first()).toBeVisible();
    const collisions = await chart.evaluate((svg) => {
      const rects = (selector: string) => [...svg.querySelectorAll(selector)].map((node) => ({ name: node.textContent, box: node.getBoundingClientRect() }));
      const labels = rects("[data-ribbon-label]");
      const others = [...labels, ...rects("[data-ribbon-dot]")];
      return labels.flatMap((label, index) =>
        others
          .filter((other, at) => at !== index && label.box.left < other.box.right && other.box.left < label.box.right && label.box.top < other.box.bottom && other.box.top < label.box.bottom)
          .map((other) => `${label.name} / ${other.name}`),
      );
    });
    expect(collisions).toEqual([]);
  });
}

test("아래에 떠 있는 매매 복기 조작 줄은 캡처에서 가려지고 끝까지 내려도 같은 자리에 있다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await setupDirectJournal(page, context, scenario, kiwoom, gateway);
  const bar = page.locator(".page-float-bar");
  await expect(bar.getByRole("combobox", { name: "종목 거르기" })).toBeVisible();
  await expect(bar.locator(".jrn-top-inner")).toHaveAttribute("data-private", "");
  const bottomOf = async () => { const box = (await bar.boundingBox())!; return Math.round(box.y + box.height); };
  const before = await bottomOf();
  await page.locator(".page-stage").evaluate((stage) => stage.scrollTo(0, stage.scrollHeight));
  await expect.poll(bottomOf).toBe(before);
});

for (const width of [1920, 1100]) {
  test(`${width}px에서 복기와 수익 분석을 오가도 떠 있는 조작 줄의 단추가 움직이지 않는다`, async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.setViewportSize({ width, height: 900 });
    await setupDirectJournal(page, context, scenario, kiwoom, gateway, [], JOURNAL_NOW);
    await page.getByTestId("journal-enable-demo").click();
    const bar = page.locator(".page-float-bar");
    const month = bar.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true });
    const places = async () => {
      const boxes = await Promise.all([bar, page.getByTestId("journal-back-btn"), page.getByTestId("journal-go-analytics"), month].map((item) => item.boundingBox()));
      return boxes.map((box) => [Math.round(box!.x), Math.round(box!.y + box!.height)]);
    };
    await month.click();
    await expect(bar.getByRole("combobox", { name: "종목 거르기" })).toBeVisible();
    const studio = await places();
    await page.getByTestId("journal-go-analytics").click();
    await expect(bar.getByTestId("analytics-cost-switch")).toBeVisible();
    expect(await places()).toEqual(studio);
    await page.getByTestId("journal-back-btn").click();
    await expect(bar.getByRole("combobox", { name: "종목 거르기" })).toBeVisible();
    expect(await places()).toEqual(studio);
  });
}
