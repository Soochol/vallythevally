import { financialTest as test, financialPage, type FinancialFixture } from "./financial-update-helpers";
import { selectOption } from "./select-option";
import type { Locator, Page } from "@playwright/test";
import type { FinancialsPage } from "../src/api/generated/FinancialsPage";
import type { Layout } from "../src/api/generated/Layout";
import type { Scenario } from "./fixtures/scenario";
import { DEFAULT_DAY_LEVELS } from "../src/chart/dayLevels";
import { DEFAULT_AVERAGE_LINE, DEFAULT_PRICE_LINE } from "../src/chart/priceLine";
import { CODE_DEFAULT_PERIOD_SETTINGS, SAVED_CHART_BASE_SETTINGS, extractPeriodSettings, parseChartSettings, type ChartSettings, type PeriodProfile, serializeChartSettingsBundle } from "../src/chart/settings";
import { installFrameProbe } from "./frame-probe";
import { expectSaved, cell, chartOf, DEFAULT_LAYOUT_ID, expect, SEARCH_BUTTON_TITLE, firstChart, withFirstChart, pickChartPeriod, pickDesktopVenue, pollSaved, saveLayout } from "./harness";
import { closeAdd, openAdd, openSettingsFromLegend, closeGear, detailRegion } from "./indicator-ui";

const METRICS = ["revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio"] as const;
const LABELS = ["매출액", "영업이익", "지배주주 ROE", "투자활동 현금흐름", "DPS", "부채비율"];
const row = (page: Page, id: string) => page.locator(`[data-indicator-row="${id}"]`);
const detailValue = (indicator: Locator, name: string) => indicator.locator("details dl > div").filter({ has: indicator.page().locator("dt").getByText(name, { exact: true }) }).locator("dd").first();
const data = (financial: FinancialFixture, symbol = "005930", period: "Q" | "Y" = "Y"): FinancialsPage => financial.page(symbol, period);

async function seed(scenario: Scenario, period: "Q" | "Y" = "Y", alsoPeriods: readonly PeriodProfile[] = []) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings: ChartSettings = { v: 2, style: "candle", scale: "normal", visibleBars: null, rightOffset: 6, showExtremes: false, showLegend: true, showOhlcChange: false, extremeBasis: "last", showDaySeparators: false, showHorzGrid: true, showVertGrid: true, regularHoursOnly: false, candlesOnTop: false, scalePriceOnly: false, dayLevels: DEFAULT_DAY_LEVELS, priceLine: DEFAULT_PRICE_LINE, averageLine: DEFAULT_AVERAGE_LINE, showOwnTrades: false, showBarCountdown: false, compare: [], indicators: [
    { id: "ma", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
    ...METRICS.map((kind) => ({ id: kind, spec: { kind }, panel: kind, visible: true, style: { colors: ["ind-2"], width: 1 } } satisfies ChartSettings["indicators"][number])),
  ], panels: METRICS.map((id) => ({ id, stretch: 0.3 })) };
  const byPeriod = Object.fromEntries(alsoPeriods.map((p) => [p, extractPeriodSettings(chartSettings)]));
  const wireSettings = alsoPeriods.length > 0 ? serializeChartSettingsBundle(chartSettings, period, byPeriod) : chartSettings;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period, chartSettings: wireSettings }) });
  return chartSettings;
}

async function choosePeriod(page: Page, phone: boolean, label: string) {
  if (phone) {
    if (label === "분기" || label === "년") {
      await page.getByTestId("phone-chart-more-periods").click();
      await page.getByRole("menu", { name: "다른 주기" }).getByRole("menuitemradio", { name: label, exact: true }).click();
    } else {
      const button = page.getByRole("navigation", { name: "봉 주기" }).getByRole("button", { name: label, exact: true });
      await button.scrollIntoViewIfNeeded();
      await button.click();
    }
  } else {
    await pickChartPeriod(page, label);
  }
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function addPhoneFinancials(page: Page) {
  await page.getByRole("button", { name: "지표", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "지표 더하기", exact: true });
  await expect(dialog).toBeVisible();
  for (const label of LABELS) {
    const toggle = dialog.getByRole("button", { name: new RegExp(`^${label}`) });
    if ((await toggle.getAttribute("aria-pressed")) !== "true") {
      await toggle.click();
    }
  }
  await dialog.getByRole("button", { name: "지표 닫기", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function refresh(page: Page) {
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const maRows = (indicators: ChartSettings["indicators"]) => indicators.filter((indicator) => indicator.spec.kind === "ma").length;
const SAVED_MA_ROWS = maRows(SAVED_CHART_BASE_SETTINGS.indicators);
const DEFAULT_MA_ROWS = maRows(CODE_DEFAULT_PERIOD_SETTINGS.D.indicators);

for (const phone of [false, true]) test.describe(phone ? "휴대폰 재무지표" : "데스크톱 재무지표", () => {
  test.use({ ...(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}) });
  const switchedMaRows = phone ? SAVED_MA_ROWS : DEFAULT_MA_ROWS;
  const switchedMaRowCount = phone ? switchedMaRows : 0;
  const savedMaRowCount = phone ? SAVED_MA_ROWS : 0;

  test("메뉴 6종 추가·Q/D/Y 숨김 복원·음수와 0·설정 재열기", async ({ page, scenario }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(installFrameProbe);
    await page.goto("/chart?symbol=005930&period=Q");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    if (phone) {
      await addPhoneFinancials(page);
    } else {
      const dialog = await openAdd(page);
      for (const label of LABELS) {
        await dialog.getByRole("option", { name: `${label}`, exact: true }).click();
      }
      await page.keyboard.press("Escape");
      await page.mouse.move(2, 2);
    }
    await expect(page.locator("[data-indicator-row]")).toHaveCount(7 + switchedMaRowCount);
    if (!phone) await expect(page.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item]')).toHaveCount(switchedMaRows);
    await expect(page.locator("[data-indicator-row]").filter({ hasText: "DPS" })).toContainText("연간 전용");
    await choosePeriod(page, phone, "일");
    await expect(page.locator("[data-indicator-row]")).toHaveCount(1 + savedMaRowCount);
    if (!phone) await expect(page.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item]')).toHaveCount(SAVED_MA_ROWS);
    await choosePeriod(page, phone, "분기");
    await expect(page.locator("[data-indicator-row]")).toHaveCount(7 + switchedMaRowCount);
    await choosePeriod(page, phone, "년");
    if (phone) {
      await addPhoneFinancials(page);
    } else {
      const annualDialog = await openAdd(page);
      for (const label of LABELS) {
        await annualDialog.getByRole("option", { name: `${label}`, exact: true }).click();
      }
      await page.keyboard.press("Escape");
      await page.mouse.move(2, 2);
    }
    await expect(page.locator("[data-indicator-row]")).toHaveCount(7 + switchedMaRowCount);
    await expect.poll(() => page.evaluate(() => window.frameProbe.snapshot().filter((s) => s.type === "Histogram").flatMap((s) => s.data).some((p) => "value" in p && p.value < 0))).toBe(true);
    await expect.poll(() => page.evaluate(() => window.frameProbe.snapshot().filter((s) => s.type === "Histogram").flatMap((s) => s.data).some((p) => "value" in p && p.value === 0))).toBe(true);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: testInfo.outputPath("financial-panels.png") });
    if (!phone) {
      const separator = cell(page).getByRole("separator", { name: "패널 높이 조절" }).nth(1);
      const box = await separator.boundingBox();
      if (!box) throw new Error("재무 패널 높이 조절선이 없습니다");
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2 - 15, { steps: 5 });
      await page.mouse.up();
      await saveLayout(page);
      await pollSaved(async () => {
        const saved: Layout = await scenario.documents.layout(DEFAULT_LAYOUT_ID);
        return parseChartSettings(firstChart(saved).chartSettings).panels.some((p) => p.stretch !== 0.25);
      }).toBe(true);
      await choosePeriod(page, phone, "일");
      await choosePeriod(page, phone, "년");
    }
    const revenue = page.locator("[data-indicator-row]").filter({ hasText: /^매출액/ });
    if (phone) {
      await revenue.locator("[data-indicator-edit]").click();
      const sheet = page.getByRole("dialog", { name: "지표 더하기", exact: true });
      await expect(sheet).toBeVisible();
      const revToggle = sheet.getByRole("button", { name: /^매출액/ });
      await expect(revToggle).toHaveAttribute("aria-pressed", "true");
      await revToggle.click();
      await expect(revToggle).toHaveAttribute("aria-pressed", "false");
      await sheet.getByRole("button", { name: "지표 닫기", exact: true }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(() =>
        page.evaluate(() => {
          const raw = localStorage.getItem("vally.phone.state");
          if (!raw) return null;
          const parsed = JSON.parse(raw) as { chartSettings: ChartSettings };
          return parsed.chartSettings.indicators.some((i) => i.spec.kind === "revenue");
        }),
      ).toBe(false);
      await page.reload();
      await expect(page.locator("[data-indicator-row]")).toHaveCount(6 + switchedMaRows);
      await expect(page.locator("[data-indicator-row]").filter({ hasText: /^매출액/ })).toHaveCount(0);
    } else {
      await openSettingsFromLegend(page, revenue.locator("[data-indicator-edit]"));
      const place = detailRegion(page, "매출액 설정");
      await place.getByRole("button", { name: /자세히/ }).click();
      await place.getByRole("button", { name: "아래로", exact: true }).click();
      await closeGear(page);
      await revenue.getByRole("button", { name: /숨기기/ }).click({ force: true });
      await saveLayout(page);
      await pollSaved(async () => {
        const saved: Layout = await scenario.documents.layout(DEFAULT_LAYOUT_ID);
        const settings = parseChartSettings(firstChart(saved).chartSettings);
        return settings.indicators.find((i) => i.spec.kind === "revenue")?.visible;
      }).toBe(false);
      const before: Layout = await scenario.documents.layout(DEFAULT_LAYOUT_ID);
      await page.reload();
      await expect(page.locator("[data-indicator-row]")).toHaveCount(7);
      await expect(page.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item]')).toHaveCount(switchedMaRows);
      const reloadedRevenue = page.locator("[data-indicator-row]").filter({ hasText: /^매출액/ });
      await reloadedRevenue.hover();
      await expect(reloadedRevenue.getByRole("button", { name: /보이기/ })).toHaveCount(1);
      const after: Layout = await scenario.documents.layout(DEFAULT_LAYOUT_ID);
      expect(firstChart(after).chartSettings).toEqual(firstChart(before).chartSettings);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    expect(errors).toEqual([]);
  });

  test("수집과 최초·도중·갱신 실패가 가격·다른 지표를 막지 않고 재시도로 복구", async ({ page, scenario, financial }) => {
    financial.show("ready", { status: "not_collected" });
    const release = () => {
      const partial = financialPage("005930", "Q").series;
      const revenue = partial.find(series => series.metric === "revenue");
      if (revenue?.points[0]) revenue.points[0] = { ...revenue.points[0], status: "failed", value: null };
      financial.show("ready", { status: "partial_failure", series: partial });
    };
    const seededSettings = await seed(scenario, "Y", ["Q", "D"]);
    await page.addInitScript(installFrameProbe);
    if (phone) {
      await page.addInitScript((chartSettings) => {
        if (!localStorage.getItem("vally.phone.state")) {
          localStorage.setItem(
            "vally.phone.state",
            JSON.stringify({ symbol: "005930", period: "Y", lastMinute: "5m", priceAlerts: [], chartSettings }),
          );
        }
      }, seededSettings);
    }
    await page.goto(phone ? "/?screen=stock&code=005930" : "/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(row(page, "revenue")).toContainText("받지 않음");
    await choosePeriod(page, phone, "분기");
    await expect(row(page, "dps")).toContainText("연간 전용");
    await expect.poll(() => page.evaluate(() => window.frameProbe.snapshot().filter((s) => s.type === "Histogram").flatMap((s) => s.data).some((p) => "value" in p && p.value === 100))).toBe(true);
    await expect(row(page, "revenue")).toContainText("받지 않음");
    release();
    await refresh(page);
    await expect(row(page, "revenue")).toContainText("일부 조회 실패");
    expect(Number(await chartOf(cell(page)).getAttribute("data-bar-count"))).toBeGreaterThan(0);
    financial.show();
    await refresh(page);
    await expect(row(page, "revenue")).toContainText("확인 완료");
    financial.show("ready", { disclosureFailure: "remote" });
    await refresh(page);
    await expect(row(page, "revenue")).toContainText("갱신 실패");
    await choosePeriod(page, phone, "일");
    if (phone) {
      await expect(page.getByTestId("phone-chart-legend-bar")).toContainText("5");
    } else {
      await expect(row(page, "ma")).toBeVisible();
    }
    await choosePeriod(page, phone, "년");
    financial.show();
    await refresh(page);
    await expect(row(page, "revenue")).toContainText("확인 완료");
    await row(page, "revenue").locator("summary").click();
    await expect(row(page, "revenue").locator("details")).toContainText("마지막 확인");
    await selectOption(row(page, "revenue").getByRole("combobox"), { index: 1 });
    await expect(row(page, "revenue").locator("details")).toContainText("접수번호");
    await expect(row(page, "revenue").locator("details")).toContainText("KRW");
  });
});

test.describe("재무지원 경계", () => {
  test("종목·종류·거래소 전환은 설정을 유지하고 우선주 DPS와 ETF·지수를 안내", async ({ page, scenario }) => {
    const settings = await seed(scenario);
    await page.goto("/chart");
    for (const symbol of ["005935", "0000D0", "IDX:001", "000020", "005930"]) {
      await page.goto(`/chart?symbol=${symbol}`);
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      if (symbol === "005935") {
        await expect(row(page, "dps")).toContainText("확인 완료");
        await row(page, "dps").locator("summary").click();
        await selectOption(row(page, "dps").getByRole("combobox"), { index: 2 });
        await expect(row(page, "dps").locator("details")).toContainText("주식 종류 미확인");
      } else if (symbol === "0000D0" || symbol === "IDX:001") await expect(row(page, "revenue")).toContainText("미지원");
      else await expect(row(page, "revenue")).toContainText("확인 완료");
    }
    await pickDesktopVenue(page, "KRX");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(row(page, "revenue")).toContainText("확인 완료");
    await expectSaved(page);
    const stored: Layout = await scenario.documents.layout(DEFAULT_LAYOUT_ID);
    expect(firstChart(stored).chartSettings).toEqual(settings);
  });

  test("처음 회사 조회가 실패해도 가격과 다른 회사는 사용할 수 있다", async ({ page, scenario, financial }) => {
    financial.forSymbol("005930", { status: "failed", failure: "remote", series: [] });
    await seed(scenario);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(row(page, "revenue")).toContainText("조회 실패");
    await expect(row(page, "revenue")).not.toContainText("저장 자료 유지");
    await expect(row(page, "ma")).toBeVisible();
    await page.goto("/chart?symbol=000020");
    await expect(row(page, "revenue")).toContainText("확인 완료");
    await expect(row(page, "revenue")).toContainText("3월 결산");
    financial.forSymbol("005930", {});
    await page.goto("/chart?symbol=005930");
    await refresh(page);
    await expect(row(page, "revenue")).toContainText("확인 완료");
  });

  test("이전 종목의 늦은 응답이 새 회사의 패널에 그려지지 않는다", async ({ page, scenario }) => {
    await seed(scenario);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let waiting: () => void = () => {};
    const received = new Promise<void>((resolve) => { waiting = resolve; });
    await page.route("**/api/symbols/005930/financials?*", async (route) => {
      const response = await scenario.respond(route.request());
      waiting();
      await held;
      await route.fulfill({ status: response.status ?? 200, json: response.body });
    });
    await page.goto("/chart");
    await received;
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await page.getByTitle(SEARCH_BUTTON_TITLE).click();
    const search = page.getByRole("dialog", { name: "종목 검색" });
    await search.getByRole("combobox").fill("000020");
    await search.getByRole("option").filter({ hasText: "000020" }).click();
    await expect(row(page, "revenue")).toContainText("3월 결산");
    await expect(row(page, "revenue")).toContainText("확인 완료");
    release();
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 동화약품 통합 년");
    await expect(row(page, "revenue")).toContainText("3월 결산");
  });

  test("결산월·기준변경·기간겹침·분모 0은 원금액과 사유를 보이고 빈칸을 연결하지 않는다", async ({ page, scenario, financial }) => {
    financial.show("edge");
    await seed(scenario, "Q", ["Y"]);
    await page.addInitScript(installFrameProbe);
    await page.goto("/chart");
      await pollSaved(async () => (await data(financial, "005930", "Q")).status).toBe("ready");
    await expect(row(page, "revenue")).toContainText("3월 결산");
    await expect(page.locator("[data-indicator-row]").filter({ hasText: "3월 결산" })).toHaveCount(1);
    await row(page, "debt_ratio").locator("summary").click();
    const points = (await data(financial, "005930", "Q")).series.find((s) => s.metric === "debt_ratio")!.points;
    const i = points.findIndex((p) => p.reason === "non_positive_equity");
    expect(i).toBeGreaterThanOrEqual(0);
    await selectOption(row(page, "debt_ratio").getByRole("combobox"), { index: i + 1 });
    await expect(row(page, "debt_ratio").locator("details")).toContainText("자본총계가 0 이하");
    await expect(detailValue(row(page, "debt_ratio"), "부채총계")).toHaveText("200 KRW");
    await expect(detailValue(row(page, "debt_ratio"), "자본총계")).toHaveText("0 KRW");
    expect(await page.evaluate(() => window.frameProbe.snapshot().filter((s) => s.type === "Custom").flatMap((s) => s.data).some((p) => "connect" in p && p.connect === false))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(row(page, "debt_ratio").locator("details")).not.toHaveAttribute("open", "");
    await choosePeriod(page, false, "년");
    await expect(cell(page)).toHaveAttribute("aria-label", /년$/);
    const annual = (await data(financial)).series.find((s) => s.metric === "revenue")!.points;
    const overlap = annual.findIndex((p) => p.reason === "period_overlap");
    expect(overlap).toBeGreaterThanOrEqual(0);
    await row(page, "revenue").locator("summary").click();
    await selectOption(row(page, "revenue").getByRole("combobox"), { index: overlap + 1 });
    await expect(detailValue(row(page, "revenue"), "원래 보고값")).toHaveText("1,000 KRW · 합산하지 않음");
  });
});

test("서버에 재무자료가 없어도 가격과 기술지표를 사용하고 재무 설정은 유지한다", async ({ page, scenario, financial }) => {
  financial.show("ready", { status: "not_configured", series: [] });
  await seed(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "revenue")).toContainText("이 서버에 재무자료가 없습니다");
  await expect(row(page, "ma")).toBeVisible();
  await choosePeriod(page, false, "일");
  await expect(row(page, "revenue")).toHaveCount(0);
  await choosePeriod(page, false, "년");
  await expect(row(page, "revenue")).toContainText("이 서버에 재무자료가 없습니다");
});

test("재무지표를 켜면 재무자료 상태가 보이고 끄면 함께 사라진다", async ({ page, scenario }) => {
  await page.goto("/chart?symbol=005930&period=Q");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const status = page.getByLabel("재무자료 상태");
  const revenueRow = page.locator("[data-indicator-row]").filter({ hasText: "매출액" });
  const kinds = () => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators.map((i) => i.spec.kind);
  await expect(status).toHaveCount(0);
  const dialog = await openAdd(page);
  const revenue = dialog.getByRole("option", { name: "매출액", exact: true });
  await revenue.click();
  await expect(revenueRow).toHaveCount(1);
  await expect(status).toBeVisible();
  await closeAdd(page);
  await saveLayout(page);
  await pollSaved(kinds).toContain("revenue");
  const reopened = await openAdd(page);
  await reopened.getByRole("option", { name: "매출액", exact: true }).click();
  await expect(revenueRow).toHaveCount(1);
  await revenueRow.hover();
  await revenueRow.getByRole("button", { name: /(지우기|패널 닫기)$/ }).click();
  await expect(revenueRow).toHaveCount(0);
  await expect(status).toHaveCount(0);
  await expect(reopened).toBeHidden();
  await saveLayout(page);
  await pollSaved(kinds).not.toContain("revenue");
});
