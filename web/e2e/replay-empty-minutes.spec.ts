import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayMeta } from "../src/api/generated/BookReplayMeta";
import { encodeHogaSpan } from "../src/replay/hogaDecode";
import { chartReplayBar } from "./book-replay-seed";
import { installChartProbe } from "./chart-probe";
import { cell, expect, test } from "./harness";
import { at, CODE, DATE, hoverCollectedBar, MIDNIGHT, seedReplayScenario } from "./replay-tick-fixture";

test.use({ clockStart: "20261126140000", viewport: { width: 1600, height: 960 } });

const START_MINUTE = 558;
const TRADED = [540, 541, 544, 549, 550, 556, START_MINUTE];
const BARS: Bar[] = TRADED.map((minute, index) => {
  const open = 71_000 + index * 100;
  return { t: MIDNIGHT + minute * 60, o: open, h: open + 200, l: open - 100, c: open + 100, v: 500 };
});

const META: BookReplayMeta = {
  symbol: CODE,
  date: DATE,
  coverage: "collected",
  resolution: "tick",
  spanMinutes: 5,
  previousClose: 70_000,
  covered: [[540, 559]],
  gapsMs: [],
  spans: [540, 545, 550, 555].map((startMinute) => ({ startMinute, bookRows: 5, tradeRows: 1, programRows: 0 })),
  minutes: Array.from({ length: 20 }, (_, index) => {
    const minute = 540 + index;
    const bar = BARS.find((candidate) => candidate.t === MIDNIGHT + minute * 60);
    return {
      minute,
      open: bar?.o ?? null,
      high: bar?.h ?? null,
      low: bar?.l ?? null,
      close: bar?.c ?? null,
      volume: bar?.v ?? 0,
      cumVol: 500,
      cumVal: 35_500_000,
      cumBuyQty: 500,
      cumSellQty: 0,
      dayOpen: 71_000,
      dayHigh: 71_800,
      dayLow: 70_900,
      totalAsk: 1_000,
      totalBid: 1_000,
      programNetQty: null,
      programNetAmtMillion: null,
      singlePrice: false,
    };
  }),
};

const spanBytes = (startMinute: number) => {
  const trades = BARS.filter((bar) => bar.t >= MIDNIGHT + startMinute * 60 && bar.t < MIDNIGHT + (startMinute + 5) * 60);
  const seconds = trades.map((bar) => bar.t - MIDNIGHT + 30);
  return new Uint8Array(encodeHogaSpan({
    date: Number(DATE),
    startMinute,
    lengthMinutes: 5,
    symbol: `${CODE}_AL`,
    streams: [{
      kind: "trades",
      columns: {
        recv_ms: seconds.map((second) => second * 1_000),
        t_s: seconds,
        price: trades.map((bar) => bar.c),
        qty: trades.map((bar) => bar.v),
        venue: trades.map(() => 1),
      },
    }],
  }));
};

test("체결이 없던 분이 있는 종목의 1분봉은 틱 복기를 시작해도 그 분에 봉을 만들지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedReplayScenario(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/meta`, { body: META });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/book-replay/span`, (request) => ({
    body: spanBytes(Number(new URL(request.url()).searchParams.get("startMinute"))),
  }));
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === "1m" && !url.searchParams.has("before"), {
    body: { symbol: CODE, venue: "combined", period: "1m", bars: BARS, current: null, nextBefore: null, seq: null },
  });
  scenario.reply((url) => url.pathname === "/api/bars/jump", {
    body: { symbol: CODE, venue: "combined", period: "1m", date: "2026-11-25", bars: BARS, nextBefore: null, unadjustedDays: 0 },
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const host = cell(page).locator("[data-bar-count]");
  await expect(host).toHaveAttribute("data-bar-count", String(TRADED.length));

  const pos = await hoverCollectedBar(page, at(9, 18));
  await page.mouse.click(pos.x, pos.y, { button: "right" });
  await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitem", { name: /이 시각부터 틱 복기/ }).click();
  await expect(chartReplayBar(page)).toHaveAttribute("data-mode", "tick");
  await page.keyboard.press("Space");
  await expect(chartReplayBar(page).getByTestId("tick-replay-play")).toHaveAttribute("data-playing", "false");

  await expect(host).toHaveAttribute("data-bar-count", String(TRADED.length));
  await expect(host).toHaveAttribute("data-known-bar-count", String(TRADED.length - 1));
  await expect(host).toHaveAttribute("data-dimmed-bar-count", "1");
  await expect(host).toHaveAttribute("data-last-bar-t", String(at(9, 18)));
});
