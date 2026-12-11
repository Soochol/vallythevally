import type { Page } from "@playwright/test";
import { CODE, marketLayout, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { KEY_ONE } from "./fixtures/vault-engine";
import { cell, chartOf, expect, type Scenario } from "./harness";

const ACCOUNT_TEXT = "요청이 잠시 많아 곧 다시 불러옵니다";
const CROWDED_TEXT = "공용 조회가 몰렸습니다";
const STOPPED_TEXT = "요청이 잠시 많아 불러오지 못했습니다";
const REFUSE_AFTER_SECONDS = 3;

type Reason = "account_read_limit" | "rate_limited";

function refuseChartLoads(scenario: Scenario, reason: Reason) {
  const state = { remaining: 0, loads: 0 };
  const isChartLoad = (url: URL) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D" && url.searchParams.get("limit") === "500" && !url.searchParams.has("before");
  scenario.on(
    (url) => isChartLoad(url) && state.remaining > 0,
    () => {
      state.remaining -= 1;
      state.loads += 1;
      const retryAt = Math.floor(scenario.now / 1000) + REFUSE_AFTER_SECONDS;
      return { status: 429, headers: { "retry-after": String(REFUSE_AFTER_SECONDS) }, body: { error: { code: "kiwoom_unavailable", message: "서버 문장", reason, retryAt, manualActionRequired: false } } };
    },
  );
  scenario.on((url) => isChartLoad(url) && state.remaining === 0, () => {
    state.loads += 1;
    return { body: scenario.market.page({ symbol: CODE, period: "D", venue: "combined", limit: 500, before: null }) };
  });
  return state;
}

async function openRefused(page: Page, scenario: Scenario, reason: Reason, refusals: number) {
  const state = refuseChartLoads(scenario, reason);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  state.remaining = refusals;
  state.loads = 0;
  await page.reload();
  return state;
}

test.beforeEach(async ({ context, scenario }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
});

test("계정 한도로 거절된 차트 칸은 중립 문구를 보이고 누르지 않아도 스스로 다시 불러온다", async ({ page, scenario }) => {
  const state = await openRefused(page, scenario, "account_read_limit", 1);
  const alert = cell(page).getByRole("alert");
  await expect(alert).toContainText(ACCOUNT_TEXT);
  await expect(alert).not.toContainText(CROWDED_TEXT);
  await expect(alert).not.toContainText(/키움|한투|증권사|점검|장애/);
  await expect(alert.getByRole("button", { name: "다시 시도" })).toBeVisible();
  await expect(alert).toBeHidden();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]/);
  expect(state.loads).toBe(2);
});

test("공용 조회 혼잡은 공용 문구로 남고 그 칸도 스스로 다시 불러온다", async ({ page, scenario }) => {
  const state = await openRefused(page, scenario, "rate_limited", 1);
  const alert = cell(page).getByRole("alert");
  await expect(alert).toContainText(CROWDED_TEXT);
  await expect(alert).not.toContainText(ACCOUNT_TEXT);
  await expect(alert).toBeHidden();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]/);
  expect(state.loads).toBe(2);
});

test("자동 재적재 뒤에도 거절되면 더 부르지 않고 곧 불러온다는 말을 거두며 다시 시도로 받는다", async ({ page, scenario }) => {
  const state = await openRefused(page, scenario, "account_read_limit", 2);
  const alert = cell(page).getByRole("alert");
  await expect(alert).toContainText(ACCOUNT_TEXT);
  await expect(alert).toContainText(STOPPED_TEXT);
  await expect(alert).not.toContainText(ACCOUNT_TEXT);
  expect(state.loads).toBe(2);
  await alert.getByRole("button", { name: "다시 시도" }).click();
  await expect(alert).toBeHidden();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]/);
  expect(state.loads).toBe(3);
});
