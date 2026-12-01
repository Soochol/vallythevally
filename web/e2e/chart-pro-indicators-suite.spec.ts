import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { ForeignBrokerSeriesPage } from "../src/api/generated/ForeignBrokerSeriesPage";
import type { Layout } from "../src/api/generated/Layout";
import type { TapeVelocityPage } from "../src/api/generated/TapeVelocityPage";
import { installChartProbe } from "./chart-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { detailRegion } from "./indicator-ui";

test.use({ clockStart: "20261109100030" });

function seedProIndicators(scenario: Scenario, indicators: object[], panels: object[]) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators, compare: [], panels };
  scenario.documents.saveLayout({
    id,
    name,
    sync,
    placement,
    revision: revision + 1,
    windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "1m", chartSettings }),
  });
}

test("프로 트레이더 보조지표 4종이 데이터와 함께 그려지고 체결강도·속도와 외국계 추정 순매수가 실시간 갱신된다", async ({ page, scenario }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sample = scenario.market.page({ symbol: "005930", period: "1m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const lastBar = bars[bars.length - 1]!;
  const tapeRequests: string[] = [];
  const brokerRequests: string[] = [];

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/tape-velocity$/.test(url.pathname),
    (request) => {
      tapeRequests.push(request.url());
      const body: TapeVelocityPage = {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: bars.map((b, idx) => ({
          t: b.t,
          tps: idx === bars.length - 1 ? 2.5 : 1.2,
          turnoverMillionWon: idx === bars.length - 1 ? 150 : 40,
          buyRatioPct: 68,
          strength: idx === bars.length - 1 ? 124.5 : 105.0,
        })),
      };
      return { body };
    },
  );

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/foreign-broker-series$/.test(url.pathname),
    (request) => {
      brokerRequests.push(request.url());
      const body: ForeignBrokerSeriesPage = {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: bars.map((b, idx) => ({
          t: b.t,
          foreignEstNetQty: (idx + 1) * 1_000,
          top5ForeignNetQty: (idx + 1) * 400,
        })),
      };
      return { body };
    },
  );

  seedProIndicators(
    scenario,
    [
      { id: "av1", spec: { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
      { id: "vp1", spec: { kind: "volumeProfile", mode: "vrvp", bins: 32, showDelta: true, valueAreaPct: 70 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
      { id: "tv1", spec: { kind: "tapeVelocity", metric: "tps", showStrength: true }, panel: "p1", visible: true, style: { colors: ["ind-3", "ind-4"], width: 1 } },
      { id: "fb1", spec: { kind: "foreignBrokerFlow", source: "auto", displayMode: "both" }, panel: "p2", visible: true, style: { colors: ["ind-4", "ind-5"], width: 1 } },
    ],
    [{ id: "p1", stretch: 0.25 }, { id: "p2", stretch: 0.25 }],
  );
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);

  await expect(page.locator('[data-indicator-row="av1"]')).toContainText("기준점 VWAP");
  await expect(page.locator('[data-indicator-row="vp1"]')).toContainText("매물대");
  const tvRow = page.locator('[data-indicator-row="tv1"]');
  const fbRow = page.locator('[data-indicator-row="fb1"]');
  await expect(tvRow).toContainText("체결강도 & 체결속도");
  await expect(tvRow).toContainText("체결속도 2.5/초");
  await expect(tvRow).toContainText("체결강도 124.5%");
  await expect(fbRow).toContainText("외국계 추정 순매수");
  await expect(fbRow).toContainText("분당 증감 +1,000주");

  const tradeSub = await pollSaved(
    () =>
      scenario.live.messages.find(
        (m) => m.type === "subscribe_feed" && m.symbol === "005930" && m.kind === "trades",
      ),
    { message: "체결속도 0B trades 구독 대기" },
  ).toBeDefined().then(() =>
    scenario.live.messages.find(
      (m): m is Extract<typeof m, { type: "subscribe_feed" }> =>
        m.type === "subscribe_feed" && m.symbol === "005930" && m.kind === "trades",
    )!.sub,
  );

  const brokerSub = await pollSaved(
    () =>
      scenario.live.messages.find(
        (m) => m.type === "subscribe_feed" && m.symbol === "005930" && m.kind === "brokers",
      ),
    { message: "외국계 추정 순매수 0F brokers 구독 대기" },
  ).toBeDefined().then(() =>
    scenario.live.messages.find(
      (m): m is Extract<typeof m, { type: "subscribe_feed" }> =>
        m.type === "subscribe_feed" && m.symbol === "005930" && m.kind === "brokers",
    )!.sub,
  );

  const tapeCountBefore = tapeRequests.length;
  const brokerCountBefore = brokerRequests.length;

  scenario.live.emit({
    type: "feed_trades",
    sub: tradeSub,
    seq: 1,
    trades: [{ t: lastBar.t + 15, price: 100_000, qty: 600, venue: "krx", strength: 138.2 }],
  });
  scenario.live.emit({
    type: "feed_brokers",
    sub: brokerSub,
    brokers: {
      t: lastBar.t + 20,
      buys: [{ code: "044", name: "모간스탠리", qty: 9_000, qtyChange: 500 }],
      sells: [{ code: "045", name: "유비에스증권", qty: 1_000, qtyChange: 0 }],
      foreignEstNetQty: bars.length * 1_000 + 2_500,
    },
  });

  await expect(tvRow).toContainText("체결강도 138.2%");
  await expect(fbRow).toContainText("분당 증감 +3,500주");
  expect(tapeRequests.length).toBe(tapeCountBefore);
  expect(brokerRequests.length).toBe(brokerCountBefore);
  expect(errors).toEqual([]);
});

test("체결강도·속도와 외국계 추정 순매수는 수집 폴더 미설정과 일봉 전환 시 안내 문구를 보인다", async ({ page, scenario }) => {
  seedProIndicators(
    scenario,
    [
      { id: "tv1", spec: { kind: "tapeVelocity", metric: "tps", showStrength: true }, panel: "p1", visible: true, style: { colors: ["ind-3", "ind-4"], width: 1 } },
      { id: "fb1", spec: { kind: "foreignBrokerFlow", source: "auto", displayMode: "both" }, panel: "p2", visible: true, style: { colors: ["ind-4", "ind-5"], width: 1 } },
    ],
    [{ id: "p1", stretch: 0.25 }, { id: "p2", stretch: 0.25 }],
  );
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);

  await expect(page.locator('[data-indicator-row="tv1"]')).toContainText("수집 폴더 미설정");
  await expect(page.locator('[data-indicator-row="fb1"]')).toContainText("수집 폴더 미설정");

  const periods = page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("group", { name: "봉 주기" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await page.getByRole("button", { name: /^지표/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("option", { name: "체결강도 & 체결속도", exact: true }).click();
  await dialog.getByRole("option", { name: "외국계 추정 순매수", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  await expect(page.locator("[data-indicator-row]").filter({ hasText: "체결강도 & 체결속도" })).toContainText("주식·ETF 분봉 전용");
  await expect(page.locator("[data-indicator-row]").filter({ hasText: "외국계 추정 순매수" })).toContainText("주식·ETF 분봉 전용");
});

function buildTwoSessionBars(): Bar[] {
  const day1Start = Math.floor(Date.parse("2026-11-06T09:00:00+09:00") / 1000);
  const day2Start = Math.floor(Date.parse("2026-11-09T09:00:00+09:00") / 1000);
  const out: Bar[] = [];
  for (let i = 0; i < 30; i++) {
    const bull = i % 2 === 0;
    const base = i < 10 ? 59_400 + i * 80 : i < 20 ? 60_000 : 60_800 + (i - 20) * 60;
    const v = i >= 10 && i < 20 ? 4_000 : 400;
    out.push({
      t: day1Start + i * 60,
      o: bull ? base - 100 : base + 100,
      h: base + 150,
      l: base - 150,
      c: bull ? base + 120 : base - 120,
      v,
    });
  }
  for (let i = 0; i < 30; i++) {
    const bull = i % 2 === 0;
    const base = i < 10 ? 89_400 + i * 80 : i < 20 ? 90_000 : 90_800 + (i - 20) * 60;
    const v = i >= 10 && i < 20 ? 5_000 : 400;
    out.push({
      t: day2Start + i * 60,
      o: bull ? base - 100 : base + 100,
      h: base + 150,
      l: base - 150,
      c: bull ? base + 120 : base - 120,
      v,
    });
  }
  return out;
}

async function paneHistogramSignature(page: Page, startRatio: number, endRatio: number): Promise<string> {
  return page.evaluate(async ({ startRatio, endRatio }) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const paneEl = window.chartProbe.chart.panes()[0]?.getHTMLElement();
    if (!paneEl) return "";
    const canvases = [...paneEl.querySelectorAll("canvas")].filter((c) => c.width > 100 && c.height > 40);
    if (canvases.length === 0) return "";
    const width = Math.max(...canvases.map((c) => c.width));
    const height = Math.max(...canvases.map((c) => c.height));
    const startX = Math.floor(width * startRatio);
    const endX = Math.ceil(width * endRatio);
    const sliceW = Math.max(1, endX - startX);
    const offscreen = document.createElement("canvas");
    offscreen.width = sliceW;
    offscreen.height = height;
    const ctx = offscreen.getContext("2d");
    if (!ctx) return "";
    for (const c of canvases) {
      ctx.drawImage(c, startX, 0, sliceW, height, 0, 0, sliceW, height);
    }
    return offscreen.toDataURL();
  }, { startRatio, endRatio });
}

async function rightEdgeHistogramSignature(page: Page): Promise<string> {
  return paneHistogramSignature(page, 0.72, 1);
}

test("매물대는 가시 구간 변경에 따라 VRVP POC·VAH·VAL이 갱신되고 Delta 분리·세션 모드·일봉 폴백이 정상 동작한다", async ({ page, scenario }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const intradayBars = buildTwoSessionBars();

  scenario.on(
    (url, request) =>
      request.method() === "GET"
      && url.pathname === "/api/bars"
      && url.searchParams.get("period") === "1m",
    (request) => {
      const url = new URL(request.url());
      const hasBefore = url.searchParams.has("before");
      const body: BarsPage = {
        symbol: "005930",
        venue: "combined",
        period: "1m",
        bars: hasBefore ? [] : intradayBars,
        current: null,
        nextBefore: null,
        seq: null,
      };
      return { body };
    },
  );

  seedProIndicators(
    scenario,
    [
      {
        id: "vp1",
        spec: { kind: "volumeProfile", mode: "vrvp", bins: 32, showDelta: true, valueAreaPct: 70 },
        panel: "price",
        visible: true,
        style: { colors: ["ind-2"], width: 1 },
      },
    ],
    [],
  );

  await page.addInitScript(installChartProbe);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);
  await page.mouse.move(2, 2);

  const vpRow = page.locator('[data-indicator-row="vp1"]');
  await expect(vpRow).toContainText("매물대 (VRVP 32단)");
  await expect(vpRow).toContainText(/POC \d/);
  await expect(vpRow).toContainText(/VAH \d/);
  await expect(vpRow).toContainText(/VAL \d/);

  await page.evaluate(() => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 0, to: 29 }));
  await expect(vpRow).toContainText(/POC (59|60),\d{3}/);
  const day1Text = await vpRow.innerText();

  await page.evaluate(() => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 30, to: 59 }));
  await expect(vpRow).toContainText(/POC (89|90),\d{3}/);
  const day2Text = await vpRow.innerText();
  expect(day2Text).not.toBe(day1Text);

  const deltaOnPixels = await rightEdgeHistogramSignature(page);
  expect(deltaOnPixels.length).toBeGreaterThan(100);

  await vpRow.getByRole("button", { name: /설정 열기/ }).click();
  const detail = detailRegion(page, /설정$/);
  await expect(detail).toBeVisible();
  const deltaSwitch = detail.getByRole("switch", { name: "매수/매도 Delta 분리", exact: true });
  await expect(deltaSwitch).toHaveAttribute("aria-checked", "true");
  await deltaSwitch.click();
  await expect(deltaSwitch).toHaveAttribute("aria-checked", "false");

  await expect.poll(() => rightEdgeHistogramSignature(page)).not.toBe(deltaOnPixels);

  await detail.getByRole("button", { name: "당일 세션", exact: true }).click();
  await expect(vpRow).toContainText("매물대 (세션 32단)");
  await expect(vpRow).toContainText(/POC (89|90),\d{3}/);

  await page.evaluate(() => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 42, to: 59 }));
  const sessionOffLeftSingle = await paneHistogramSignature(page, 0, 0.45);
  await deltaSwitch.click();
  await expect(deltaSwitch).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => paneHistogramSignature(page, 0, 0.45)).not.toBe(sessionOffLeftSingle);

  await page.evaluate(() => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 0, to: 29 }));
  await expect(vpRow).toContainText(/POC (59|60),\d{3}/);
  await expect(vpRow).toContainText(/VAH \d/);
  await expect(vpRow).toContainText(/VAL \d/);

  const periods = page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("group", { name: "봉 주기" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await page.getByRole("button", { name: /^지표/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("option", { name: "매물대 (Volume Profile)", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const dailyVpRow = page.locator("[data-indicator-row]").filter({ hasText: "매물대" });
  await expect(dailyVpRow).toContainText(/POC \d/);
  await expect(dailyVpRow).toContainText(/VAH \d/);
  await expect(dailyVpRow).toContainText(/VAL \d/);

  await dailyVpRow.getByRole("button", { name: /설정 열기/ }).click();
  const dailyDetail = detailRegion(page, /설정$/);
  await expect(dailyDetail).toBeVisible();
  await dailyDetail.getByRole("button", { name: "당일 세션", exact: true }).click();
  await expect(dailyVpRow).toContainText("매물대 (세션 32단)");
  await expect(dailyVpRow).toContainText(/POC \d/);
  await expect(dailyVpRow).toContainText(/VAH \d/);
  await expect(dailyVpRow).toContainText(/VAL \d/);

  expect(errors).toEqual([]);
});
