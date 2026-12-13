import type { FillDay } from "../src/api/generated/contract/FillDay";
import type { StrategySummary } from "../src/api/generated/StrategySummary";
import type { TradingBalance } from "../src/api/generated/TradingBalance";
import type { TradingOpenOrder } from "../src/api/generated/TradingOpenOrder";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { kiwoomFillsOf } from "./fixtures/journal-direct";
import type { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import type { PublicSession } from "./fixtures/public-mode-data";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { expect, type Scenario, test as localTest } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const PUBLIC_SESSION: PublicSession = {
  provider: "google",
  createdAt: Date.parse("2026-11-27T09:30:00+09:00") / 1000,
};

const FORBIDDEN_CONNECTION_PATTERN = /(키움|한투|한국투자|점검|장애|kiwoom|kis)/i;
const kstMs = (day: string, clock: string): number => Date.parse(`${day}T${clock}+09:00`);

function buildMatrixFixtureDays(): readonly FillDay[] {
  const day26Items: FillDay["items"] = [];
  for (let i = 0; i < 8; i += 1) {
    const win = i < 6;
    const mm = String(i * 2).padStart(2, "0");
    const sellMm = String(i * 2 + 1).padStart(2, "0");
    day26Items.push(
      { orderNo: `M1B${i}`, symbol: "005930", side: "buy", quantity: 10, price: 20_000, filledAtMs: kstMs("2026-11-26", `09:${mm}:00`), venue: "krx" },
      { orderNo: `M1S${i}`, symbol: "005930", side: "sell", quantity: 10, price: win ? 21_000 : 19_400, filledAtMs: kstMs("2026-11-26", `09:${sellMm}:00`), venue: "krx" },
    );
  }
  const day27Items: FillDay["items"] = [
    { orderNo: "M2B1", symbol: "005930", side: "buy", quantity: 20, price: 70_000, filledAtMs: kstMs("2026-11-27", "10:15:00"), venue: "krx" },
    { orderNo: "M2S1", symbol: "005930", side: "sell", quantity: 20, price: 69_000, filledAtMs: kstMs("2026-11-27", "10:42:00"), venue: "krx" },
    { orderNo: "M2B2", symbol: "000660", side: "buy", quantity: 5, price: 200_000, filledAtMs: kstMs("2026-11-27", "10:20:00"), venue: "krx" },
    { orderNo: "M2S2", symbol: "000660", side: "sell", quantity: 5, price: 204_000, filledAtMs: kstMs("2026-11-27", "10:50:00"), venue: "krx" },
  ];
  return [
    { day: "20261126", items: day26Items },
    { day: "20261127", items: day27Items },
  ];
}

function buildSampleBalance(holdingCount = 3): TradingBalance {
  const baseHoldings: TradingBalance["holdings"] = [
    {
      code: "000660",
      name: "SK하이닉스",
      quantity: 120,
      sellableQuantity: 120,
      averagePrice: 197_200,
      currentPrice: 203_316,
      evaluationProfit: 734_000,
      profitRateCenti: 284,
    },
    {
      code: "012450",
      name: "한화에어로스페이스",
      quantity: 30,
      sellableQuantity: 30,
      averagePrice: 205_300,
      currentPrice: 229_033,
      evaluationProfit: 712_000,
      profitRateCenti: 610,
    },
    {
      code: "005380",
      name: "현대차",
      quantity: 40,
      sellableQuantity: 40,
      averagePrice: 204_400,
      currentPrice: 199_550,
      evaluationProfit: -194_000,
      profitRateCenti: -190,
    },
  ];
  const extraCount = Math.max(0, holdingCount - baseHoldings.length);
  const extraHoldings: TradingBalance["holdings"] = Array.from({ length: extraCount }, (_, idx) => ({
    code: String(200000 + idx).padStart(6, "0"),
    name: `보유종목${idx + 1}`,
    quantity: 10,
    sellableQuantity: 10,
    averagePrice: 50_000,
    currentPrice: 51_000,
    evaluationProfit: 10_000,
    profitRateCenti: 200,
  }));
  return {
    accountRef: ACCOUNT,
    holdings: [...baseHoldings, ...extraHoldings],
    creditHoldings: [],
    totalPurchase: 46_946_300,
    totalEvaluation: 48_215_300,
    totalProfit: 1_269_000,
  };
}

const SAMPLE_OPEN_ORDERS: readonly TradingOpenOrder[] = [
  {
    orderNo: "0000001",
    code: "000660",
    name: "SK하이닉스",
    side: "buy",
    quantity: 20,
    price: 213_000,
    openQuantity: 20,
    status: "open",
    orderedAt: "101205",
    originalOrderNo: null,
    venue: "krx",
  },
  {
    orderNo: "0000002",
    code: "005380",
    name: "현대차",
    side: "sell",
    quantity: 40,
    price: 254_000,
    openQuantity: 40,
    status: "open",
    orderedAt: "102540",
    originalOrderNo: null,
    venue: "krx",
  },
];

function seedDirectAccount(kiwoom: SyntheticKiwoom, days: readonly FillDay[], holdingCount = 3) {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  const sample = buildSampleBalance(holdingCount);
  const fillsAnswer = kiwoomFillsOf(days);
  kiwoom.apiAnswer = (request) => {
    if (request.apiId === "kt00018") {
      return {
        body: JSON.stringify({
          tot_pur_amt: String(sample.totalPurchase),
          tot_evlt_amt: String(sample.totalEvaluation),
          tot_evlt_pl: String(sample.totalProfit),
          acnt_evlt_remn_indv_tot: sample.holdings.map((h) => ({
            stk_cd: `A${h.code}`,
            stk_nm: h.name,
            evltv_prft: String(h.evaluationProfit),
            prft_rt: ((h.profitRateCenti ?? 0) / 100).toFixed(2),
            pur_pric: String(h.averagePrice),
            rmnd_qty: String(h.quantity),
            trde_able_qty: String(h.sellableQuantity),
            cur_prc: String(h.currentPrice),
            crd_tp: "00",
          })),
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    if (request.apiId === "ka10075") {
      return {
        body: JSON.stringify({
          oso: SAMPLE_OPEN_ORDERS.map((o) => ({
            ord_no: o.orderNo,
            stk_cd: o.code,
            ord_qty: String(o.quantity),
            ord_pric: String(o.price),
            oso_qty: String(o.openQuantity),
            io_tp_nm: o.side === "buy" ? "+매수" : "-매도",
            trde_tp: "보통",
            tm: o.orderedAt,
            stex_tp: "1",
          })),
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    return fillsAnswer(request);
  };
}

function seedBacktest(scenario: Scenario) {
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
    (url) => url.pathname === "/v1/documents/strategies",
    () => ({
      status: 200,
      body: strategies.map((strategy) => ({
        kind: "strategies",
        id: strategy.id,
        version: 1,
        deleted: false,
        updatedAtMs: strategy.updatedAt * 1000,
        body: strategy,
      })),
    }),
  );
  scenario.on(
    (url) => url.pathname === "/api/backtest/run",
    () => ({ status: 200, body: { kind: "invalid", diagnostics: [] } }),
  );
}

test.use({ clockStart: "20261127103000", ...PHONE });

test("개인 엔진에 닿을 때 계좌 구획이 총 평가·보유 표·미체결을 읽기 전용으로 보이고 보이는 줄만 구독한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await showDirectMeta(context, gateway);
  seedDirectAccount(kiwoom, [], 30);
  scenario.on((url) => url.pathname === "/api/symbols/012450", () => ({
    body: { code: "012450", name: "한화에어로스페이스", kind: "common", market: "kospi", nxtEnabled: true },
  }));
  const sample = buildSampleBalance(30);
  const priceByCode = new Map(sample.holdings.map((holding) => [holding.code, holding.currentPrice]));
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const url = new URL(request.url());
      const venue = (url.searchParams.get("venue") ?? "combined") as "combined" | "krx" | "nxt";
      const symbols = (url.searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      return {
        status: 200,
        body: symbols.map((symbol) => ({
          symbol,
          price: priceByCode.get(symbol) ?? 50_000,
          change: 0,
          changeRate: 0,
          volume: 100_000,
          t: Math.floor(Date.parse("2026-11-27T10:30:00+09:00") / 1000),
          source: "realtime",
          venue,
        })),
      };
    },
  );

  await page.goto("/?tab=me");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();

  const accountSection = mePane.getByTestId("phone-me-account-section");
  const hero = accountSection.getByTestId("phone-me-balance-hero");
  await expect(hero).toContainText("48,215,300원");
  await expect(hero).toContainText("오늘 +1,269,000원");
  await expect(hero).toContainText(/계좌 \*{4}-\*\*\d{2}/);

  const holdings = accountSection.getByTestId("phone-me-holdings");
  await expect(holdings).toContainText("SK하이닉스");
  await expect(holdings).toContainText("한화에어로스페이스");
  await expect(holdings).toContainText("현대차");

  const openOrders = accountSection.getByTestId("phone-me-open-orders");
  await expect(openOrders.getByTestId("phone-me-open-order-row")).toHaveCount(2);
  await expect(openOrders).toContainText("213,000 × 20");
  await expect(openOrders).toContainText("254,000 × 40");

  const sectionText = await accountSection.innerText();
  expect(sectionText).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  await expect(accountSection.getByRole("button", { name: /^(주문|매수|매도|정정|취소|일괄 취소)$/ })).toHaveCount(0);

  const leased = Number(await accountSection.getAttribute("data-leased-quotes"));
  expect(leased).toBeGreaterThan(0);
  expect(leased).toBeLessThanOrEqual(24);
  expect(leased).toBeLessThan(30);

  const domCount = await page.evaluate(() => document.querySelectorAll("*").length);
  expect(domCount).toBeLessThanOrEqual(1500);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await holdings.getByRole("button", { name: "SK하이닉스" }).click();
  await expect(page).toHaveURL(/screen=stock&code=000660/);
});

test("내 것 탭에서 구획 전환, 일별 손익 달력, 8건 기준 승률 교차표, 설정 열기와 중립 문구를 확인한다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(new Date("2026-11-27T10:30:00+09:00"));
  await showDirectMeta(context, gateway);
  seedDirectAccount(kiwoom, buildMatrixFixtureDays());
  seedBacktest(scenario);

  await page.goto("/?tab=me&section=journal");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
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

  await mePane.getByRole("button", { name: "이전 달", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-journal-range")).toBeVisible();
  await expect(mePane.getByText("일지 자료가 없습니다")).toBeVisible();
  await mePane.getByRole("button", { name: "다음 달", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-journal-kpis")).toContainText("10건");

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await expect(mePane.getByRole("tab", { name: "모으기", exact: true })).toHaveCount(0);

  await mePane.getByRole("tab", { name: "백테스트", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-backtest-section")).toContainText("돌파 추세 전략");
  await expect(mePane.getByTestId("phone-me-backtest-section")).toContainText("거래 64건");

  await mePane.getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
});

localTest("일지 자료가 없으면 EmptyState로 알리되 기간 이동 막대는 유지한다", async ({ page, scenario }) => {
  await page.goto("/?tab=me&section=journal");
  const mePane = page.locator("[data-phone-pane='me']");
  const journal = mePane.getByTestId("phone-me-journal-section");
  await expect(journal).toContainText("일지 자료가 없습니다");
  await expect(mePane.getByTestId("phone-me-journal-range")).toBeVisible();
  await expect(mePane.getByTestId("phone-me-journal-kpis")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-calendar")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-matrix")).toHaveCount(0);
  const paths = scenario.requests.map((r) => new URL(r.url()).pathname);
  expect(paths.filter((p) => p.startsWith("/api/trading"))).toEqual([]);
});

test("공개 모드에서는 계좌 요청이 0건이고 중립 빈 화면과 계정 카드를 보인다", async ({ page, scenario }) => {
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

  const accountSection = mePane.getByTestId("phone-me-account-section");
  await expect(accountSection).toContainText("이 기기에서는 계좌를 볼 수 없습니다");
  await expect(accountSection).toHaveAttribute("data-leased-quotes", "0");
  await expect(accountSection.getByRole("button", { name: /^(주문|매수|매도|정정|취소)$/ })).toHaveCount(0);

  await expect(mePane.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "계정 설정", exact: true })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "일반 · 화면 설정", exact: true })).toBeVisible();

  const statusText = await mePane.getByTestId("phone-me-status").innerText();
  expect(statusText).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);
  expect(await accountSection.innerText()).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  await mePane.getByRole("tab", { name: "일지", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-journal-section")).toContainText("이 기기에서는 일지를 볼 수 없습니다");

  await expect(mePane.getByRole("tab", { name: "모으기", exact: true })).toHaveCount(0);

  expect(tradingRequests).toBe(0);
  expect(ordersRequests).toBe(0);
  expect(accumulateRequests).toBe(0);
});

test("백테스트 편집 단추가 전체 페이지로 이동한다", async ({ page, scenario }) => {
  seedBacktest(scenario);

  await page.goto("/?tab=me&section=backtest");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane.getByRole("button", { name: "모으기", exact: true })).toHaveCount(0);
  await mePane.getByRole("button", { name: "백테스트 페이지에서 편집", exact: true }).click();
  await expect(page).toHaveURL(/\/backtest$/);
  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
});
