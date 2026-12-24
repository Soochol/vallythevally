import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerResult } from "../src/api/generated/ScreenerResult";
import { parseChartSettings } from "../src/chart/settings";
import { readyStatus, resultRows } from "./fixtures/screener";
import { saveLayout } from "./harness";
import { cell, expect, test } from "./screener-harness";
import { editor, openScreener, panel, results, rows, savedTo, rerun } from "./screener-page";
import { addCondition, expandEditor, expectSentence, fillNumber, renameScreen, savedEditor } from "./sentence-editor";
import { selectOption } from "./select-option";

const MINUTE_AT_0950 = Date.parse("2026-11-09T09:50:00+09:00") / 1000;
const WATERMARK_AT_0954 = Date.parse("2026-11-09T09:54:00+09:00") / 1000;

function quoteResult(): ScreenerResult {
  const base = resultRows([["110030", "가상분할", "2026-11-09"]], {
    asOf: "2026-11-09",
    universe: 2600,
    excluded: { listedTooShort: 0, historyShort: 1, unconfirmed: 0, minuteUncovered: 100 },
    minuteBasis: {
      session: "open",
      periods: [{ period: "5m", barStart: MINUTE_AT_0950, confirmed: true }],
      quoteWatermark: WATERMARK_AT_0954,
    },
  });
  return {
    ...base,
    rows: [{ ...base.rows[0]!, matchedAt: MINUTE_AT_0950 }],
  };
}

test("호가벽 도달과 호가 총잔량 우위 조건을 편집·검증·저장하고 토글과 15:30 안내를 표시한다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  await page.goto("/chart");
  await openScreener(page);

  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  const dialog = editor(page, "새 조건식");
  await renameScreen(dialog, "호가벽+총잔량");

  await addCondition(dialog, "호가벽 도달");

  await expect(dialog.getByRole("combobox", { name: "조건 1 봉 주기" })).toHaveAttribute("data-value", "5m");
  await expect(dialog.getByText("KRX 호가 · 가격대마다 최댓값(priceMax) 기준")).toBeVisible();
  await expect(dialog.getByText(/1,900\/2,635/)).toHaveCount(0);

  const minWallToggle = dialog.getByRole("button", { name: "조건 1 최소 벽 금액 사용" });
  await expect(minWallToggle).toHaveAttribute("aria-pressed", "true");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최소 벽 금액", exact: true }), "3");
  await selectOption(dialog.getByRole("combobox", { name: "조건 1 기준 봉" }), "previous");
  await selectOption(dialog.getByRole("combobox", { name: "조건 1 판정" }), "break");

  await addCondition(dialog, "호가 총잔량 우위");
  await expect(dialog.getByText(/15:30 마감 동시호가 봉은 총잔량이 없어 거짓입니다/)).toBeVisible();

  const ratioToggle = dialog.getByRole("button", { name: "조건 2 배수 필터 사용" });
  await expect(ratioToggle).toHaveAttribute("aria-pressed", "false");
  await selectOption(dialog.getByRole("combobox", { name: "조건 2 모드" }), "to_buy");
  await expect(ratioToggle).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "조건 2 우위 배수", exact: true })).toHaveText("1.5");

  await fillNumber(dialog.getByRole("button", { name: "조건 2 우위 배수", exact: true }), "0.5");
  await expect(dialog.getByRole("alert")).toContainText("1 이상의 수를 넣으세요");
  await fillNumber(dialog.getByRole("button", { name: "조건 2 우위 배수", exact: true }), "2");
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  const totalToggle = dialog.getByRole("button", { name: "조건 2 최소 총잔량 사용" });
  await totalToggle.click();
  await expect(totalToggle).toHaveAttribute("aria-pressed", "true");
  await fillNumber(dialog.getByRole("button", { name: "조건 2 최소 총잔량", exact: true }), "5");

  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await savedEditor(dialog);

  const stored = scenario.documents.screens().screens[0]!;
  expect(stored.conditions).toEqual([
    {
      kind: "quote_wall",
      period: "5m",
      recentBars: 1,
      side: "ask",
      basis: "previous",
      test: "break",
      minWallWon: 300_000_000,
    },
    {
      kind: "quote_totals",
      period: "5m",
      recentBars: 1,
      mode: "to_buy",
      minRatio: 2,
      minTotalWon: 500_000_000,
    },
  ]);
});

test("호가 총잔량 조건 결과를 클릭하면 KRX 거래소와 총잔량(잔량 단위) 지표로 차트를 연다", async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  const quoteScreen: Screen = {
    id: "qt-5m",
    name: "총잔량 전환",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "quote_totals", period: "5m", recentBars: 1, mode: "to_buy", minRatio: 1.5, minTotalWon: null },
    ],
  };
  scenario.documents.saveScreens({ screens: [quoteScreen], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(quoteResult());

  await page.goto("/chart");
  await openScreener(page);

  await rerun(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(results(page).locator("[data-quote-watermark]")).toContainText("호가 기준 09:54까지");

  const quoteTotalsReq = page.waitForRequest((req) => {
    const url = new URL(req.url());
    return url.pathname === "/api/symbols/110030/quote-totals" && url.searchParams.get("venue") === "krx";
  });
  await rows(page).nth(0).getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할 KRX 5분/);
  await quoteTotalsReq;

  await saveLayout(page);
  await expect.poll(() => {
    const chart = scenario.documents.layout().windows.find((w) => w.kind === "chart");
    const totalsInd = chart ? parseChartSettings(chart.chartSettings).indicators.find((ind) => ind.spec.kind === "quoteTotals") : undefined;
    return totalsInd ? { spec: totalsInd.spec, visible: totalsInd.visible } : null;
  }).toEqual({ spec: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true }, visible: true });
});

test("호가비 조건을 분봉 전용·검증·범위·돌파·최소 총잔량으로 저장하고 새로고침 뒤 복원한다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  await page.goto("/chart");
  await openScreener(page);

  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  const dialog = editor(page, "새 조건식");
  await renameScreen(dialog, "호가비 조건");

  await dialog.getByRole("button", { name: "조건 추가", exact: true }).click();
  const addPopup = page.getByRole("dialog", { name: "조건 추가", exact: true });
  const quoteGroup = addPopup.getByRole("group", { name: "호가 (분봉)", exact: true });
  const ratioChoice = quoteGroup.getByRole("button", { name: "호가비" });
  await expect(ratioChoice).toBeVisible();
  await expect(ratioChoice).toHaveAttribute("title", "매도 총잔량 ÷ 매수 총잔량");
  await expect(ratioChoice).toContainText("매도 총잔량 ÷ 매수 총잔량");
  await ratioChoice.click();

  const periodTrigger = dialog.getByRole("combobox", { name: "조건 1 봉 주기" });
  await expect(periodTrigger).toHaveAttribute("data-value", "5m");
  await periodTrigger.click();
  const periodMenu = page.getByRole("menu", { name: "조건 1 봉 주기", exact: true });
  const periodValues = await periodMenu.locator("[data-option-value]").evaluateAll((els) => els.map((el) => el.getAttribute("data-option-value")));
  expect(periodValues).toEqual(["1m", "3m", "5m", "10m", "15m", "30m", "60m"]);
  await page.keyboard.press("Escape");

  await expect(dialog.getByText("KRX 호가 총잔량(주식 수) 기준 · 돌파·연속 유지는 당일 안에서만 판정 · 15:30 마감 동시호가 봉은 총잔량이 없어 거짓입니다")).toBeVisible();

  const minTotalToggle1 = dialog.getByRole("button", { name: "조건 1 최소 총잔량 사용" });
  await expect(minTotalToggle1).toHaveAttribute("aria-pressed", "false");

  await fillNumber(dialog.getByRole("button", { name: "조건 1 최소", exact: true }), "0");
  await expect(dialog.getByRole("alert")).toContainText("0보다 큰 수를 넣으세요");

  await fillNumber(dialog.getByRole("button", { name: "조건 1 최소", exact: true }), "3");
  await selectOption(dialog.getByRole("combobox", { name: "조건 1 비교" }), "range");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최대", exact: true }), "1");
  await expect(dialog.getByRole("alert")).toContainText("최소보다 작을 수 없습니다");

  await fillNumber(dialog.getByRole("button", { name: "조건 1 최소", exact: true }), "1.2");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최대", exact: true }), "3");
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  await minTotalToggle1.click();
  await expect(minTotalToggle1).toHaveAttribute("aria-pressed", "true");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최소 총잔량", exact: true }), "10");

  await addCondition(dialog, "호가비");
  await selectOption(dialog.getByRole("combobox", { name: "조건 2 판정" }), "breakout");
  await fillNumber(dialog.getByRole("button", { name: "조건 2 돌파 값", exact: true }), "0");
  await expect(dialog.getByRole("alert")).toContainText("0보다 큰 수를 넣으세요");
  await fillNumber(dialog.getByRole("button", { name: "조건 2 돌파 값", exact: true }), "1");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("combobox", { name: "조건 2 방향" })).toHaveAttribute("data-value", "down");

  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await savedEditor(dialog);

  const stored = scenario.documents.screens().screens[0]!;
  expect(stored.conditions).toEqual([
    {
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: 1.2, max: 3 },
      minTotalWon: 1_000_000_000,
    },
    {
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "breakout", value: 1, direction: "down" },
      minTotalWon: null,
    },
  ]);

  await page.reload();
  await openScreener(page);
  await expandEditor(page);
  const reloaded = editor(page, "호가비 조건");
  await expect(reloaded.getByRole("button", { name: "조건 1 최소", exact: true })).toHaveText("1.2");
  await expect(reloaded.getByRole("button", { name: "조건 1 최대", exact: true })).toHaveText("3");
  await expect(reloaded.getByRole("button", { name: "조건 1 최소 총잔량 사용" })).toHaveAttribute("aria-pressed", "true");
  await expect(reloaded.getByRole("button", { name: "조건 1 최소 총잔량", exact: true })).toHaveText("10");
  await expect(reloaded.getByRole("combobox", { name: "조건 2 판정" })).toHaveAttribute("data-value", "breakout");
  await expect(reloaded.getByRole("button", { name: "조건 2 돌파 값", exact: true })).toHaveText("1");
  await expect(reloaded.getByRole("combobox", { name: "조건 2 방향" })).toHaveAttribute("data-value", "down");
  await expect(reloaded.getByRole("button", { name: "조건 2 최소 총잔량 사용" })).toHaveAttribute("aria-pressed", "false");
});

test("호가비 연속 유지 옵션을 범위·돌파에서 검증·저장하고 새로고침 뒤 복원한다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  await page.goto("/chart");
  await openScreener(page);

  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  const dialog = editor(page, "새 조건식");
  await renameScreen(dialog, "호가비 연속 유지");

  await addCondition(dialog, "호가비");
  const streakToggle1 = dialog.getByRole("button", { name: "조건 1 연속 유지 사용" });
  await expect(streakToggle1).toHaveAttribute("aria-pressed", "false");
  await streakToggle1.click();
  await expect(streakToggle1).toHaveAttribute("aria-pressed", "true");
  const streakBtn1 = dialog.getByRole("button", { name: "조건 1 연속 유지", exact: true });
  await expect(streakBtn1).toHaveText("3");

  await fillNumber(streakBtn1, "0");
  await expect(dialog.getByRole("alert")).toContainText("1 이상의 정수를 넣으세요");
  await fillNumber(streakBtn1, "78");
  await expect(dialog.getByRole("alert")).toContainText("77 이하로 넣으세요");
  await fillNumber(streakBtn1, "4");
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  await addCondition(dialog, "호가비");
  await selectOption(dialog.getByRole("combobox", { name: "조건 2 판정" }), "breakout");
  const streakToggle2 = dialog.getByRole("button", { name: "조건 2 연속 유지 사용" });
  await expect(streakToggle2).toHaveAttribute("aria-pressed", "false");
  await streakToggle2.click();
  await expect(streakToggle2).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "조건 2 연속 유지", exact: true })).toHaveText("3");

  await addCondition(dialog, "호가비");
  const streakToggle3 = dialog.getByRole("button", { name: "조건 3 연속 유지 사용" });
  await expect(streakToggle3).toHaveAttribute("aria-pressed", "false");

  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await savedEditor(dialog);

  const stored = scenario.documents.screens().screens[0]!;
  expect(stored.conditions).toEqual([
    {
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: 1.5, max: null },
      minTotalWon: null,
      streak: 4,
    },
    {
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "breakout", value: 1, direction: "down" },
      minTotalWon: null,
      streak: 3,
    },
    {
      kind: "quote_ratio",
      period: "5m",
      recentBars: 1,
      test: { kind: "range", min: 1.5, max: null },
      minTotalWon: null,
    },
  ]);
  expect(Object.hasOwn(stored.conditions[2]!, "streak")).toBe(false);

  await page.reload();
  await openScreener(page);
  await expandEditor(page);
  const reloaded = editor(page, "호가비 연속 유지");
  await expect(reloaded.getByRole("button", { name: "조건 1 연속 유지 사용" })).toHaveAttribute("aria-pressed", "true");
  await expect(reloaded.getByRole("button", { name: "조건 1 연속 유지", exact: true })).toHaveText("4");
  await expect(reloaded.getByRole("button", { name: "조건 2 연속 유지 사용" })).toHaveAttribute("aria-pressed", "true");
  await expect(reloaded.getByRole("button", { name: "조건 2 연속 유지", exact: true })).toHaveText("3");
  await expect(reloaded.getByRole("button", { name: "조건 3 연속 유지 사용" })).toHaveAttribute("aria-pressed", "false");
  await expectSentence(reloaded, 1, "호가비 5분봉 최근 1봉 이내에 호가비가 범위 1.5배 이상인 연속 유지 4봉 이상 최소 총잔량 봉이 있다");
  await expectSentence(reloaded, 2, "호가비 5분봉 최근 1봉 이내에 호가비가 기준값 1배를 아래로 돌파한 연속 유지 3봉 이상 최소 총잔량 봉이 있다");
});

test("호가비 조건 결과를 클릭하면 KRX와 호가비 지표로 차트를 열고 숨긴 뒤 다시 클릭해도 중복 없이 복원한다", async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  const ratioScreen: Screen = {
    id: "qr-5m",
    name: "호가비 돌파",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "quote_ratio", period: "5m", recentBars: 1, test: { kind: "breakout", value: 1, direction: "down" }, minTotalWon: null },
    ],
  };
  scenario.documents.saveScreens({ screens: [ratioScreen], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(quoteResult());

  await page.goto("/chart");
  await openScreener(page);

  await rerun(page);
  await expect(rows(page)).toHaveCount(1);

  const quoteTotalsReq = page.waitForRequest((req) => {
    const url = new URL(req.url());
    return url.pathname === "/api/symbols/110030/quote-totals" && url.searchParams.get("venue") === "krx";
  });
  await rows(page).nth(0).getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할 KRX 5분/);
  await quoteTotalsReq;

  await saveLayout(page);
  await expect.poll(() => {
    const chart = scenario.documents.layout().windows.find((w) => w.kind === "chart");
    const ratioInds = chart ? parseChartSettings(chart.chartSettings).indicators.filter((ind) => ind.spec.kind === "quoteRatio") : [];
    return ratioInds.map((ind) => ({ spec: ind.spec, visible: ind.visible }));
  }).toEqual([{ spec: { kind: "quoteRatio", view: "area" }, visible: true }]);

  const ratioRow = page.locator("[data-indicator-row]").filter({ hasText: "호가비" });
  await expect(ratioRow).toHaveCount(1);
  await ratioRow.hover();
  await ratioRow.locator('[data-indicator-command="toggle"]').click();
  await saveLayout(page);
  await expect.poll(() => {
    const chart = scenario.documents.layout().windows.find((w) => w.kind === "chart");
    const ratioInds = chart ? parseChartSettings(chart.chartSettings).indicators.filter((ind) => ind.spec.kind === "quoteRatio") : [];
    return ratioInds.map((ind) => ({ spec: ind.spec, visible: ind.visible }));
  }).toEqual([{ spec: { kind: "quoteRatio", view: "area" }, visible: false }]);

  await rows(page).nth(0).getByRole("button").click();
  await saveLayout(page);
  await expect.poll(() => {
    const chart = scenario.documents.layout().windows.find((w) => w.kind === "chart");
    const ratioInds = chart ? parseChartSettings(chart.chartSettings).indicators.filter((ind) => ind.spec.kind === "quoteRatio") : [];
    return ratioInds.map((ind) => ({ spec: ind.spec, visible: ind.visible }));
  }).toEqual([{ spec: { kind: "quoteRatio", view: "area" }, visible: true }]);
});
