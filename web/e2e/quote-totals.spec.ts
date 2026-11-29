import type { QuoteTotalPoint } from "../src/api/generated/QuoteTotalPoint";
import type { QuoteTotalsPage } from "../src/api/generated/QuoteTotalsPage";
import { formatEokAmount, formatVolume } from "../src/lib/format";
import { cell, DEFAULT_LAYOUT_ID, expect, test, withFirstChart } from "./harness";

const ASK_SHARES = 61_287;
const BID_SHARES = 110_859;
const ASK_WON = 12_300_000_000;
const BID_WON = 22_100_000_000;
const ASK_BAND_WON = 4_000_000_000;
const BID_BAND_WON = 6_000_000_000;
const SPAN_PPM = 5_000;

function samplePoint(t: number): QuoteTotalPoint {
  return {
    t,
    ask: ASK_SHARES,
    bid: BID_SHARES,
    askWon: ASK_WON,
    bidWon: BID_WON,
    askBandWon: ASK_BAND_WON,
    bidBandWon: BID_BAND_WON,
    askSpanPpm: SPAN_PPM,
    bidSpanPpm: SPAN_PPM,
  };
}

test("총잔량을 더하면 밀도가 기본으로 보이고 일봉에서는 사라진다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const askDensityText = `${formatEokAmount(ASK_BAND_WON / (SPAN_PPM / 10_000))}/1%`;
  const bidDensityText = `${formatEokAmount(BID_BAND_WON / (SPAN_PPM / 10_000))}/1%`;
  const requested: { symbol: string; period: string }[] = [];

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const period = url.searchParams.get("period") ?? "";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      requested.push({ symbol, period });
      if (symbol === "005930") {
        const body: QuoteTotalsPage = {
          available: true,
          venue: "combined",
          days: [{ date: to, state: "closed" }],
          points: bars.map((b) => samplePoint(b.t)),
        };
        return { body };
      }
      const body: QuoteTotalsPage = {
        available: true,
        venue: "combined",
        days: [{ date: to, state: "notCollected" }],
        points: [],
      };
      return { body };
    },
  );

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await page.getByRole("button", { name: /^지표/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("option", { name: "총잔량", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText("총잔량 밀도");
  await totalsRow.locator("[data-indicator-edit]").click();
  await expect(page.getByRole("dialog", { name: "총잔량 밀도 설정", exact: true })).toContainText("주식·ETF 분봉의 호가 자료입니다");
  await page.keyboard.press("Escape");
  await expect(totalsRow).toContainText(askDensityText);
  await expect(totalsRow).toContainText(bidDensityText);

  const periods = page.getByRole("toolbar").getByRole("group", { name: "봉 주기" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toHaveCount(0);
  expect(requested.filter((r) => r.period === "D")).toEqual([]);

  await periods.getByRole("button", { name: "분봉", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText(askDensityText);
  await expect(totalsRow).toContainText(bidDensityText);

  await page.getByRole("button", { name: "종목·지표·명령 찾기" }).click();
  const searchBox = page.getByRole("dialog").getByRole("combobox");
  await searchBox.fill("000660");
  await page.getByRole("dialog").getByRole("option").filter({ hasText: "000660" }).first().click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toContainText("수집하지 않는 종목");
});

test("저장된 잔량 지표는 그대로 보이고 단위를 바꾸면 범례가 즉시 바뀐다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const legacySettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    indicators: [{ id: "legacy-totals", spec: { kind: "quoteTotals" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [{ id: "quotes", stretch: 0.25 }],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: legacySettings,
    }),
  });

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = {
        available: true,
        venue: "combined",
        days: [{ date: to, state: "closed" }],
        points: bars.map((b) => samplePoint(b.t)),
      };
      return { body };
    },
  );

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText(formatVolume(ASK_SHARES));
  await expect(totalsRow).toContainText(formatVolume(BID_SHARES));

  await totalsRow.locator("[data-indicator-edit]").click();
  const popover = page.getByRole("dialog", { name: "총잔량 설정", exact: true });
  await popover.getByRole("button", { name: "밀도(억 원/1%)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 밀도");
  await expect(totalsRow).toContainText(`${formatEokAmount(ASK_BAND_WON / (SPAN_PPM / 10_000))}/1%`);
  await expect(totalsRow).toContainText(`${formatEokAmount(BID_BAND_WON / (SPAN_PPM / 10_000))}/1%`);

  await popover.getByRole("button", { name: "금액(억 원)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 금액");
  await expect(totalsRow).toContainText(formatEokAmount(ASK_WON));
  await expect(totalsRow).toContainText(formatEokAmount(BID_WON));

  await popover.getByRole("button", { name: "소화 시간(분/1%)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 소화 시간");
  await expect(totalsRow).toContainText("분/1%");
});

test("서버에 호가 자료 폴더가 없으면 수집 폴더 미설정 안내를 보인다", async ({ page, scenario }) => {
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = { available: false, venue: "combined", days: [{ date: to, state: "none" }], points: [] };
      return { body };
    },
  );

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await page.getByRole("button", { name: /^지표/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("option", { name: "총잔량", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText("수집 폴더 미설정");
});
