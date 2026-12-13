import type { StrategySummary } from "../src/api/generated/StrategySummary";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { fillDaysAsked } from "./fixtures/journal-direct";
import type { PublicSession } from "./fixtures/public-mode-data";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { expect, type Scenario, test as localTest } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const PUBLIC_SESSION: PublicSession = {
  provider: "google",
  createdAt: Date.parse("2026-11-27T09:30:00+09:00") / 1000,
};

const FORBIDDEN_CONNECTION_PATTERN = /(키움|한투|한국투자|점검|장애|kiwoom|kis)/i;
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

test("공개 모드는 개인 엔진에 연결돼 있어도 계좌 구획이 이 기기에서는 볼 수 없다는 막힘을 보이고 계좌 조회를 보내지 않는다", async ({ page, context, kiwoom, gateway }) => {
  await showDirectMeta(context, gateway);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };

  await page.goto("/?tab=me");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();

  const accountSection = mePane.getByTestId("phone-me-account-section");
  await expect(accountSection).toContainText("이 기기에서는 계좌를 볼 수 없습니다");
  await expect(accountSection).toHaveAttribute("data-leased-quotes", "0");
  await expect(accountSection.getByTestId("phone-me-balance-hero")).toHaveCount(0);
  await expect(accountSection.getByTestId("phone-me-holdings")).toHaveCount(0);
  await expect(accountSection.getByTestId("phone-me-open-orders")).toHaveCount(0);
  await expect(accountSection.getByRole("button", { name: /^(주문|매수|매도|정정|취소|일괄 취소)$/ })).toHaveCount(0);
  expect(await accountSection.innerText()).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);
  expect(kiwoom.apiRequests.filter((request) => request.apiId === "kt00018" || request.apiId === "ka10075")).toEqual([]);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("내 것 탭에서 공개 모드 일지 구획은 막힘을 보이고 체결 조회를 보내지 않으며 백테스트 구획과 설정 열기는 그대로다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(new Date("2026-11-27T10:30:00+09:00"));
  await showDirectMeta(context, gateway);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  seedBacktest(scenario);

  await page.goto("/?tab=me&section=journal");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();

  const statusText = await mePane.getByTestId("phone-me-status").innerText();
  expect(statusText).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  const journal = mePane.getByTestId("phone-me-journal-section");
  await expect(journal).toContainText("이 기기에서는 일지를 볼 수 없습니다");
  await expect(mePane.getByTestId("phone-me-journal-kpis")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-calendar")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-matrix")).toHaveCount(0);
  expect(fillDaysAsked(kiwoom)).toEqual([]);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await expect(mePane.getByRole("tab", { name: "모으기", exact: true })).toHaveCount(0);

  await mePane.getByRole("tab", { name: "백테스트", exact: true }).click();
  await expect(mePane.getByTestId("phone-me-backtest-section")).toContainText("돌파 추세 전략");
  await expect(mePane.getByTestId("phone-me-backtest-section")).toContainText("거래 64건");

  await mePane.getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
});

localTest("게이트웨이가 없는 로컬 모드는 계좌 구획이 연결 안 됨, 일지 구획이 막힘을 보이고 주문·계좌 요청을 보내지 않는다", async ({ page, scenario }) => {
  await page.goto("/?tab=me");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane.getByTestId("phone-me-account-section")).toContainText("연결 안 됨");
  await mePane.getByRole("tab", { name: "일지", exact: true }).click();
  const journal = mePane.getByTestId("phone-me-journal-section");
  await expect(journal).toContainText("이 기기에서는 일지를 볼 수 없습니다");
  await expect(mePane.getByTestId("phone-me-journal-range")).toHaveCount(0);
  await expect(mePane.getByTestId("phone-me-journal-kpis")).toHaveCount(0);
  const paths = scenario.requests.map((r) => new URL(r.url()).pathname);
  expect(paths.filter((p) => p.startsWith("/api/trading") || p === "/api/system/orders")).toEqual([]);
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
