import type { Locator } from "@playwright/test";
import { expect, fixedWait, test, type Scenario } from "./harness";
import { expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE } from "./phone";
import { PATTERN_AXES } from "../src/features/journal-page/journalPatternConditions";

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
    day: "2026-11-27",
    executions: [
      { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx" },
      { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_000, time: "09:22:00", venue: "krx" },
      { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 200_000, time: "11:45:00", venue: "krx" },
      { orderNo: "B3", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 198_000, time: "12:02:00", venue: "krx" },
      { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 20, price: 195_000, time: "12:35:00", venue: "krx" },
    ],
  },
];

const MULTI_PERIOD_DAYS: readonly HistoryDayFixture[] = [
  {
    day: "2025-11-12",
    executions: [
      { orderNo: "Y0B1", code: "035420", name: "NAVER", side: "buy", quantity: 5, price: 180_000, time: "09:10:00", venue: "krx" },
      { orderNo: "Y0S1", code: "035420", name: "NAVER", side: "sell", quantity: 5, price: 190_000, time: "10:15:00", venue: "krx" },
    ],
  },
  {
    day: "2026-03-10",
    executions: [
      { orderNo: "M3B1", code: "005380", name: "현대차", side: "buy", quantity: 10, price: 240_000, time: "09:08:00", venue: "krx" },
      { orderNo: "M3S1", code: "005380", name: "현대차", side: "sell", quantity: 10, price: 252_000, time: "09:42:00", venue: "krx" },
    ],
  },
  {
    day: "2026-10-15",
    executions: [
      { orderNo: "M10B1", code: "042700", name: "한미반도체", side: "buy", quantity: 10, price: 110_000, time: "09:12:00", venue: "krx" },
      { orderNo: "M10S1", code: "042700", name: "한미반도체", side: "sell", quantity: 10, price: 116_000, time: "10:05:00", venue: "krx" },
    ],
  },
  {
    day: "2026-11-05",
    executions: [
      { orderNo: "N5B1", code: "064350", name: "현대로템", side: "buy", quantity: 20, price: 60_000, time: "09:06:00", venue: "krx" },
      { orderNo: "N5S1", code: "064350", name: "현대로템", side: "sell", quantity: 20, price: 62_500, time: "09:28:00", venue: "krx" },
    ],
  },
  {
    day: "2026-11-24",
    executions: [
      { orderNo: "W1B1", code: "012450", name: "한화에어로스페이스", side: "buy", quantity: 4, price: 350_000, time: "09:15:00", venue: "krx" },
      { orderNo: "W1S1", code: "012450", name: "한화에어로스페이스", side: "sell", quantity: 4, price: 360_000, time: "10:20:00", venue: "krx" },
    ],
  },
  ...DEFAULT_TODAY_DAYS,
];

const RICH_DAYS: readonly HistoryDayFixture[] = [
  {
    day: "2026-11-27",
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

function seedJournalHistory(
  scenario: Scenario,
  days: readonly HistoryDayFixture[] = DEFAULT_TODAY_DAYS,
  requestedRanges: Array<{ from: string | null; to: string | null }> = [],
) {
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/history",
    (request) => {
      const url = new URL(request.url());
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      requestedRanges.push({ from, to });
      const filtered = days.filter((entry) => {
        if (from !== null && entry.day < from) return false;
        if (to !== null && entry.day > to) return false;
        return true;
      });
      return {
        status: 200,
        body: {
          accountRef: "acc-1",
          today: "2026-11-27",
          from: from ?? days[0]?.day ?? "2026-11-27",
          to: to ?? "2026-11-27",
          days: filtered,
          pendingDays: 0,
        },
      };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/forensics",
    (request) => {
      const url = new URL(request.url());
      return {
        status: 200,
        body: {
          date: url.searchParams.get("date") ?? "20261127",
          account: "acc-1",
          items: [],
        },
      };
    },
  );
}

test("/journal에서 타점 복기 스튜디오와 어디서 벌고 잃었나가 즉시 필터 연동된다", async ({ page, scenario }) => {
  seedJournalHistory(scenario);
  await page.goto("/journal");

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

  await page.getByRole("group", { name: "매매시간 차트" }).getByRole("button", { name: "진입→청산 흐름", exact: true }).click();
  await expect(page.getByTestId("journal-chart-matrix")).toBeVisible();
  await page.getByTestId("journal-matrix-cell-1-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-token-matrixCell")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");

  await page.getByRole("group", { name: "보유기간 차트" }).getByRole("button", { name: "보유 × 수익률", exact: true }).click();
  await expect(page.getByTestId("journal-chart-scatter")).toBeVisible();

  await page.getByTestId("journal-memo-input").fill("시초 거래대금 돌파 확인");
  await expect(page.getByTestId("journal-memo-input")).toHaveValue("시초 거래대금 돌파 확인");

  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "일봉", exact: true }).click();
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-tf", "D");
});

test("어디서 벌고 잃었나는 표본이 8건 이상이면 기대값 지도를 기본 표시하고 방식·보유 카드 필터를 연동한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, RICH_DAYS);
  await page.goto("/journal");

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");
  await expect(page.getByTestId("journal-chart-quad")).toBeVisible();
  await expect(page.getByTestId("journal-where-style-auto-note")).toHaveCount(0);
  await expect(page.getByTestId("journal-where-time-conclusion")).not.toBeEmpty();
  await expect(page.getByTestId("journal-where-style-conclusion")).not.toBeEmpty();
  await expect(page.getByTestId("journal-where-hold-conclusion")).not.toBeEmpty();

  await page.getByTestId("journal-style-card-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");
  await expect(page.getByTestId("journal-token-style")).toBeVisible();

  await page.getByRole("group", { name: "진입방식 차트" }).getByRole("button", { name: "분포 스트립", exact: true }).click();
  await expect(page.getByTestId("journal-chart-strip")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");

  await page.getByTestId("journal-mirror-hold-1").click();
  await expect(page.getByTestId("journal-token-hold")).toBeVisible();
});

test("/journal과 /journal/analytics 2페이지가 분리되어 오가며 날짜·행 클릭 시 복기로 점프한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario);
  await page.goto("/journal");

  await page.getByTestId("journal-go-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("journal-analytics-view")).toBeVisible();
  await expect(page.getByTestId("journal-where-section")).toHaveCount(0);

  const afterCostText = await page.getByTestId("analytics-net-pnl").innerText();
  await page.getByTestId("analytics-cost-switch").click();
  await expect(page.getByTestId("analytics-net-pnl")).not.toHaveText(afterCostText);
  await page.getByTestId("analytics-cost-switch").click();

  await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "달력", exact: true }).click();
  await page.getByTestId("analytics-cal-day-2026-11-27").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-period-label")).toContainText("2026.11.27");

  await page.getByTestId("journal-go-analytics").click();
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "종목별 표", exact: true }).click();
  await page.getByTestId("analytics-table-row-005930").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
});

test("/journal과 /journal/analytics에서 과거 기간(주·월·이전월·년·전체) 체결이 모두 조회된다", async ({ page, scenario }) => {
  const requests: Array<{ from: string | null; to: string | null }> = [];
  seedJournalHistory(scenario, MULTI_PERIOD_DAYS, requests);
  await page.goto("/journal");

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 4건");
  await expect(page.getByTestId("journal-trade-row-064350")).toBeVisible();
  await expect(page.getByTestId("journal-trade-row-012450")).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 3건");
  await expect(page.getByTestId("journal-trade-row-012450")).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(page.getByTestId("journal-period-label")).toContainText("2026년 10월");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-trade-row-042700")).toBeVisible();
  expect(requests.some((r) => r.from === "2026-09-17" && r.to === "2026-10-31")).toBe(true);

  await page.getByTestId("journal-go-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("analytics-period-label")).toContainText("2026년 10월");

  await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "달력", exact: true }).click();
  await expect(page.getByTestId("analytics-cal-day-2026-10-15")).toContainText("1건");

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
  await expect(page.getByTestId("analytics-period-label")).toContainText("2026년");
  await expect(page.getByTestId("period-pnl-row-2026-03")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-10")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-11")).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await expect(page.getByTestId("period-pnl-row-2025-11")).toBeVisible();
  expect(requests.some((r) => r.from === null && r.to === null)).toBe(true);

  await page.getByTestId("period-pnl-jump-2025-11").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-period-label")).toContainText("2025년 11월");
  await expect(page.getByTestId("journal-trade-row-035420")).toBeVisible();
});

test("/journal 상단 S1 요약 띠가 기간 탭별 전체 실현손익·매수/매도·거래/승률·스파크라인과 전체 기간 안내를 보인다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, MULTI_PERIOD_DAYS);
  await page.goto("/journal");

  const band = page.getByTestId("journal-summary-band");
  await expect(band).toBeVisible();
  await expect(band).not.toContainText("대비");
  await expect(band).not.toContainText("최근 365일 + 저장분");
  await expect(page.getByTestId("journal-summary-trades")).toContainText("4건");
  await expect(page.getByTestId("journal-summary-volume")).toContainText("매수 · 매도");
  await expect(page.getByTestId("journal-summary-spark").locator("svg path")).toHaveCount(1);

  const monthNet = await page.getByTestId("journal-summary-net").innerText();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "일", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("2건");
  await expect(page.getByTestId("journal-summary-net")).not.toHaveText(monthNet);

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("3건");

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("6건");

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await expect(page.getByTestId("journal-summary-trades")).toContainText("7건");
  await expect(band).toContainText("최근 365일 + 저장분");

  await page.getByTestId("journal-band-analytics").click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
  await expect(page.getByTestId("period-pnl-section")).toBeVisible();
});

test("/journal/analytics 기간별 손익 표가 년→월→주→일→/journal 드릴다운·빵부스러기·정렬·빈 기간·접기를 지원한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, MULTI_PERIOD_DAYS);
  await page.goto("/journal/analytics");

  const section = page.getByTestId("period-pnl-section");
  await expect(section).toBeVisible();

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await expect(section).toContainText("최근 365일 + 저장분");

  await page.getByRole("group", { name: "기간 묶음 단위" }).getByRole("button", { name: "년별", exact: true }).click();
  await expect(page.getByTestId("period-pnl-row-2026")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2025")).toBeVisible();
  await expect(page.getByTestId("period-pnl-total")).toContainText("7건");
  await expect(page.getByTestId("period-pnl-avg")).toContainText("행 평균 (2개 기간)");

  await page.getByTestId("period-pnl-sort-pnl").click();
  await page.getByTestId("period-pnl-col-rr").click();
  await expect(section.locator("thead")).toContainText("손익비");

  await page.getByTestId("period-pnl-row-2026").click();
  await expect(page.getByTestId("period-pnl-crumbs")).toContainText("2026년");
  await expect(page.getByTestId("period-pnl-row-2026-11")).toBeVisible();

  await page.getByTestId("period-pnl-row-2026-11").click();
  await expect(page.getByTestId("period-pnl-crumbs")).toContainText("2026년 11월");
  await expect(page.getByTestId("period-pnl-row-2026-11-23")).toContainText("진행 중");
  await expect(page.getByTestId("period-pnl-row-2026-11-02")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-11-09")).toHaveCount(0);

  await page.getByTestId("period-pnl-empty-toggle").click();
  await expect(page.getByTestId("period-pnl-row-2026-11-09")).toBeVisible();
  await page.getByTestId("period-pnl-empty-toggle").click();
  await expect(page.getByTestId("period-pnl-row-2026-11-09")).toHaveCount(0);

  await page.getByTestId("period-pnl-row-2026-11-23").click();
  await expect(page.getByTestId("period-pnl-row-2026-11-27")).toBeVisible();
  await expect(page.getByTestId("period-pnl-row-2026-11-24")).toBeVisible();

  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("period-pnl-row-2026-11-23")).toBeVisible();

  await page.getByTestId("period-pnl-crumb-0").click();
  await expect(page.getByTestId("period-pnl-row-2025")).toBeVisible();

  await page.getByTestId("period-pnl-collapse").click();
  await expect(page.getByTestId("period-pnl-row-2025")).toHaveCount(0);
  await page.getByTestId("period-pnl-collapse").click();
  await expect(page.getByTestId("period-pnl-row-2025")).toBeVisible();

  await page.getByTestId("period-pnl-row-2026").click();
  await page.getByTestId("period-pnl-row-2026-11").click();
  await page.getByTestId("period-pnl-row-2026-11-23").click();
  await page.getByTestId("period-pnl-row-2026-11-27").click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByTestId("journal-period-label")).toContainText("2026.11.27");
});

test("장기 과거 기간이 pendingDays로 나눠 동기화되면 자동으로 이어 받아 과거 거래를 채운다", async ({ page, scenario }) => {
  let yearCalls = 0;
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/history",
    (request) => {
      const url = new URL(request.url());
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      if (from === "2025-12-18" && to === "2026-12-31") {
        yearCalls += 1;
        if (yearCalls === 1) {
          return {
            status: 200,
            body: {
              accountRef: "acc-1",
              today: "2026-11-27",
              from,
              to,
              days: DEFAULT_TODAY_DAYS,
              pendingDays: 12,
            },
          };
        }
        return {
          status: 200,
          body: {
            accountRef: "acc-1",
            today: "2026-11-27",
            from,
            to,
            days: MULTI_PERIOD_DAYS.filter((d) => d.day >= "2026-01-01"),
            pendingDays: 0,
          },
        };
      }
      return {
        status: 200,
        body: {
          accountRef: "acc-1",
          today: "2026-11-27",
          from: from ?? "2026-11-01",
          to: to ?? "2026-11-30",
          days: DEFAULT_TODAY_DAYS,
          pendingDays: 0,
        },
      };
    },
  );
  await page.goto("/journal");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");

  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 6건");
  await expect(page.getByTestId("journal-trade-row-005380")).toBeVisible();
  expect(yearCalls).toBe(2);
});

test("매매복기 차트가 1·3·5·10분·일봉을 모두 지원하고 왼쪽 스크롤 시 과거 봉을 제한 없이 이어 받는다", async ({ page, scenario }) => {
  seedJournalHistory(scenario);
  const periodsRequested: string[] = [];
  const beforeRequested: string[] = [];

  const baseT = Math.floor(Date.parse("2026-11-27T09:00:00+09:00") / 1000);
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

  await page.goto("/journal");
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
  }
  for (const period of ["1m", "3m", "5m", "10m", "D"]) {
    expect(periodsRequested).toContain(period);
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

test("과거일 분봉 점프가 비어 있으면 당일 봉이나 합성 봉을 그리지 않고 안내를 띄우며, 월 경계 스윙 거래도 표시한다", async ({ page, scenario }) => {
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
  seedJournalHistory(scenario, crossMonthDays);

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

  await page.goto("/journal");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
  await expect(page.getByTestId("journal-trade-row-035420")).toBeVisible();

  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "1분", exact: true }).click();
  await expect(page.getByTestId("journal-chart-notice")).toBeVisible();
  await expect(page.getByTestId("journal-chart-notice")).toContainText("2026-11-02 분봉 데이터가 없습니다");
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-bar-count", "0");
});

test("같은 날 같은 종목 다회 거래를 좌측 슬림 카드로 묶고 우측 회차 탭과 체결 행 스포트라이트로 복기한다", async ({ page, scenario }) => {
  const groupedDays: readonly HistoryDayFixture[] = [
    {
      day: "2026-11-26",
      executions: [
        { orderNo: "L0B1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 51_000, time: "09:10:00", venue: "krx" },
        { orderNo: "L0S1", code: "328130", name: "루닛", side: "sell", quantity: 10, price: 52_500, time: "09:30:00", venue: "krx" },
      ],
    },
    {
      day: "2026-11-27",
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
  seedJournalHistory(scenario, groupedDays);
  await page.goto("/journal");

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 4건");
  const lunitRows = page.getByTestId("journal-trade-row-328130");
  await expect(lunitRows).toHaveCount(2);

  const lunitTodayRow = page.locator('[data-group-key="2026-11-27|328130"]');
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

  const firstFillRow = page.locator(".jrn-fills tbody tr").first();
  await firstFillRow.hover();
  await expect(firstFillRow).toHaveAttribute("data-fill-highlighted", "true");

  await page.getByTestId("journal-rt-tab-all").click();
  await expect(page.getByTestId("journal-group-memos")).toContainText("09:06 3분할 돌파 진입");

  await page.getByRole("group", { name: "정렬" }).getByRole("button", { name: "손익", exact: true }).click();
  await expect(page.locator('[data-group-key="2026-11-27|328130"]')).toHaveAttribute("data-group-count", "2");
  await page.getByRole("group", { name: "정렬" }).getByRole("button", { name: "수익률", exact: true }).click();
  await expect(page.locator('[data-group-key="2026-11-27|328130"]')).toHaveAttribute("data-group-count", "2");
});

test("같은 날 KRX+NXT 혼합 거래 그룹을 선택하면 combined 거래소로 봉을 조회하고 단일 거래 탭에서는 해당 거래소를 조회한다", async ({ page, scenario }) => {
  const mixedDays: readonly HistoryDayFixture[] = [
    {
      day: "2026-11-27",
      executions: [
        { orderNo: "K1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:00", venue: "krx" },
        { orderNo: "K1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_000, time: "09:20:00", venue: "krx" },
        { orderNo: "N1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 71_500, time: "16:10:00", venue: "nxt" },
        { orderNo: "N1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 72_000, time: "16:30:00", venue: "nxt" },
      ],
    },
  ];
  seedJournalHistory(scenario, mixedDays);
  const requestedVenues: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930") {
      requestedVenues.push(url.searchParams.get("venue") ?? "");
    }
  });

  await page.goto("/journal");
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "2");
  await expect.poll(() => requestedVenues.includes("combined")).toBe(true);

  await page.getByTestId("journal-rt-tab-1").click();
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "1");
  await expect.poll(() => requestedVenues.includes("krx")).toBe(true);

  await page.getByTestId("journal-rt-tab-2").click();
  await expect(page.getByTestId("journal-candle-chart")).toHaveAttribute("data-trade-count", "1");
  await expect.poll(() => requestedVenues.includes("nxt")).toBe(true);
});

test("선택한 봉 주기가 다른 거래 선택, 다른 페이지 왕복, 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  seedJournalHistory(scenario);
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

  await page.goto("/journal");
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

  const rail = page.getByRole("navigation", { name: "페이지 메뉴" });
  await rail.getByRole("link", { name: "시장 종합", exact: true }).click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();

  requestedBars.length = 0;
  await rail.getByRole("link", { name: "매매 복기", exact: true }).click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.period === "10m")).toBe(true);

  requestedBars.length = 0;
  await page.reload();
  await expect(chart).toBeVisible();
  await expect(tfGroup.getByRole("button", { name: "10분", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-tf", "10");
  await expect(chart).toHaveAttribute("data-period", "10m");
  await expect.poll(() => requestedBars.some((r) => r.period === "10m")).toBe(true);
});

test("저장된 봉 주기 값이 잘못되어도 기본 봉 주기로 안전하게 복구하고 이후 선택한 주기를 유지한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario);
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

  await page.goto("/journal");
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

  test("390×844에서 겹친 세로 스크롤 없이 차트 높이가 400px 이하이고 터치 대상과 넘침 기준을 지킨다", async ({ page, scenario }) => {
    seedJournalHistory(scenario, [
      {
        day: "2026-11-09",
        executions: [
          { orderNo: "M1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:15:00", venue: "krx" },
          { orderNo: "M1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 72_000, time: "10:10:00", venue: "krx" },
        ],
      },
    ]);
    await page.goto("/journal");
    await expect(page.getByTestId("journal-list-count")).toHaveText("거래 1건");
    await expect(page.getByTestId("journal-summary-band")).toBeVisible();

    const rowsStyle = await page.locator(".jrn-rows").evaluate((el) => {
      const s = getComputedStyle(el);
      return { overflowY: s.overflowY, maxHeight: s.maxHeight };
    });
    expect(rowsStyle.overflowY).toBe("visible");
    expect(rowsStyle.maxHeight).toBe("none");

    const chartBox = page.locator(".jrn-chart-box");
    await chartBox.scrollIntoViewIfNeeded();
    const box = (await chartBox.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(400);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await expectInputsReadable(page);
  });

  test("390×844 /journal/analytics 기간별 표는 카드 목록과 고정 합계로 표시되고 탭으로 드릴다운된다", async ({ page, scenario }) => {
    seedJournalHistory(scenario, MULTI_PERIOD_DAYS);
    await page.goto("/journal/analytics");

    await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "년", exact: true }).click();
    await expect(page.locator(".jrn-psec-tbl")).toBeHidden();
    await expect(page.getByTestId("period-pnl-cards")).toBeVisible();

    const totalPos = await page.getByTestId("period-pnl-card-total").evaluate((el) => getComputedStyle(el).position);
    expect(totalPos).toBe("sticky");

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await page.getByTestId("period-pnl-card-2026-11").click();
    await expect(page.getByTestId("period-pnl-card-2026-11-23")).toBeVisible();
  });
});

interface EntryFixture {
  readonly orderNo: string;
  readonly code: string;
  readonly price: number;
  readonly market: "kospi" | "kosdaq";
}

const RICH_ENTRIES: readonly EntryFixture[] = [
  { orderNo: "T1B", code: "005930", price: 70_000, market: "kospi" },
  { orderNo: "T2B", code: "000660", price: 200_000, market: "kospi" },
  { orderNo: "T3B1", code: "042700", price: 110_000, market: "kosdaq" },
  { orderNo: "T4B1", code: "035420", price: 180_000, market: "kospi" },
  { orderNo: "T5B1", code: "005380", price: 240_000, market: "kospi" },
  { orderNo: "T6B", code: "064350", price: 60_000, market: "kospi" },
  { orderNo: "T7B", code: "012450", price: 350_000, market: "kospi" },
  { orderNo: "T8B", code: "328130", price: 54_000, market: "kosdaq" },
];

function entryContext(entry: EntryFixture, filled = true) {
  const p = entry.price;
  return {
    day: "2026-11-27",
    orderNo: entry.orderNo,
    code: entry.code,
    name: entry.code,
    time: "09:05:00",
    price: p,
    daily: {
      state: "measured",
      dayOpen: p,
      prevOpen: p * 0.99,
      prevClose: p * 0.995,
      recentCloses: [p * 0.98, p * 0.985, p * 0.99, p * 0.995],
      ma5: p * 0.99,
      ma20: p * 0.96,
      ma60: p * 0.93,
      ma120: p * 0.9,
      prevMa20: p * 0.958,
      prevMa60: p * 0.929,
      prevMa120: p * 0.899,
      vah: p * 0.97,
      poc: p * 0.95,
      val: p * 0.92,
      high52w: p * 1.2,
      low52w: p * 0.8,
      high60d: p * 1.05,
      low60d: p * 0.9,
      low5d: p * 0.97,
    },
    size: { state: "measured", marketCapWon: 2e12, capBasis: "current_shares", avgValueWon20d: 5e10, market: entry.market },
    volume: { state: "measured", prevVolume: 1_000, avgVolume20d: 900, intradayState: filled ? "measured" : "pending", source: filled ? "collected" : null, volumeToEntry: filled ? 3_000 : null, prevVolumeToSameTime: filled ? 1_000 : null, rankState: filled ? "measured" : "pending", valueRankToEntry: filled ? 15 : null, rankedStocks: filled ? 2_400 : null },
    market: { state: "measured", indexCode: entry.market === "kospi" ? "001" : "101", indexPrevClose: 2_600, indexMa20: 2_550, indexMa5: 2_590, indexMa5Prev: 2_580, intradayState: filled ? "measured" : "pending", source: filled ? "collected" : null, indexChangePctAtEntry: filled ? 0.4 : null },
    intraday: filled
      ? { state: "measured", source: "collected", highToEntry: p * 1.02, lowToEntry: p * 0.98, vwapToEntry: p * 0.995, valueWonToEntry: 1e10 }
      : { state: "pending", source: null, highToEntry: null, lowToEntry: null, vwapToEntry: null, valueWonToEntry: null },
    flow: filled
      ? { state: "measured", source: "collected", programNetWonToEntry: 2e8, programNetWonLast10m: 3e7, programNetWonPrev30m: 3e7, programNetWonDay: 5e8, valueWonDay: null }
      : { state: "pending", source: null, programNetWonToEntry: null, programNetWonLast10m: null, programNetWonPrev30m: null, programNetWonDay: null, valueWonDay: null },
    book: filled
      ? { state: "measured", askTotal: 30_000, bidTotal: 10_000, asks: [[p + 100, 3_000], [p + 200, 2_000], [p + 300, 2_000]], bids: [[p, 1_000], [p - 100, 1_000], [p - 200, 1_000]], snapshotAgeMs: 800 }
      : { state: "pending", askTotal: null, bidTotal: null, asks: [], bids: [], snapshotAgeMs: null },
  };
}

function seedEntryContexts(scenario: Scenario, entries: readonly EntryFixture[]) {
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/context",
    (request) => {
      const url = new URL(request.url());
      return { body: { accountRef: "acc-1", from: url.searchParams.get("from") ?? "2026-11-27", to: url.searchParams.get("to") ?? "2026-11-27", items: entries.map((entry) => entryContext(entry)), pendingDays: 0 } };
    },
  );
}

const PATTERN_AXIS_COUNT = PATTERN_AXES.length;

const contextRequests = (scenario: Scenario) => scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/trading/executions/context").length;

test("내 매매패턴 분석은 화면에 들어올 때 진입 자리를 받아 축 카드를 그리고, 구간 줄로 위쪽 목록까지 거른다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, RICH_DAYS);
  seedEntryContexts(scenario, RICH_ENTRIES);
  await page.goto("/journal");

  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");
  expect(contextRequests(scenario)).toBe(0);

  const section = page.getByTestId("journal-pattern-section");
  await section.scrollIntoViewIfNeeded();
  await expect(page.getByTestId("journal-pattern-axis-daily")).toBeVisible();
  expect(contextRequests(scenario)).toBeGreaterThan(0);
  await expect(page.getByTestId("journal-pattern-coverage-size")).toContainText("측정 8 / 8건");
  await expect(page.getByTestId("journal-pattern-conclusion-daily")).toContainText("가장 자주 산 자리는 이평선 배열 정배열(8건 · 100%)");
  await expect(page.getByTestId("journal-pattern-strip-daily").locator("circle")).toHaveCount(8);

  await page.getByTestId("journal-pattern-row-board-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");
  await expect(page.getByTestId("journal-token-pattern")).toContainText("시장 구분 코스닥");
  await expect(page.getByTestId("journal-pattern-row-board-1")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("journal-pattern-hint")).toContainText("거르는 중 · 시장 구분 코스닥 · 2매매");
  await expect(page.getByTestId("journal-pattern-jump-top")).toContainText("2건");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");
});

test("두 조건 겹쳐 보기 칸과 매매 상세의 진입 자리 이름표가 위쪽 목록까지 거른다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, RICH_DAYS);
  seedEntryContexts(scenario, RICH_ENTRIES);
  await page.goto("/journal");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");

  await page.getByTestId("journal-trade-row-000660").click();
  await expect(page.getByTestId("journal-entry-request")).toBeVisible();
  expect(contextRequests(scenario)).toBe(0);
  await page.getByTestId("journal-entry-request").click();
  await expect(page.getByTestId("journal-entry-axis-book")).toContainText("총잔량 비 (매도÷매수)3.0배");
  await expect(page.getByTestId("journal-entry-book")).toBeVisible();
  await expect(page.getByTestId("journal-entry-daily")).toBeVisible();
  await page.getByTestId("journal-entry-tag-board").click();
  await expect(page.getByTestId("journal-token-pattern")).toContainText("시장 구분 코스피");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 6건");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");

  const cross = page.getByTestId("journal-pattern-cross");
  await cross.scrollIntoViewIfNeeded();
  await page.getByTestId("journal-pattern-cross-rows").selectOption("board");
  await page.getByTestId("journal-pattern-cross-cols").selectOption("tot");
  await expect(page.getByTestId("journal-pattern-cross-measured")).toContainText("함께 측정된 8매매");
  await page.getByTestId("journal-pattern-cross-1-0").click();
  await expect(page.getByTestId("journal-token-pattern")).toContainText("시장 구분 코스닥 × 총잔량 비 매도잔량 우위");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");
  await expect(page.getByTestId("journal-pattern-cross-1-0")).toHaveAttribute("aria-pressed", "true");
});

test("기간을 바꾸면 새 기간의 체결 이력이 온 뒤에 진입 자리를 한 번만 요청한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, RICH_DAYS);
  seedEntryContexts(scenario, RICH_ENTRIES);
  await page.goto("/journal");
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("journal-pattern-axis-daily")).toBeVisible();
  const before = contextRequests(scenario);

  await page.getByRole("button", { name: "이전 기간" }).first().click();
  await expect(page.getByTestId("journal-pattern-coverage-daily")).toContainText("측정 0 / 0건");
  await expect.poll(() => contextRequests(scenario)).toBe(before + 1);
  await fixedWait(page, 1_000, "기간을 바꾼 뒤 같은 범위로 진입 자리를 다시 묻지 않음을 본다");
  expect(contextRequests(scenario)).toBe(before + 1);
});

test("구간으로 거른 뒤 진입 자리를 다시 받지 못하면 그 거르기를 풀어 목록을 비우지 않는다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, RICH_DAYS);
  let served = 0;
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/context",
    (request) => {
      served += 1;
      if (served > 1) return { status: 500, body: { error: { code: "internal", message: "진입 자리를 계산하지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } };
      const url = new URL(request.url());
      return { body: { accountRef: "acc-1", from: url.searchParams.get("from") ?? "2026-11-27", to: url.searchParams.get("to") ?? "2026-11-27", items: RICH_ENTRIES.map((entry) => entryContext(entry)), pendingDays: 0 } };
    },
  );
  await page.goto("/journal");
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  await page.getByTestId("journal-pattern-row-board-1").click();
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");

  await page.getByRole("button", { name: "년", exact: true }).first().click();
  await expect(page.getByTestId("journal-pattern-state")).toContainText("진입 자리를 불러오지 못했습니다");
  await expect(page.getByTestId("journal-token-pattern")).toHaveCount(0);
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 8건");
});

test("분봉을 다 채우지 못한 진입 자리는 계산 대기로 적고 서버가 남은 날을 알리는 동안 이어 묻는다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, RICH_DAYS);
  let served = 0;
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/context",
    (request) => {
      served += 1;
      const url = new URL(request.url());
      const filled = served > 1;
      return { body: { accountRef: "acc-1", from: url.searchParams.get("from") ?? "2026-11-27", to: url.searchParams.get("to") ?? "2026-11-27", items: RICH_ENTRIES.map((entry) => entryContext(entry, filled)), pendingDays: filled ? 0 : 1 } };
    },
  );
  await page.goto("/journal");
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("journal-pattern-coverage-intra")).toContainText("측정 8 / 8건");
  await expect(page.getByTestId("journal-pattern-cond-pos")).toContainText("8건");
  await expect(page.getByTestId("journal-pattern-coverage-volume")).not.toContainText("계산 대기");
  expect(served).toBe(2);
  await expect(page.getByTestId("journal-pattern-axis-flow")).toBeVisible();
  await expect(page.getByTestId("journal-pattern-strip-market").locator("circle")).toHaveCount(8);
  await expect(page.getByTestId("journal-pattern-coverage-book")).toContainText("측정 8 / 8건");
  await expect(page.getByTestId("journal-pattern-row-tot-0")).toContainText("8");
  await expect(page.getByTestId("journal-pattern-row-trank-0")).toContainText("8");
});

test("진입 자리를 받지 못하면 섹션에 다시 시도를 띄운다", async ({ page, scenario }) => {
  seedJournalHistory(scenario);
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/context",
    () => ({ status: 500, body: { error: { code: "internal", message: "진입 자리를 계산하지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } }),
  );
  await page.goto("/journal");
  await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("journal-pattern-state")).toContainText("진입 자리를 불러오지 못했습니다");
  await expect(page.getByTestId("journal-list-count")).toHaveText("거래 2건");
});

for (const [name, device] of [["390×844", PHONE], ["844×390 가로", PHONE_LANDSCAPE]] as const) {
  test.describe(`휴대폰 ${name} 매매패턴 분석`, () => {
    test.use(device);

    test(`${name}에서 축 카드·구간 표·겹쳐 보기·진입 자리 카드가 터치 대상·넘침·입력 글자 기준을 지킨다`, async ({ page, scenario }) => {
      seedJournalHistory(scenario, RICH_DAYS);
      seedEntryContexts(scenario, RICH_ENTRIES);
      const expectPhoneRulesAt = async (target: Locator) => {
        await target.scrollIntoViewIfNeeded();
        await expect(target).toBeInViewport();
        await expectTouchTargets(page);
        await expectNoHorizontalScroll(page);
        await expectInputsReadable(page);
      };
      await page.goto("/journal");
      await page.getByTestId("journal-pattern-section").scrollIntoViewIfNeeded();
      const axisCards = page.locator("[data-testid^='journal-pattern-axis-']");
      await expect(axisCards).toHaveCount(PATTERN_AXIS_COUNT);
      for (let k = 0; k < PATTERN_AXIS_COUNT; k += 1) await expectPhoneRulesAt(axisCards.nth(k).getByRole("button").first());
      await expectPhoneRulesAt(page.getByTestId("journal-pattern-cross-rows"));
      await expectPhoneRulesAt(page.getByTestId("journal-pattern-cross-0-0"));
      await page.getByTestId("journal-trade-row-000660").click();
      const entryAxes = page.locator("[data-testid^='journal-entry-axis-']");
      await expect(entryAxes).toHaveCount(PATTERN_AXIS_COUNT);
      for (let k = 0; k < PATTERN_AXIS_COUNT; k += 1) await expectPhoneRulesAt(entryAxes.nth(k));
      await expectPhoneRulesAt(page.getByTestId("journal-entry-book"));
    });
  });
}
