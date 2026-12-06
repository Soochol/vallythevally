import type { AccumulateOverview } from "../src/api/generated/AccumulateOverview";
import type { StrategySummary } from "../src/api/generated/StrategySummary";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const PUBLIC_SESSION: PublicSession = {
  provider: "google",
  createdAt: Date.parse("2026-11-27T09:30:00+09:00") / 1000,
};

const FORBIDDEN_CONNECTION_PATTERN = /(키움|한투|한국투자|점검|장애|kiwoom|kis)/i;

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

function buildMatrixFixtureDays(): readonly HistoryDayFixture[] {
  const day26Executions: HistoryDayFixture["executions"][number][] = [];
  for (let i = 0; i < 8; i += 1) {
    const code = String(100000 + i).padStart(6, "0");
    const win = i < 6;
    const mm = String(i * 2).padStart(2, "0");
    const sellMm = String(i * 2 + 1).padStart(2, "0");
    day26Executions.push(
      { orderNo: `M1B${i}`, code, name: `오전주${i}`, side: "buy", quantity: 10, price: 20_000, time: `09:${mm}:00`, venue: "krx" },
      { orderNo: `M1S${i}`, code, name: `오전주${i}`, side: "sell", quantity: 10, price: win ? 21_000 : 19_400, time: `09:${sellMm}:00`, venue: "krx" },
    );
  }
  const day27Executions: HistoryDayFixture["executions"][number][] = [
    { orderNo: "M2B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "10:15:00", venue: "krx" },
    { orderNo: "M2S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 69_000, time: "10:42:00", venue: "krx" },
    { orderNo: "M2B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 200_000, time: "10:20:00", venue: "krx" },
    { orderNo: "M2S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 204_000, time: "10:50:00", venue: "krx" },
  ];
  return [
    { day: "2026-11-26", executions: day26Executions },
    { day: "2026-11-27", executions: day27Executions },
  ];
}

function seedOrdersAccount(scenario: Scenario) {
  scenario.on(
    (url) => url.pathname === "/api/system/orders",
    () => ({
      status: 200,
      body: {
        accounts: [
          {
            ref: "acc-1",
            broker: "kiwoom",
            keyId: "k1",
            alias: "주계좌",
            tail: "12",
            state: "on",
            message: "",
            market: true,
          },
        ],
        capabilities: {},
      },
    }),
  );
}

function seedJournalHistory(scenario: Scenario, days: readonly HistoryDayFixture[]) {
  seedOrdersAccount(scenario);
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/history",
    () => ({
      status: 200,
      body: {
        accountRef: "acc-1",
        today: "2026-11-27",
        from: "2026-11-01",
        to: "2026-11-27",
        days,
        pendingDays: 0,
      },
    }),
  );
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/entry-contexts",
    () => ({
      status: 200,
      body: {
        accountRef: "acc-1",
        from: "2026-11-01",
        to: "2026-11-27",
        items: [],
        pendingDays: 0,
      },
    }),
  );
}

function seedAccumulateAndBacktest(scenario: Scenario) {
  const overview: AccumulateOverview = {
    settings: {
      paused: false,
      dailyLimitWon: 500_000,
      updatedAt: Date.parse("2026-11-27T09:00:00+09:00") / 1000,
    },
    todaySpentWon: 0,
    monthFilledWon: 0,
    accounts: [],
    rules: [
      {
        id: "acc-rule-1",
        code: "005930",
        symbolName: "삼성전자",
        accountRef: "acc-1",
        mode: "dry_run",
        basis: "amount",
        amountWon: 100_000,
        quantity: 0,
        carryEnabled: false,
        carryWon: 0,
        cycle: "weekly",
        weekdays: ["mon"],
        monthDay: null,
        atMinute: 550,
        orderKind: "market",
        priceCapWon: null,
        enabled: true,
        nextRunAt: Date.parse("2026-11-30T09:10:00+09:00") / 1000,
        totalQuantity: 15,
        totalCostWon: 1_050_000,
        createdAt: Date.parse("2026-11-01T09:00:00+09:00") / 1000,
        updatedAt: Date.parse("2026-11-27T09:00:00+09:00") / 1000,
      },
    ],
  };
  scenario.on(
    (url) => url.pathname === "/api/accumulate",
    () => ({ status: 200, body: overview }),
  );
  const strategies: StrategySummary[] = [
    {
      id: "strat-1",
      name: "돌파 추세 전략",
      revision: 1,
      updatedAt: Date.parse("2026-11-27T09:00:00+09:00") / 1000,
      compiles: true,
      lastRun: {
        cagr: 0.245,
        maxDrawdown: 0.082,
        sharpe: 1.42,
        trades: 64,
        generation: 1,
        ranAt: Date.parse("2026-11-27T08:00:00+09:00") / 1000,
      },
    },
  ];
  scenario.on(
    (url) => url.pathname === "/api/strategies",
    () => ({ status: 200, body: strategies }),
  );
  scenario.on(
    (url) => url.pathname === "/api/backtest/run",
    () => ({ status: 200, body: { kind: "invalid", diagnostics: [] } }),
  );
}

test.use(PHONE);

test("내 것 탭에서 구획 전환, 일별 손익 달력, 8건 기준 승률 교차표, 설정 열기와 중립 문구를 확인한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, buildMatrixFixtureDays());
  seedAccumulateAndBacktest(scenario);

  await page.goto("/?tab=me");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();

  const statusText = await mePane.getByTestId("phone-me-status").innerText();
  expect(statusText).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  await expect(mePane.getByTestId("phone-me-journal-kpis")).toBeVisible();
  await expect(mePane.getByTestId("phone-me-journal-kpis")).toContainText("10건");

  const calendar = mePane.getByTestId("phone-me-calendar");
  await expect(calendar.locator("[data-day='2026-11-26']")).toHaveAttribute("data-tone", "up");
  await expect(calendar.locator("[data-day='2026-11-27']")).toHaveAttribute("data-tone", "down");

  const matrix = mePane.getByTestId("phone-me-matrix");
  const sampledCell = matrix.getByRole("button", { name: /09시 단발 승률 75% 8건/ });
  await expect(sampledCell).toHaveText("75");
  const hiddenCell = matrix.getByRole("button", { name: /10–11시 단발 2건 표본 부족/ });
  await expect(hiddenCell).toHaveText("·");

  await hiddenCell.click();
  await expect(mePane.getByTestId("phone-me-journal-filter")).toContainText("10–11시 × 단발 · 2건");
  await expect(mePane.getByTestId("phone-me-trade-row")).toHaveCount(2);

  await mePane.getByRole("button", { name: "해제", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-trade-row")).toHaveCount(10);

  await calendar.locator("[data-day='2026-11-26']").click();
  await expect(mePane.getByTestId("phone-me-trade-row")).toHaveCount(8);

  const metrics = await page.evaluate(() => ({
    domCount: document.querySelectorAll("*").length,
    tradeRows: document.querySelectorAll("[data-testid='phone-me-trade-row']").length,
  }));
  expect(metrics.domCount).toBeLessThanOrEqual(1500);
  expect(metrics.tradeRows).toBe(8);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await mePane.getByRole("tab", { name: "모으기", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-accumulate-section")).toContainText("삼성전자");
  await expect(mePane.getByTestId("phone-me-accumulate-section")).toContainText("누적 15주");

  await mePane.getByRole("tab", { name: "백테스트", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-backtest-section")).toContainText("돌파 추세 전략");
  await expect(mePane.getByTestId("phone-me-backtest-section")).toContainText("거래 64건");

  await mePane.getByRole("tab", { name: "계좌", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-account-section")).toBeVisible();

  await mePane.getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
});

test("일지 자료가 없으면 EmptyState로 알리고 범위 문구를 숨긴다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, []);

  await page.goto("/?tab=me&section=journal");
  const mePane = page.locator("[data-phone-pane='me']");
  const journal = mePane.getByTestId("phone-me-journal-section");
  await expect(journal).toContainText("일지 자료가 없습니다");
  await expect(mePane.getByTestId("phone-me-journal-range")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-journal-kpis")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-calendar")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-matrix")).toHaveCount(0);
});

test("공개 모드에서도 계정 카드가 보이고 개인 엔진 요청을 보내지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  let tradingRequests = 0;
  let ordersRequests = 0;
  let accumulateRequests = 0;

  scenario.on(
    (url) => url.pathname.startsWith("/api/trading/"),
    () => {
      tradingRequests += 1;
      return { status: 404, body: {} };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/system/orders",
    () => {
      ordersRequests += 1;
      return { status: 404, body: {} };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/accumulate" || url.pathname.startsWith("/api/accumulate/"),
    () => {
      accumulateRequests += 1;
      return { status: 404, body: {} };
    },
  );

  await page.goto("/?tab=me");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "계정 설정", exact: true })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "일반 · 화면 설정", exact: true })).toBeVisible();
  await expect(mePane.getByTestId("phone-me-journal-section")).toContainText("이 기기에서는 일지를 볼 수 없습니다");

  const statusText = await mePane.getByTestId("phone-me-status").innerText();
  expect(statusText).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  await mePane.getByRole("tab", { name: "모으기", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-accumulate-section")).toContainText("이 기기에서는 모으기를 볼 수 없습니다");

  expect(tradingRequests).toBe(0);
  expect(ordersRequests).toBe(0);
  expect(accumulateRequests).toBe(0);
});

test("모으기와 백테스트 편집 단추가 각 전체 페이지로 이동한다", async ({ page, scenario }) => {
  seedJournalHistory(scenario, []);
  seedAccumulateAndBacktest(scenario);

  await page.goto("/?tab=me&section=accumulate");
  const mePane = page.locator("[data-phone-pane='me']");
  await mePane.getByRole("button", { name: "모으기 페이지에서 편집", exact: true }).click();
  await expect(page).toHaveURL(/\/accumulate$/);
  await expect(page.getByRole("main", { name: "모으기", exact: true })).toBeVisible();

  await page.goto("/?tab=me&section=backtest");
  await mePane.getByRole("button", { name: "백테스트 페이지에서 편집", exact: true }).click();
  await expect(page).toHaveURL(/\/backtest$/);
  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
});
