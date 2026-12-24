import type { InvestorDay } from "../src/api/generated/InvestorDay";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { InvestorUnit } from "../src/api/generated/InvestorUnit";
import { DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109103000" });

function shiftIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + delta)).toISOString().slice(0, 10);
}

function makeDay(day: string, foreign: number, individual = -200, institution = -100): InvestorDay {
  return {
    day,
    closeWon: 61300,
    changeRateBp: 150,
    volume: 120000,
    turnoverMillionWon: 7300,
    individual,
    foreign,
    institution,
    financialInvestment: institution,
    insurance: 0,
    investmentTrust: 0,
    otherFinancial: 0,
    bank: 0,
    pensionFund: 0,
    privateFund: 0,
    government: 0,
    otherCorporation: 0,
    domesticForeign: 0,
  };
}

function buildRangeDays(from: string, to: string, todayForeign: number): InvestorDay[] {
  const days: InvestorDay[] = [];
  let cursor = from;
  while (cursor <= to) {
    const dow = new Date(`${cursor}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const foreign = cursor === "2026-11-09" ? todayForeign : 300;
      days.push(makeDay(cursor, foreign, -200, -100));
    }
    cursor = shiftIso(cursor, 1);
  }
  return days;
}

function setupInvestorsLayout(scenario: Scenario, extraWindows: readonly { id: string; kind: "watchlist" }[] = []) {
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      { ...chart, link: "a", symbol: "005930" },
      ...extraWindows.map((w) => ({ id: w.id, link: null, kind: w.kind })),
      { id: "investors", link: "a", kind: "investors" },
    ],
  });
}

test("장중 보이는 창은 60초마다 당일 묶음만 폴링해 오늘 행을 덮어쓰고 잠정 점과 연속 강조를 보인다", async ({ page, scenario }) => {
  const requests: Array<{ from: string; to: string; unit: string }> = [];
  let todayForeign = 300;

  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/investor-days",
    (request) => {
      const url = new URL(request.url());
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      const unit: InvestorUnit = url.searchParams.get("unit") === "shares" ? "shares" : "amount";
      requests.push({ from, to, unit });
      const days =
        from === "2026-11-09" && to === "2026-11-09"
          ? [makeDay("2026-11-09", todayForeign, -200, -100)]
          : buildRangeDays(from, to, todayForeign);
      const body: InvestorDayHistory = {
        unit,
        symbol: "005930",
        from,
        to,
        coverage: { kind: "whole_range" },
        days,
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
        estimatedDays: to >= "2026-11-09" ? ["2026-11-09"] : [],
      };
      return { body };
    },
  );

  await page.clock.install({ time: scenario.now });
  setupInvestorsLayout(scenario);
  await page.goto("/chart");

  const win = page.getByTestId("investors-window");
  const todayRow = win.locator('[data-testid="investors-row"][data-day="2026-11-09"]');
  await expect(todayRow).toBeVisible();
  await expect(todayRow).toHaveAttribute("data-estimated", "true");
  await expect(todayRow.getByTestId("investors-estimated-dot")).toBeVisible();
  await expect(todayRow.locator('[data-col="foreign"]')).toHaveText("+3.0");
  await expect(todayRow.locator('[data-col="foreign"]')).toHaveAttribute("data-streak", "buy");
  await expect(win.getByTestId("investors-streak-foreign")).toContainText("연속 순매수");
  await expect(win.getByTestId("investors-streak-individual")).toContainText("연속 순매도");
  expect(requests).toHaveLength(1);

  todayForeign = 900;
  await page.clock.fastForward(60_000);

  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toEqual({ from: "2026-11-09", to: "2026-11-09", unit: "amount" });
  await expect(todayRow.locator('[data-col="foreign"]')).toHaveText("+9.0");
});

test("숨은 일별 투자자 창은 60초가 지나도 당일 폴링 요청을 보내지 않는다", async ({ page, scenario }) => {
  const requests: Array<{ from: string; to: string }> = [];

  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/investor-days",
    (request) => {
      const url = new URL(request.url());
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      requests.push({ from, to });
      const body: InvestorDayHistory = {
        unit: "amount",
        symbol: "005930",
        from,
        to,
        coverage: { kind: "whole_range" },
        days: buildRangeDays(from, to, 300),
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
        estimatedDays: ["2026-11-09"],
      };
      return { body };
    },
  );

  await page.clock.install({ time: scenario.now });
  setupInvestorsLayout(scenario);
  await page.goto("/chart");

  await expect(page.getByTestId("investors-table")).toBeVisible();
  await expect.poll(() => requests.length).toBe(1);

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "히트맵" }).click();
  await expect(page.getByTestId("investors-window")).toBeHidden();

  await page.clock.fastForward(180_000);
  expect(requests).toHaveLength(1);

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await expect(page.getByTestId("investors-table")).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toEqual({ from: "2026-11-09", to: "2026-11-09" });
});

test("공용 모드에서 키움 키 없이 열리고 365일 하한에 닿으면 안내를 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable({
    provider: "google",
    createdAt: Math.floor(Date.parse("2026-11-09T09:00:00+09:00") / 1000),
  });

  const requests: Array<{ from: string; to: string }> = [];
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/investor-days",
    (request) => {
      const url = new URL(request.url());
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      requests.push({ from, to });
      const body: InvestorDayHistory = {
        unit: "amount",
        symbol: "005930",
        from,
        to,
        coverage: { kind: "whole_range" },
        days: buildRangeDays(from, to, 300),
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );

  await page.clock.install({ time: scenario.now });
  setupInvestorsLayout(scenario);
  await page.goto("/chart");

  const win = page.getByTestId("investors-window");
  const scroller = win.getByTestId("investors-scroller");
  await expect(win.getByTestId("investors-table")).toBeVisible();
  await expect(win.getByTestId("investors-connect-gate")).toHaveCount(0);

  for (let pageIndex = 1; pageIndex <= 5; pageIndex += 1) {
    const footer = win.getByTestId("investors-footer");
    if ((await footer.count()) > 0 && (await footer.textContent())?.includes("공용 모드는 최근 1년까지")) {
      break;
    }
    const prevCount = requests.length;
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(() => requests.length).toBeGreaterThan(prevCount);
  }

  await expect(win.getByTestId("investors-footer")).toHaveText("공용 모드는 최근 1년까지");
  expect(requests.every((r) => r.from >= "2025-11-09")).toBe(true);
});

test("공용 모드 429 retryAt 동안 중복 요청을 막고 시간이 지나면 재시도로 복구된다", async ({ page, scenario }) => {
  scenario.publicMode.enable({
    provider: "google",
    createdAt: Math.floor(Date.parse("2026-11-09T09:00:00+09:00") / 1000),
  });

  let attempts = 0;
  const retryAt = Math.floor(Date.parse("2026-11-09T10:30:30+09:00") / 1000);
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/investor-days",
    (request) => {
      attempts += 1;
      if (attempts === 1) {
        return {
          status: 429,
          body: {
            error: {
              code: "kiwoom_unavailable",
              message: "요청이 많아 잠시 뒤 다시 시도해 주세요",
              reason: "rate_limited",
              retryAt,
              manualActionRequired: false,
            },
          },
        };
      }
      const url = new URL(request.url());
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      const body: InvestorDayHistory = {
        unit: "amount",
        symbol: "005930",
        from,
        to,
        coverage: { kind: "whole_range" },
        days: buildRangeDays(from, to, 300),
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );

  await page.clock.install({ time: scenario.now });
  setupInvestorsLayout(scenario);
  await page.goto("/chart");

  const win = page.getByTestId("investors-window");
  const errorBox = win.getByTestId("investors-error");
  await expect(errorBox).toBeVisible();
  await expect(errorBox).toHaveAttribute("data-error-reason", "rate_limited");
  expect(attempts).toBe(1);

  await errorBox.getByRole("button", { name: "다시 시도" }).click();
  expect(attempts).toBe(1);

  await page.clock.fastForward(31_000);
  await errorBox.getByRole("button", { name: "다시 시도" }).click();
  await expect(win.getByTestId("investors-table")).toBeVisible();
  expect(attempts).toBe(2);
});

test("로컬 모드에서 키움 미연결(503 kiwoom_unavailable)이면 연결 안내를 보인다", async ({ page, scenario }) => {
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/investor-days",
    () => ({
      status: 503,
      body: {
        error: {
          code: "kiwoom_unavailable",
          message: "키움 키가 등록되지 않았습니다",
          reason: "not_connected",
          retryAt: null,
          manualActionRequired: false,
        },
      },
    }),
  );

  await page.clock.install({ time: scenario.now });
  setupInvestorsLayout(scenario);
  await page.goto("/chart");

  const gate = page.getByTestId("investors-connect-gate");
  await expect(gate).toBeVisible();
  await expect(gate).toContainText("시세 연결 전입니다");
});
