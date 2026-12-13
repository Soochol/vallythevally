import type { FillDay } from "../src/api/generated/contract/FillDay";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { kiwoomFillsOf } from "./fixtures/journal-direct";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { expect, type Scenario } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE } from "./phone";

interface MarkerPoint {
  readonly barIdx: number;
  readonly side: "buy" | "sell";
  readonly x: number;
  readonly y: number;
}

const TRADE_DAY = "20261127";
const BASE_T = Math.floor(Date.parse("2026-11-27T09:00:00+09:00") / 1000);
const kstMs = (clock: string): number => Date.parse(`2026-11-27T${clock}+09:00`);

const FILL_DAYS: readonly FillDay[] = [
  {
    day: TRADE_DAY,
    items: [
      { orderNo: "B1", symbol: "000660", side: "buy", quantity: 40, price: 212_500, filledAtMs: kstMs("10:11:42"), venue: "krx" },
      { orderNo: "B2", symbol: "000660", side: "buy", quantity: 20, price: 212_200, filledAtMs: kstMs("10:13:05"), venue: "krx" },
      { orderNo: "S1", symbol: "000660", side: "sell", quantity: 60, price: 215_500, filledAtMs: kstMs("11:05:18"), venue: "krx" },
      { orderNo: "SB1", symbol: "005930", side: "buy", quantity: 10, price: 70_000, filledAtMs: kstMs("09:11:10"), venue: "krx" },
      { orderNo: "SS1", symbol: "005930", side: "sell", quantity: 10, price: 71_000, filledAtMs: kstMs("09:13:45"), venue: "krx" },
    ],
  },
];

function makeIntradayBars(startT: number, stepSec: number, count: number, basePrice = 212_000) {
  return Array.from({ length: count }, (_, idx) => {
    const o = basePrice + ((idx % 7) - 3) * 200;
    const c = o + (idx % 2 === 0 ? 400 : -300);
    return {
      t: startT + idx * stepSec,
      o,
      h: Math.max(o, c) + 500,
      l: Math.min(o, c) - 500,
      c,
      v: 15_000 + idx * 300,
    };
  });
}

function seedJournalBars(scenario: Scenario) {
  scenario.on(
    (url) => url.pathname === "/api/bars",
    (request) => {
      const url = new URL(request.url());
      const symbol = url.searchParams.get("symbol") ?? "000660";
      const venue = url.searchParams.get("venue") ?? "krx";
      const period = url.searchParams.get("period") ?? "5m";
      const stepSec =
        period === "D" ? 86_400 : period === "10m" ? 600 : period === "5m" ? 300 : period === "3m" ? 180 : 60;
      const basePrice = symbol === "005930" ? 70_500 : 213_000;
      const count = period === "D" ? 40 : Math.max(80, Math.ceil((240 * 60) / stepSec));
      const startT = period === "D" ? BASE_T - 35 * 86_400 : BASE_T;
      return {
        status: 200,
        body: {
          symbol,
          venue,
          period,
          bars: makeIntradayBars(startT, stepSec, count, basePrice),
          current: null,
          nextBefore: null,
          seq: 1,
        },
      };
    },
  );
}

test.use({ clockStart: "20261127103000" });

test.describe("폰 일지 차트 매수·매도 표시와 체결 상세 (세로 390×844)", () => {
  test.use(PHONE);

  test("일지 매매를 누르면 PC JournalCandleChart로 열리고 표시를 누르면 체결 상세가 자료와 같으며 빈 봉을 누르면 닫힌다", async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.clock.setSystemTime(new Date("2026-11-27T10:30:00+09:00"));
    await showDirectMeta(context, gateway);
    kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
    kiwoom.apiAnswer = kiwoomFillsOf(FILL_DAYS);
    seedJournalBars(scenario);

    await page.goto("/?tab=me&section=journal");
    await storeVaultKey(page, KEY_ONE);
    await page.reload();
    await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
    const mePane = page.locator("[data-phone-pane='me']");
    await expect(mePane.getByTestId("phone-me-trade-row")).toHaveCount(2);

    await mePane.getByTestId("phone-me-trade-row").filter({ hasText: "SK하이닉스" }).click();

    const chartScreen = mePane.getByTestId("phone-me-journal-chart");
    await expect(chartScreen).toBeVisible();
    const chartBox = chartScreen.getByTestId("journal-candle-chart");
    await expect(chartBox).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    await expect
      .poll(async () => {
        const raw = await chartBox.getAttribute("data-marker-points");
        if (!raw) return 0;
        const parsed = JSON.parse(raw) as MarkerPoint[];
        return parsed.length;
      })
      .toBeGreaterThanOrEqual(2);

    const markers = JSON.parse((await chartBox.getAttribute("data-marker-points"))!) as MarkerPoint[];
    const buyMarker = markers.find((point) => point.side === "buy");
    expect(buyMarker).toBeDefined();
    const rect = (await chartBox.boundingBox())!;

    await page.mouse.click(rect.x + buyMarker!.x + 12, rect.y + buyMarker!.y);

    const sheet = chartScreen.getByTestId("phone-me-fill-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("10:10 봉 · 매수 2건");

    const rows = sheet.getByTestId("phone-me-fill-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("10:11");
    await expect(rows.nth(0)).toContainText("212,500");
    await expect(rows.nth(0)).toContainText("40");
    await expect(rows.nth(1)).toContainText("10:13");
    await expect(rows.nth(1)).toContainText("212,200");
    await expect(rows.nth(1)).toContainText("20");

    const kpis = sheet.getByTestId("phone-me-fill-kpis");
    await expect(kpis).toContainText("212,400");
    await expect(kpis).toContainText("60");
    await expect(kpis).toContainText("12,744,000");

    await rows.nth(1).click();
    await expect(rows.nth(1)).toHaveAttribute("data-active", "true");

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    const currentRect = (await chartBox.boundingBox())!;
    const currentMarkers = JSON.parse((await chartBox.getAttribute("data-marker-points"))!) as MarkerPoint[];
    let bestEmptyX = Math.round(currentRect.width * 0.15);
    let bestMinDist = -1;
    for (let x = 28; x <= Math.floor(currentRect.width - 96); x += 12) {
      const minDist = Math.min(...currentMarkers.map((point) => Math.abs(point.x - x)));
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestEmptyX = x;
      }
    }
    expect(bestMinDist).toBeGreaterThan(50);
    await page.mouse.click(currentRect.x + bestEmptyX, currentRect.y + Math.round(currentRect.height * 0.35));
    await expect(sheet).toHaveCount(0);
  });

  test("한 봉에 매수와 매도가 함께 있으면 체결 상세에 둘 다 보인다", async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.clock.setSystemTime(new Date("2026-11-27T10:30:00+09:00"));
    await showDirectMeta(context, gateway);
    kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
    kiwoom.apiAnswer = kiwoomFillsOf(FILL_DAYS);
    seedJournalBars(scenario);

    await page.goto("/?tab=me&section=journal");
    await storeVaultKey(page, KEY_ONE);
    await page.reload();
    await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
    const mePane = page.locator("[data-phone-pane='me']");
    await mePane.getByTestId("phone-me-trade-row").filter({ hasText: "삼성전자" }).click();

    const chartScreen = mePane.getByTestId("phone-me-journal-chart");
    await chartScreen.getByRole("radio", { name: "5분", exact: true }).click();

    const chartBox = chartScreen.getByTestId("journal-candle-chart");
    await expect(chartBox).toHaveAttribute("data-tf", "5");
    await expect
      .poll(async () => {
        const raw = await chartBox.getAttribute("data-marker-points");
        if (!raw) return false;
        const parsed = JSON.parse(raw) as MarkerPoint[];
        return parsed.length >= 2 && parsed[0]!.barIdx === parsed[1]!.barIdx;
      })
      .toBe(true);

    const markers = JSON.parse((await chartBox.getAttribute("data-marker-points"))!) as MarkerPoint[];
    const rect = (await chartBox.boundingBox())!;
    const target = markers[0]!;
    await page.mouse.click(rect.x + target.x, rect.y + target.y);

    const sheet = chartScreen.getByTestId("phone-me-fill-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("매수 1건 · 매도 1건");
    await expect(sheet.getByTestId("phone-me-fill-row")).toHaveCount(2);
    await expect(sheet).toContainText("09:11");
    await expect(sheet).toContainText("09:13");
  });
});

test.describe("폰 일지 차트 가로 (844×390)", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 화면에서도 일지 차트와 체결 상세가 넘치지 않는다", async ({ page, context, scenario, kiwoom, gateway }) => {
    await page.clock.setSystemTime(new Date("2026-11-27T10:30:00+09:00"));
    await showDirectMeta(context, gateway);
    kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
    kiwoom.apiAnswer = kiwoomFillsOf(FILL_DAYS);
    seedJournalBars(scenario);

    await page.goto("/?tab=me&section=journal");
    await storeVaultKey(page, KEY_ONE);
    await page.reload();
    await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
    const mePane = page.locator("[data-phone-pane='me']");
    await mePane.getByTestId("phone-me-trade-row").filter({ hasText: "SK하이닉스" }).click();

    const chartScreen = mePane.getByTestId("phone-me-journal-chart");
    const chartBox = chartScreen.getByTestId("journal-candle-chart");
    await expect(chartBox).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expectNoHorizontalScroll(page);
  });
});
