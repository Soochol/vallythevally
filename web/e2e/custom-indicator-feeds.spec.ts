import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import type { Period } from "../src/api/generated/Period";
import { cell, DEFAULT_LAYOUT_ID, expect, openChart, test, withFirstChart, type Scenario } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const OTHER = "000660";

const stored = (id: string, name: string, source: string): CustomIndicator => ({ id, name, source, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 });

const LEADER = stored("leader", "대장주", `plot(symbol("${OTHER}", close), "하이닉스")`);
const LONGER = stored("longer", "긴 분봉", 'plot(tf("15m", sma(close, 3)), "15분 평균")');
const MISSING = stored("missing", "없는 종목", 'plot(symbol("999999", close), "없음")');
const PLAIN = stored("plain", "평균선", 'plot(sma(close, 5), "5봉")');

function serve(scenario: Scenario, period: Period, shown: readonly CustomIndicator[]): void {
  scenario.reply("/api/setup/custom-indicators", { body: shown });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2, style: "candle", scale: "normal", compare: [], panels: shown.map(({ id }) => ({ id: `p-${id}`, stretch: 0.3 })),
    indicators: shown.map(({ id }) => ({ id, spec: { kind: "custom", indicatorId: id, params: {} }, panel: `p-${id}`, visible: true, style: { colors: [], width: 1, plots: {} } })),
  };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, placement: {}, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period, chartSettings }) });
}

const row = (page: Page, id: string) => cell(page).locator(`[data-indicator-row="${id}"]`);
const readers = (scenario: Scenario, symbol: string, period: Period) => scenario.live.subscriptions().filter((sub) => sub.symbol === symbol && sub.period === period).length;
const requests = (scenario: Scenario, symbol: string, period: Period) =>
  scenario.requests.map((request) => new URL(request.url())).filter((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === symbol && url.searchParams.get("period") === period).length;

test("다른 종목의 값이 선으로 그려지고 그 종목의 시세를 받으면 따라온다", async ({ page, scenario }) => {
  serve(scenario, "1m", [LEADER, PLAIN]);
  await openChart(page);
  await expect(row(page, "leader")).toContainText(/하이닉스 [\d,]+/);
  await expect.poll(() => readers(scenario, OTHER, "1m")).toBe(1);
  scenario.live.update(OTHER, { c: 123_456 });
  await expect(row(page, "leader")).toContainText("하이닉스 12만");
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await cell(page).screenshot({ path: path.join(EVIDENCE_DIR, "custom-indicator-symbol.png") });
});

test("차트보다 긴 분봉의 평균이 그려지고 그 분봉은 한 번만 구독한다", async ({ page, scenario }) => {
  serve(scenario, "1m", [LONGER]);
  await openChart(page);
  await expect(row(page, "longer")).toContainText(/15분 평균 [\d,]+/);
  expect(readers(scenario, "005930", "15m")).toBe(1);
});

test("다른 종목을 읽는 지표를 숨기면 그 종목의 구독이 사라지고 읽는 지표가 없으면 요청도 없다", async ({ page, scenario }) => {
  serve(scenario, "1m", [LEADER, PLAIN]);
  await openChart(page);
  await expect(row(page, "leader")).toContainText(/하이닉스 [\d,]+/);
  await row(page, "leader").hover();
  await row(page, "leader").getByRole("button", { name: /숨기기/ }).click();
  await expect.poll(() => readers(scenario, OTHER, "1m")).toBe(0);
});

test("없는 종목코드는 이유를 범례에 보이고 다른 지표는 계속 그린다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "999999", () => ({ status: 404, body: { error: { code: "unknown_symbol", message: "없는 종목입니다" } } }));
  serve(scenario, "1m", [MISSING, PLAIN]);
  await openChart(page);
  await expect(row(page, "plain")).toContainText(/5봉 [\d,]+/);
  await expect(row(page, "missing")).toContainText("없는 종목: 999999");
  expect(requests(scenario, "999999", "1m")).toBe(1);
});

test("차트 주기로 나누어떨어지지 않는 분봉은 이유를 보이고 받지 않는다", async ({ page, scenario }) => {
  serve(scenario, "3m", [stored("odd", "안 맞는 분봉", 'plot(tf("10m", close), "10분")'), PLAIN]);
  await openChart(page);
  await expect(row(page, "plain")).toContainText(/5봉 [\d,]+/);
  await expect(row(page, "odd")).toContainText("tf의 10분봉은 3분봉 차트로 나누어떨어지지 않아");
  expect(requests(scenario, "005930", "10m")).toBe(0);
});
