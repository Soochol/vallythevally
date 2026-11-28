import type { ForeignBrokerSeriesPage } from "../src/api/generated/ForeignBrokerSeriesPage";
import type { Layout } from "../src/api/generated/Layout";
import type { TapeVelocityPage } from "../src/api/generated/TapeVelocityPage";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";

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
