import type { AccumulateOverview } from "../src/api/generated/AccumulateOverview";
import type { AccumulateRule } from "../src/api/generated/AccumulateRule";
import type { AccumulateRuleInput } from "../src/api/generated/AccumulateRuleInput";
import type { AccumulateRuleModeInput } from "../src/api/generated/AccumulateRuleModeInput";
import type { AccumulateRun } from "../src/api/generated/AccumulateRun";
import type { AccumulateSettingsInput } from "../src/api/generated/AccumulateSettingsInput";
import type { OrdersAccount } from "../src/api/generated/OrdersAccount";
import { expect, test, type Scenario } from "./harness";

test.use({ clockStart: "20261130083000", viewport: { width: 1440, height: 900 } });

const READY_ACCOUNT: OrdersAccount = {
  keyId: "kiwoom-1",
  broker: "kiwoom",
  alias: "키움",
  market: true,
  state: "on",
  accountRef: "acc-kiwoom-12",
  accountTail: "12",
};

const SECOND_ACCOUNT: OrdersAccount = {
  keyId: "kis-1",
  broker: "kis",
  alias: "한투",
  market: false,
  state: "on",
  accountRef: "acc-kis-87",
  accountTail: "87",
};

const OFF_ACCOUNT: OrdersAccount = {
  keyId: "kiwoom-off",
  broker: "kiwoom",
  alias: "키움",
  market: true,
  state: "off",
  accountRef: null,
  accountTail: "99",
};

const NEXT_RUN_TS = Math.floor(Date.parse("2026-11-30T09:05:00+09:00") / 1000);
const RUN_TS_1 = Math.floor(Date.parse("2026-11-27T09:05:00+09:00") / 1000);
const RUN_TS_2 = Math.floor(Date.parse("2026-11-26T09:05:00+09:00") / 1000);
const RUN_TS_3 = Math.floor(Date.parse("2026-11-23T09:05:00+09:00") / 1000);

interface AccumulateFixtureOptions {
  accounts?: OrdersAccount[];
  rules?: AccumulateRule[];
  runs?: AccumulateRun[];
  paused?: boolean;
  dailyLimitWon?: number;
}

function installAccumulateFixture(scenario: Scenario, options: AccumulateFixtureOptions = {}) {
  const accounts = options.accounts ?? [READY_ACCOUNT, SECOND_ACCOUNT];
  let rules: AccumulateRule[] = structuredClone(options.rules ?? []);
  let runs: AccumulateRun[] = structuredClone(options.runs ?? []);
  let settings = { paused: options.paused ?? false, dailyLimitWon: options.dailyLimitWon ?? 1_000_000, updatedAt: NEXT_RUN_TS };
  let nextRuleSeq = rules.length + 1;
  let nextRunId = runs.reduce((max, run) => Math.max(max, run.id), 10) + 1;

  const createdRequests: Array<{ body: AccumulateRuleInput; orderHeader: string | undefined }> = [];
  const modeRequests: Array<{ id: string; body: AccumulateRuleModeInput; orderHeader: string | undefined }> = [];
  const settingsRequests: AccumulateSettingsInput[] = [];
  const runsQueries: Array<{ outcome: string | null; rule: string | null }> = [];

  const symbolNames: Record<string, string> = {
    "005930": "삼성전자",
    "000660": "SK하이닉스",
    "069500": "KODEX 200",
    "360750": "TIGER 미국S&P500",
  };
  const symbolPrices: Record<string, number> = {
    "005930": 58_400,
    "000660": 171_500,
    "069500": 34_250,
    "360750": 21_480,
  };

  scenario.on("/api/quotes", (request) => {
    const raw = new URL(request.url()).searchParams.get("symbols") ?? "";
    const codes = raw.split(",").filter(Boolean);
    return {
      body: codes.map((symbol) => ({
        symbol,
        price: symbolPrices[symbol] ?? 50_000,
        change: 400,
        changeRate: 0.7,
        volume: 100_000,
        t: NEXT_RUN_TS,
        source: "polled",
      })),
    };
  });

  scenario.on(
    (url) => url.pathname === "/api/accumulate",
    () => {
      const overview: AccumulateOverview = {
        settings,
        rules,
        accounts,
        todaySpentWon: 0,
        monthFilledWon: runs
          .filter((run) => run.outcome === "filled")
          .reduce((sum, run) => sum + (run.filledAmountWon || run.amountWon), 0),
      };
      return { body: overview };
    },
  );

  scenario.on(
    (url) => url.pathname === "/api/accumulate/rules",
    (request) => {
      const body: AccumulateRuleInput = request.postDataJSON();
      createdRequests.push({ body, orderHeader: request.headers()["x-vally-order"] });
      const created: AccumulateRule = {
        id: `rule-${nextRuleSeq++}`,
        code: body.code,
        symbolName: symbolNames[body.code] ?? body.code,
        accountRef: body.accountRef,
        mode: body.mode ?? "dry_run",
        basis: body.basis,
        amountWon: body.amountWon ?? 0,
        quantity: body.quantity ?? 0,
        carryEnabled: body.carryEnabled,
        carryWon: 0,
        cycle: body.cycle,
        weekdays: body.weekdays,
        monthDay: body.monthDay,
        atMinute: body.atMinute,
        orderKind: body.orderKind,
        priceCapWon: body.priceCapWon,
        enabled: body.enabled,
        totalQuantity: 0,
        totalCostWon: 0,
        nextRunAt: NEXT_RUN_TS,
        createdAt: NEXT_RUN_TS,
        updatedAt: NEXT_RUN_TS,
      };
      rules = [created, ...rules];
      return { body: created };
    },
  );

  scenario.on(
    (url) => /^\/api\/accumulate\/rules\/[^/]+$/.test(url.pathname),
    (request) => {
      const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
      if (request.method() === "DELETE") {
        rules = rules.filter((rule) => rule.id !== id);
        return { status: 204 };
      }
      const body: AccumulateRuleInput = request.postDataJSON();
      let updated: AccumulateRule | null = null;
      rules = rules.map((rule) => {
        if (rule.id !== id) return rule;
        updated = {
          ...rule,
          code: body.code,
          symbolName: symbolNames[body.code] ?? body.code,
          accountRef: body.accountRef,
          basis: body.basis,
          amountWon: body.amountWon ?? rule.amountWon,
          quantity: body.quantity ?? rule.quantity,
          carryEnabled: body.carryEnabled,
          cycle: body.cycle,
          weekdays: body.weekdays,
          monthDay: body.monthDay,
          atMinute: body.atMinute,
          orderKind: body.orderKind,
          priceCapWon: body.priceCapWon,
          enabled: body.enabled,
          updatedAt: NEXT_RUN_TS,
        };
        return updated;
      });
      return { body: updated };
    },
  );

  scenario.on(
    (url) => /^\/api\/accumulate\/rules\/[^/]+\/mode$/.test(url.pathname),
    (request) => {
      const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
      const body: AccumulateRuleModeInput = request.postDataJSON();
      modeRequests.push({ id, body, orderHeader: request.headers()["x-vally-order"] });
      let updated: AccumulateRule | null = null;
      rules = rules.map((rule) => {
        if (rule.id !== id) return rule;
        updated = {
          ...rule,
          mode: body.mode,
          totalQuantity: body.mode === "live" ? 0 : rule.totalQuantity,
          totalCostWon: body.mode === "live" ? 0 : rule.totalCostWon,
        };
        return updated;
      });
      return { body: updated };
    },
  );

  scenario.on(
    (url) => /^\/api\/accumulate\/rules\/[^/]+\/dry-run$/.test(url.pathname),
    (request) => {
      const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
      const rule = rules.find((item) => item.id === id)!;
      const priceWon = symbolPrices[rule.code] ?? 50_000;
      const quantity = rule.basis === "amount" ? Math.max(1, Math.floor((rule.amountWon + rule.carryWon) / priceWon)) : rule.quantity;
      const run: AccumulateRun = {
        id: nextRunId++,
        ruleId: rule.id,
        tradingDay: "2026-11-30",
        trigger: "manual",
        outcome: "dry_run",
        reason: null,
        code: rule.code,
        symbolName: rule.symbolName,
        accountRef: rule.accountRef,
        quantity,
        priceWon,
        amountWon: quantity * priceWon,
        filledQuantity: 0,
        filledAmountWon: 0,
        commandId: null,
        notified: false,
        createdAt: NEXT_RUN_TS,
        updatedAt: NEXT_RUN_TS,
      };
      runs = [run, ...runs];
      return { body: run };
    },
  );

  scenario.on(
    (url) => url.pathname === "/api/accumulate/settings",
    (request) => {
      const body: AccumulateSettingsInput = request.postDataJSON();
      settingsRequests.push(body);
      settings = { paused: body.paused, dailyLimitWon: body.dailyLimitWon, updatedAt: NEXT_RUN_TS };
      return { body: settings };
    },
  );

  scenario.on(
    (url) => url.pathname === "/api/accumulate/runs",
    (request) => {
      const params = new URL(request.url()).searchParams;
      const outcome = params.get("outcome");
      const ruleId = params.get("rule");
      runsQueries.push({ outcome, rule: ruleId });
      const filtered = runs.filter(
        (run) =>
          (outcome === null || run.outcome === outcome) &&
          (ruleId === null || run.ruleId === ruleId),
      );
      return { body: { runs: filtered, nextBeforeId: null } };
    },
  );

  return { createdRequests, modeRequests, settingsRequests, runsQueries };
}

const SAMPLE_RULES: AccumulateRule[] = [
  {
    id: "r1",
    code: "005930",
    symbolName: "삼성전자",
    accountRef: "acc-kiwoom-12",
    mode: "dry_run",
    basis: "amount",
    amountWon: 120_000,
    quantity: 1,
    carryEnabled: true,
    carryWon: 12_000,
    cycle: "weekly",
    weekdays: ["mon"],
    monthDay: null,
    atMinute: 545,
    orderKind: "market",
    priceCapWon: 65_000,
    enabled: true,
    totalQuantity: 10,
    totalCostWon: 550_000,
    nextRunAt: NEXT_RUN_TS,
    createdAt: RUN_TS_3,
    updatedAt: RUN_TS_3,
  },
  {
    id: "r2",
    code: "000660",
    symbolName: "SK하이닉스",
    accountRef: "acc-kis-87",
    mode: "live",
    basis: "quantity",
    amountWon: 0,
    quantity: 1,
    carryEnabled: false,
    carryWon: 0,
    cycle: "daily",
    weekdays: [],
    monthDay: null,
    atMinute: 600,
    orderKind: "best_limit",
    priceCapWon: null,
    enabled: true,
    totalQuantity: 3,
    totalCostWon: 500_000,
    nextRunAt: NEXT_RUN_TS + 3300,
    createdAt: RUN_TS_3,
    updatedAt: RUN_TS_3,
  },
];

const SAMPLE_RUNS: AccumulateRun[] = [
  {
    id: 3,
    ruleId: "r1",
    tradingDay: "2026-11-27",
    trigger: "scheduled",
    outcome: "dry_run",
    reason: null,
    code: "005930",
    symbolName: "삼성전자",
    accountRef: "acc-kiwoom-12",
    quantity: 2,
    priceWon: 58_000,
    amountWon: 116_000,
    filledQuantity: 0,
    filledAmountWon: 0,
    commandId: null,
    notified: false,
    createdAt: RUN_TS_1,
    updatedAt: RUN_TS_1,
  },
  {
    id: 2,
    ruleId: "r1",
    tradingDay: "2026-11-26",
    trigger: "scheduled",
    outcome: "skipped",
    reason: "vi_active",
    code: "005930",
    symbolName: "삼성전자",
    accountRef: "acc-kiwoom-12",
    quantity: 0,
    priceWon: 58_200,
    amountWon: 0,
    filledQuantity: 0,
    filledAmountWon: 0,
    commandId: null,
    notified: true,
    createdAt: RUN_TS_2,
    updatedAt: RUN_TS_2,
  },
  {
    id: 1,
    ruleId: "r2",
    tradingDay: "2026-11-23",
    trigger: "scheduled",
    outcome: "filled",
    reason: null,
    code: "000660",
    symbolName: "SK하이닉스",
    accountRef: "acc-kis-87",
    quantity: 1,
    priceWon: 168_000,
    amountWon: 168_000,
    filledQuantity: 1,
    filledAmountWon: 168_000,
    commandId: "acc-r2-20261123",
    notified: false,
    createdAt: RUN_TS_3,
    updatedAt: RUN_TS_3,
  },
];

test("레일에서 주식 모으기로 들어가 새 모으기 규칙을 기본 모의 실행으로 만든다", async ({ page, scenario }) => {
  const fx = installAccumulateFixture(scenario, { accounts: [READY_ACCOUNT] });
  await page.goto("/");

  await page.getByRole("navigation", { name: "페이지 메뉴" }).getByRole("link", { name: "모으기", exact: true }).click();
  await expect(page).toHaveURL(/\/accumulate$/);
  await expect(page.getByRole("heading", { name: "주식 모으기", level: 1 })).toBeVisible();
  await expect(page.getByText(/아직 모으기 규칙이 없습니다/)).toBeVisible();

  await page.getByRole("button", { name: "+ 새 규칙" }).click();
  const dialog = page.getByRole("dialog", { name: "새 모으기 규칙" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("실행 계좌")).toHaveCount(0);

  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("삼성전자");
  await dialog.getByRole("option", { name: /삼성전자/ }).first().click();
  await dialog.getByRole("button", { name: "저장", exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect.poll(() => fx.createdRequests.length).toBe(1);
  expect(fx.createdRequests[0]!.body.mode).toBe("dry_run");
  expect(fx.createdRequests[0]!.body.confirmLive).toBe(false);
  expect(fx.createdRequests[0]!.body.code).toBe("005930");
  await expect(page.getByRole("button", { name: "삼성전자 실행 모드: 모의 실행" })).toBeVisible();
});

test("실주문 전환 확인을 취소하면 모의 실행으로 남고, 체크 후 확인하면 confirmLive와 주문 헤더를 보낸다", async ({ page, scenario }) => {
  const fx = installAccumulateFixture(scenario, { rules: SAMPLE_RULES, runs: SAMPLE_RUNS });
  await page.goto("/accumulate");

  const modeBtn = page.getByRole("button", { name: "삼성전자 실행 모드: 모의 실행" });
  await expect(modeBtn).toBeVisible();
  await modeBtn.click();

  const confirmDialog = page.getByRole("dialog", { name: "실주문으로 전환" });
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog.getByRole("button", { name: "실주문으로 전환" })).toBeDisabled();

  await confirmDialog.getByRole("button", { name: "모의로 유지" }).click();
  await expect(confirmDialog).toBeHidden();
  expect(fx.modeRequests).toHaveLength(0);
  await expect(modeBtn).toBeVisible();

  await modeBtn.click();
  await confirmDialog.getByRole("checkbox").check();
  await expect(confirmDialog.getByRole("button", { name: "실주문으로 전환" })).toBeEnabled();
  await confirmDialog.getByRole("button", { name: "실주문으로 전환" }).click();

  await expect(confirmDialog).toBeHidden();
  await expect.poll(() => fx.modeRequests.length).toBe(1);
  expect(fx.modeRequests[0]).toEqual({
    id: "r1",
    body: { mode: "live", confirmLive: true },
    orderHeader: "1",
  });
  await expect(page.getByRole("button", { name: "삼성전자 실행 모드: 실주문" })).toBeVisible();
});

test("지금 1회 모의 실행 결과가 타임라인에 모의·수동으로 올라오고, 전체 일시정지 띠와 타임라인 필터가 동작한다", async ({ page, scenario }) => {
  const fx = installAccumulateFixture(scenario, { rules: SAMPLE_RULES, runs: SAMPLE_RUNS });
  await page.goto("/accumulate");

  const firstRule = page.locator('[data-rule-id="r1"]');
  await firstRule.getByRole("button", { name: "지금 1회 모의 실행" }).click();

  const timeline = page.getByRole("list", { name: "실행 이력" });
  await expect(timeline.getByText("모의·수동").first()).toBeVisible();

  await page.getByRole("button", { name: "전체 일시정지" }).click();
  await expect(page.getByText("전체 일시정지 중입니다. 예정된 모으기 실행이 모두 스킵됩니다.")).toBeVisible();
  await expect.poll(() => fx.settingsRequests.at(-1)?.paused).toBe(true);

  await page.getByRole("button", { name: "다시 시작" }).click();
  await expect(page.getByText("전체 일시정지 중입니다. 예정된 모으기 실행이 모두 스킵됩니다.")).toHaveCount(0);

  await page.getByRole("button", { name: "스킵", exact: true }).click();
  await expect(timeline.getByText("사유: VI 발동 중")).toBeVisible();
  await expect(timeline.getByText("텔레그램 알림 보냄")).toBeVisible();
  await expect(timeline.getByRole("listitem")).toHaveCount(1);

  await page.getByRole("button", { name: "전체", exact: true }).click();
  await page.getByLabel("규칙으로 거르기").selectOption("r2");
  await expect(timeline.getByRole("listitem")).toHaveCount(1);
  await expect(timeline.getByText("SK하이닉스")).toBeVisible();
});

test("주문 사용이 꺼진 계좌뿐이면 실주문 전환을 막고 시스템 설정으로 안내한다", async ({ page, scenario }) => {
  const offRule: AccumulateRule = { ...SAMPLE_RULES[0]!, accountRef: OFF_ACCOUNT.keyId };
  installAccumulateFixture(scenario, { accounts: [OFF_ACCOUNT], rules: [offRule], runs: [] });
  await page.goto("/accumulate");

  await expect(page.getByText(/주문 사용이 켜진 계좌가 없어 실주문 전환이 막혀 있습니다/)).toBeVisible();
  await page.getByRole("button", { name: "삼성전자 실행 모드: 모의 실행" }).click();

  const confirmDialog = page.getByRole("dialog", { name: "실주문으로 전환" });
  await expect(confirmDialog.getByRole("button", { name: "실주문으로 전환" })).toBeDisabled();
  await confirmDialog.getByRole("button", { name: "시스템 설정 열기" }).click();
  await expect(page.getByRole("dialog", { name: "시스템 설정", exact: true })).toBeVisible();
});

const THEMES = ["editorial-dark", "editorial-light", "bento-dark", "bento-light"] as const;

for (const theme of THEMES) {
  test(`${theme} 테마의 1440 폭에서 가로 넘침이 없다`, async ({ page, scenario }) => {
    installAccumulateFixture(scenario, { rules: SAMPLE_RULES, runs: SAMPLE_RUNS });
    await page.addInitScript((value) => localStorage.setItem("vally.theme", value), theme);
    await page.goto("/accumulate");
    await expect(page.getByTestId("accumulate-page")).toBeVisible();
    await expect(page.locator('[data-rule-id="r1"]')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test.describe("390×844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("390 폭에서 가로 넘침이 없고 더보기 시트에서 모으기에 진입한다", async ({ page, scenario }) => {
    installAccumulateFixture(scenario, { rules: SAMPLE_RULES, runs: SAMPLE_RUNS });
    await page.goto("/market");
    await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "더보기", exact: true }).click();
    await page.getByRole("dialog", { name: "더보기", exact: true }).getByRole("button", { name: "모으기", exact: true }).click();
    await expect(page).toHaveURL(/\/accumulate$/);
    await expect(page.getByTestId("accumulate-page")).toBeVisible();
    await expect(page.locator('[data-rule-id="r1"]')).toBeVisible();
    const overflow = await page.evaluate(() => {
      const pageEl = document.querySelector('[data-testid="accumulate-page"]')!;
      return Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        pageEl.scrollWidth - pageEl.clientWidth,
      );
    });
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
