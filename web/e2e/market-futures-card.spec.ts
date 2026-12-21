import type { Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { main, marketCol, section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const DAY = "2026-11-09";
const DETAIL_KEYS = [
  "financialInvestment",
  "investmentTrust",
  "pensionFund",
  "privateFund",
  "insurance",
  "bank",
  "otherFinancial",
  "state",
  "otherCorporation",
] as const;

const futuresCard = (page: Page) => marketCol(page, "futures");
const periodOf = (page: Page) => main(page).locator(".mk-bar").getByRole("group", { name: "기간" });
const isoDayFrom = (baseIso: string, offset: number) => {
  const base = Date.parse(`${baseIso}T00:00:00Z`);
  return new Date(base + offset * 86_400_000).toISOString().slice(0, 10);
};

function buildFullDayFuturesIntraday() {
  const openAt = Date.parse(`${DAY}T08:45:00+09:00`) / 1000;
  const steps = 84;
  const points = Array.from({ length: steps + 1 }, (_, idx) => {
    const minute = idx * 5;
    const at = openAt + minute * 60;
    const progress = idx / steps;
    const futuresPrice = Number((560.0 + progress * 2.45 + Math.sin(idx / 6) * 0.6).toFixed(2));
    const futuresForeignEok = Math.round(progress * 3850);
    const futuresInstitutionEok = Math.round(progress * -2210);
    const futuresIndividualEok = -futuresForeignEok - futuresInstitutionEok;
    const inSpot = minute >= 15 && minute <= 405;
    return {
      at,
      individualEok: inSpot ? Math.round(progress * 300) : null,
      foreignEok: inSpot ? Math.round(progress * -200) : null,
      institutionEok: inSpot ? Math.round(progress * -100) : null,
      programEok: inSpot ? Math.round(progress * 40) : null,
      institutionDetailEok: inSpot
        ? Object.fromEntries(DETAIL_KEYS.map((key, offset) => [key, (offset - 3) * idx]))
        : undefined,
      programArbitrageEok: inSpot ? idx * 2 : undefined,
      programNonArbitrageEok: inSpot ? idx * 3 : undefined,
      futuresPrice,
      futuresForeignEok,
      futuresInstitutionEok,
      futuresIndividualEok,
      futuresForeignContracts: Math.round(progress * 3598),
      futuresInstitutionContracts: Math.round(progress * -2050),
      futuresIndividualContracts: Math.round(progress * -1548),
    };
  });
  return {
    context: { market: "kospi", phase: "regular", receivedAt: openAt + steps * 5 * 60, source: "kiwoom" },
    day: DAY,
    futuresQuote: {
      contractCode: "A01612",
      contractMonth: "202612",
      price: 562.45,
      basePrice: 560.0,
      change: 2.45,
      changeRate: 0.4375,
      basis: 1.15,
      openInterest: 312_480,
      volume: 214_906,
    },
    points,
  };
}

function buildPeriodInvestorDays(dates: readonly string[]) {
  return dates.map((date, idx) => ({
    date,
    individualEok: -20 + (idx % 5) * 10,
    foreignEok: 30 + (idx % 3) * 15,
    institutionEok: -10 - (idx % 4) * 5,
  }));
}

test.describe("코스피200 선물 카드와 주간 패널", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("AC1: 3개 시장 카드가 정해진 순서로 나란히 서고 코스피200 선물 카드에 월물·가격·등락·가격선·수급·현황이 보인다", async ({ page }, testInfo) => {
    await page.goto("/market");
    const cards = section(page, "top").locator("article.mk-mcol");
    await expect(cards).toHaveCount(3);
    expect(await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-market-col")))).toEqual([
      "kospi",
      "kosdaq",
      "futures",
    ]);

    const cardEl = futuresCard(page);
    await expect(cardEl.getByTestId("futures-contract")).toHaveText("12월물");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("562.45");
    await expect(cardEl.getByTestId("futures-change")).toHaveText("+2.45 (+0.44%)");
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="level"] .mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
    await expect(cardEl.locator('.mk-mcol-legend [data-line="foreign"] b')).toContainText("억");
    await expect(cardEl.getByTestId("card-status").locator('[data-stat="vkospi"] b')).toContainText("18.40");

    const overflow = await main(page).evaluate((root) => root.scrollWidth - root.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    await section(page, "top").getByTestId("market-three-up").screenshot({ path: testInfo.outputPath("futures-card-row.png") });
  });

  test("AC2·AC3: 선물 카드는 08:45~15:45 가격선과 3개 누적선·선물 현황을 바로 보여주고, 현물 세부 토글은 선물에 섞이지 않는다", async ({ page, scenario }, testInfo) => {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      { body: buildFullDayFuturesIntraday() },
    );

    await page.goto("/market");
    const detail = page.getByTestId("institution-detail");
    await detail.locator('button.mk-dt-name[data-line="bank"]').click();
    await expect(detail.locator('button.mk-dt-name[data-line="bank"]')).toHaveAttribute("aria-pressed", "true");

    const cardEl = futuresCard(page);
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="level"] .mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
    const flowLines = cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])');
    await expect(flowLines).toHaveCount(3);
    const plottedLines = await flowLines.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-line")));
    expect(plottedLines).toEqual(["foreign", "institution", "individual"]);
    await expect(cardEl.locator('[data-line="bank"], [data-line="arbitrage"], [data-line="nonArbitrage"]')).toHaveCount(0);

    const xAxis = cardEl.locator('.mk-lines-xaxis[data-mode="intraday"]');
    const ticks = await xAxis.locator("[data-time-tick]").allTextContents();
    expect(ticks[0]).toBe("08:45");
    expect(ticks.at(-1)).toBe("15:45");

    const status = cardEl.getByTestId("card-status");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("+1.15");
    await expect(status.locator('[data-stat="openInterest"] b')).toHaveText("312,480");
    await expect(status.locator('[data-stat="volume"] b')).toHaveText("214,906");
    await expect(status.locator('[data-stat="futuresForeignContracts"] b')).toHaveText("+3,598");
    await expect(status.locator('[data-stat="futuresInstitutionContracts"] b')).toHaveText("−2,050");

    const pointer = cardEl.locator('.mk-mcol-plot[data-kind="flow"]').getByTestId("flow-pointer");
    const box = (await pointer.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
    await expect(cardEl.getByTestId("card-hover-at")).toHaveText(/^\d{2}:\d{2}$/);
    await expect(status.locator('[data-stat="futuresForeignContracts"] b')).not.toHaveText("+3,598");

    await section(page, "top").screenshot({ path: testInfo.outputPath("futures-panel-and-status.png") });
    await page.mouse.move(0, 0);

    await expect(marketCol(page, "kospi").getByTestId("card-status").locator('[data-stat="rising"] b')).toHaveText("520");
    await expect(marketCol(page, "kosdaq").getByTestId("card-status").locator('[data-stat="rising"] b')).toHaveText("800");
  });

  test("AC5: 선물 기간 보기는 상단 막대 기간(오늘~5년, 5일 없음)을 따르고 60일 중 12일만 있으면 수집 전 공백 띠·모으기 전 문구·원장 12/60일과 3개 누적선을 그린다", async ({ page, scenario }) => {
    const sixtyDates = Array.from({ length: 60 }, (_, idx) => isoDayFrom("2026-08-20", idx));
    const twelveFuturesDays = sixtyDates.slice(-12).map((date, idx) => ({
      date,
      foreignEok: (idx % 2 === 0 ? 1 : -1) * (150 + idx * 10),
      institutionEok: (idx % 2 === 0 ? -1 : 1) * (90 + idx * 5),
      individualEok: (idx % 2 === 0 ? -1 : 1) * (60 + idx * 5),
      foreignContracts: (idx % 2 === 0 ? 1 : -1) * (250 + idx * 12),
      institutionContracts: (idx % 2 === 0 ? -1 : 1) * (150 + idx * 8),
      individualContracts: (idx % 2 === 0 ? -1 : 1) * (100 + idx * 4),
    }));
    const base60 = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=60"), "GET")!.body as Record<string, unknown>;
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi" && url.searchParams.get("period") === "60",
      {
        body: {
          ...base60,
          investors: { status: "ok", value: buildPeriodInvestorDays(sixtyDates) },
          futures: { status: "ok", value: { index: "kospi200", coverageDays: 12, days: twelveFuturesDays } },
        },
      },
    );

    await page.goto("/market");
    const periodGroup = periodOf(page);
    await expect(periodGroup).toBeVisible();
    await expect(periodGroup.getByRole("button")).toHaveText(["오늘", "20일", "60일", "120일", "1년", "3년", "5년"]);
    await expect(periodGroup.getByRole("button", { name: "5일", exact: true })).toHaveCount(0);

    const cardEl = futuresCard(page);
    await periodGroup.getByRole("button", { name: "60일", exact: true }).click();
    await expect(cardEl.getByTestId("futures-coverage")).toHaveText("원장 12/60일");
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] [data-void-band]')).toHaveCount(1);
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-void-text')).toHaveText("모으기 전");
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="level"]')).toContainText("선물 가격 선은 ‘오늘’에만 있습니다");

    await periodGroup.getByRole("button", { name: "20일", exact: true }).click();
    await expect.poll(() =>
      scenario.requests.some((request) => request.url().includes("/api/market-overview/flow?market=kospi&period=20")),
    ).toBe(true);
  });

  test("선물 기간 전환(20일→60일) 응답 대기 중에 이전 기간 커버리지나 합계가 잘못 표시되지 않는다", async ({ page, scenario }) => {
    const twentyDates = Array.from({ length: 20 }, (_, idx) => isoDayFrom("2026-10-15", idx));
    const eightDays = twentyDates.slice(-8).map((date) => ({
      date,
      foreignEok: 100,
      institutionEok: -60,
      individualEok: -40,
      foreignContracts: 150,
      institutionContracts: -90,
      individualContracts: -60,
    }));
    const sixtyDates = Array.from({ length: 60 }, (_, idx) => isoDayFrom("2026-08-20", idx));
    const twelveDays = sixtyDates.slice(-12).map((date) => ({
      date,
      foreignEok: 100,
      institutionEok: -60,
      individualEok: -40,
      foreignContracts: 150,
      institutionContracts: -90,
      individualContracts: -60,
    }));
    const base20 = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=20"), "GET")!.body as Record<string, unknown>;
    const base60 = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=60"), "GET")!.body as Record<string, unknown>;
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi" && url.searchParams.get("period") === "20",
      {
        body: {
          ...base20,
          investors: { status: "ok", value: buildPeriodInvestorDays(twentyDates) },
          futures: { status: "ok", value: { index: "kospi200", coverageDays: 8, days: eightDays } },
        },
      },
    );
    const held60 = scenario.hold(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi" && url.searchParams.get("period") === "60",
    );

    await page.goto("/market");
    const periodGroup = periodOf(page);
    const cardEl = futuresCard(page);
    const foreignLegend = cardEl.locator('.mk-mcol-legend [data-line="foreign"] b');
    const foreignContracts = cardEl.getByTestId("card-status").locator('[data-stat="futuresForeignContracts"] b');

    await periodGroup.getByRole("button", { name: "20일", exact: true }).click();
    await expect(cardEl.getByTestId("futures-coverage")).toHaveText("원장 8/20일");
    await expect(foreignLegend).toHaveText("+800억");
    await expect(foreignContracts).toHaveText("+1,200");

    await periodGroup.getByRole("button", { name: "60일", exact: true }).click();
    await held60.received;

    await expect(cardEl.getByTestId("futures-coverage")).toHaveCount(0);
    await expect(foreignLegend).toHaveText("—");
    await expect(foreignContracts).toHaveText("—");

    held60.reply({
      body: {
        ...base60,
        investors: { status: "ok", value: buildPeriodInvestorDays(sixtyDates) },
        futures: { status: "ok", value: { index: "kospi200", coverageDays: 12, days: twelveDays } },
      },
    });

    await expect(cardEl.getByTestId("futures-coverage")).toHaveText("원장 12/60일");
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] [data-void-band]')).toHaveCount(1);
    await expect(foreignLegend).toHaveText("+1,200억");
    await expect(foreignContracts).toHaveText("+1,800");
  });

  test("AC8: 선물 시세가 빠져도 선물 카드·현물 카드·3개 수급 누적선이 오류 배너 없이 유지된다", async ({ page, scenario }) => {
    const base = marketOverviewBaseline(new URL("http://host/api/market-overview/flow/intraday?market=kospi"), "GET")!.body as {
      context: Record<string, unknown>;
      day: string;
      points: Record<string, unknown>[];
    };
    const withoutPrice = {
      context: base.context,
      day: base.day,
      points: base.points.map(({ futuresPrice: _removed, ...rest }) => rest),
    };
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      { body: withoutPrice },
    );

    await page.goto("/market");
    const cardEl = futuresCard(page);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("—");
    await expect(cardEl.getByTestId("futures-change")).toHaveText("—");
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="level"] .mk-line[data-line="level"]')).toHaveCount(0);
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
    await expect(cardEl.locator('.mk-mcol-legend [data-line="foreign"] b')).toContainText("억");
    await expect(cardEl.getByRole("alert")).toHaveCount(0);

    const status = cardEl.getByTestId("card-status");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="openInterest"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="volume"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="vkospi"] b')).toContainText("18.40");
    await expect(status.locator('[data-stat="futuresForeignContracts"] b')).not.toHaveText("—");

    await expect(marketCol(page, "kospi").getByTestId("index-level")).toHaveText("2,650.12");
    await expect(marketCol(page, "kospi").getByTestId("card-status").locator('[data-stat="tradeValue"] b')).toHaveText("8.5조");
    await expect(marketCol(page, "kosdaq").getByTestId("index-level")).toHaveText("850.50");
  });
});

for (const [clockStart, statusCode, label] of [
  ["20261109154400", "provisional", "잠정"],
  ["20261109155000", "tallying", "집계 중"],
  ["20261109161000", "confirmed", "확정"],
] as const) {
  test.describe(`AC4: ${clockStart.slice(8, 10)}:${clockStart.slice(10, 12)} KST 선물 수급 상태`, () => {
    test.use({ clockStart, viewport: { width: 1440, height: 900 } });

    test(`선물 카드 머리가 ${label} 상태를 보인다`, async ({ page, scenario }) => {
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");
      const cardTag = futuresCard(page).locator("[data-futures-status]");
      await expect(cardTag).toHaveAttribute("data-futures-status", statusCode);
      await expect(cardTag).toHaveText(label);
    });
  });
}

const kstSec = (iso: string): number => Date.parse(`${iso}+09:00`) / 1000;

function buildFuturesDayPayload(
  day: string,
  options: {
    price: number;
    basePrice: number;
    foreignEok: number;
    openOnly?: boolean;
    withConfirmed1610?: boolean;
  },
) {
  const openAt = kstSec(`${day}T08:45:00`);
  const change = Number((options.price - options.basePrice).toFixed(2));
  const changeRate = Number(((change / options.basePrice) * 100).toFixed(4));
  const points = options.openOnly
    ? [
        {
          at: openAt,
          individualEok: null,
          foreignEok: null,
          institutionEok: null,
          programEok: null,
          futuresPrice: options.price,
          futuresForeignEok: options.foreignEok,
          futuresInstitutionEok: Math.round(-options.foreignEok * 0.6),
          futuresIndividualEok: Math.round(-options.foreignEok * 0.4),
          futuresForeignContracts: Math.round(options.foreignEok * 0.9),
          futuresInstitutionContracts: Math.round(-options.foreignEok * 0.55),
          futuresIndividualContracts: Math.round(-options.foreignEok * 0.35),
        },
      ]
    : [
        ...Array.from({ length: 85 }, (_, idx) => {
          const minute = idx * 5;
          const progress = idx / 84;
          const futuresPrice = Number((options.basePrice + progress * change).toFixed(2));
          const futuresForeignEok = Math.round(progress * (options.foreignEok - 120));
          const futuresInstitutionEok = Math.round(-futuresForeignEok * 0.6);
          const futuresIndividualEok = -futuresForeignEok - futuresInstitutionEok;
          return {
            at: openAt + minute * 60,
            individualEok: null,
            foreignEok: null,
            institutionEok: null,
            programEok: null,
            futuresPrice,
            futuresForeignEok,
            futuresInstitutionEok,
            futuresIndividualEok,
            futuresForeignContracts: Math.round(futuresForeignEok * 0.9),
            futuresInstitutionContracts: Math.round(futuresInstitutionEok * 0.9),
            futuresIndividualContracts: Math.round(futuresIndividualEok * 0.9),
          };
        }),
        ...(options.withConfirmed1610
          ? [
              {
                at: kstSec(`${day}T16:10:00`),
                individualEok: null,
                foreignEok: null,
                institutionEok: null,
                programEok: null,
                futuresForeignEok: options.foreignEok,
                futuresInstitutionEok: Math.round(-options.foreignEok * 0.6),
                futuresIndividualEok: Math.round(-options.foreignEok * 0.4),
                futuresForeignContracts: Math.round(options.foreignEok * 0.9),
                futuresInstitutionContracts: Math.round(-options.foreignEok * 0.55),
                futuresIndividualContracts: Math.round(-options.foreignEok * 0.35),
              },
            ]
          : []),
      ];
  return {
    context: { market: "kospi", phase: "regular", receivedAt: points.at(-1)!.at, source: "kiwoom" },
    day,
    futuresQuote: {
      contractCode: "A01612",
      contractMonth: "202612",
      price: options.price,
      basePrice: options.basePrice,
      change,
      changeRate,
      basis: 1.15,
      openInterest: 312_480,
      volume: 214_906,
    },
    points,
  };
}

function buildFuturesNightPayload(
  sessionDay: string,
  points: readonly { at: number; price: number }[],
  options: { basePrice: number; openInterest?: number; volume?: number },
) {
  const price = points.at(-1)!.price;
  const change = Number((price - options.basePrice).toFixed(2));
  const changeRate = Number(((change / options.basePrice) * 100).toFixed(4));
  return {
    sessionDay,
    quote: {
      contractCode: "A01612",
      contractMonth: "202612",
      price,
      basePrice: options.basePrice,
      change,
      changeRate,
      openInterest: options.openInterest ?? 310_200,
      volume: options.volume ?? 1_240,
    },
    points: [...points],
  };
}

test.describe("2413 AC2: 18:00 야간 대기에서 첫 체결 자동 전환", () => {
  test.use({ clockStart: "20261109180000", viewport: { width: 1440, height: 900 } });

  test("18:00 야간 첫 체결 전에는 주간과 야간 대기를 보이고 첫 체결이 오면 야간으로 자동 전환한다", async ({ page, scenario }, testInfo) => {
    await page.clock.install({ time: scenario.now });
    const dayPayload = buildFuturesDayPayload("2026-11-09", {
      price: 563.1,
      basePrice: 560.0,
      foreignEok: 3920,
      withConfirmed1610: true,
    });
    const nightPayload = buildFuturesNightPayload(
      "2026-11-09",
      [{ at: kstSec("2026-11-09T18:00:00"), price: 564.0 }],
      { basePrice: 562.8, openInterest: 312_480, volume: 1_240 },
    );
    let nightArrived = false;
    scenario.on(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      () => ({ body: nightArrived ? { ...dayPayload, futuresNight: nightPayload } : dayPayload }),
    );

    await page.goto("/market");
    const cardEl = futuresCard(page);
    const sessionGroup = cardEl.getByRole("group", { name: "세션" });
    await expect(cardEl.getByTestId("futures-price")).toHaveText("563.10");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "confirmed");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("확정");
    await expect(cardEl.locator('[data-night-waiting="true"]')).toHaveText("야간 대기");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "false");

    await section(page, "top").screenshot({ path: testInfo.outputPath("night-waiting-before.png") });

    nightArrived = true;
    await page.clock.fastForward(60_000);

    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "night");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("야간");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("564.00");
    await expect(cardEl.getByTestId("futures-change")).toHaveText("+1.20 (+0.21%)");
    await expect(cardEl.locator('[data-night-waiting="true"]')).toHaveCount(0);

    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-night-no-flow")).toHaveText("야간에는 투자자별 수급이 없습니다");
    const xTicks = await cardEl.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(xTicks[0]).toBe("18:00");
    expect(xTicks.at(-1)).toBe("06:00");

    for (const line of ["foreign", "institution", "individual"] as const) {
      await expect(cardEl.locator(`.mk-mcol-legend [data-line="${line}"] b`)).toHaveText("—");
    }
    const status = cardEl.getByTestId("card-status");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="futuresForeignContracts"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="futuresInstitutionContracts"] b')).toHaveText("—");

    await section(page, "top").screenshot({ path: testInfo.outputPath("night-active-after.png") });
  });
});

test.describe("2413 AC3: 아침 야간 마감에서 주간 첫 체결 자동 전환", () => {
  test.use({ clockStart: "20261110084000", viewport: { width: 1440, height: 900 } });

  test("08:40에는 야간 마감을 보이고 08:45 주간 첫 체결이 오면 주간 잠정으로 자동 전환한다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    const prevDay = buildFuturesDayPayload("2026-11-09", {
      price: 563.1,
      basePrice: 560.0,
      foreignEok: 3920,
      withConfirmed1610: true,
    });
    const lastNight = buildFuturesNightPayload(
      "2026-11-09",
      [
        { at: kstSec("2026-11-09T18:00:00"), price: 564.0 },
        { at: kstSec("2026-11-10T06:00:00"), price: 565.2 },
      ],
      { basePrice: 562.8, openInterest: 311_000, volume: 38_420 },
    );
    const nextDayOpen = buildFuturesDayPayload("2026-11-10", {
      price: 566.0,
      basePrice: 562.8,
      foreignEok: 420,
      openOnly: true,
    });
    let dayOpened = false;
    scenario.on(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      () => ({
        body: dayOpened
          ? { ...nextDayOpen, futuresNight: lastNight }
          : { ...prevDay, futuresNight: lastNight },
      }),
    );

    await page.goto("/market");
    const cardEl = futuresCard(page);
    const sessionGroup = cardEl.getByRole("group", { name: "세션" });
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "nightClosed");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("야간 마감");
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-night-no-flow")).toHaveText("야간에는 투자자별 수급이 없습니다");

    dayOpened = true;
    await page.clock.fastForward(6 * 60_000);

    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "provisional");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("잠정");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("566.00");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-night-no-flow")).toHaveCount(0);
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
  });
});

test.describe("2413 AC4·AC5·AC7: 야간 중 주간 토글과 자동 전환 복귀", () => {
  test.use({ clockStart: "20261109210000", viewport: { width: 1440, height: 900 } });

  test("야간에 주간을 고르면 다음 자동 전환 전까지 수동 선택이 유지되고 다음 야간 개시에 자동으로 야간으로 복귀한다", async ({ page, scenario }, testInfo) => {
    await page.clock.install({ time: scenario.now });
    const day1 = buildFuturesDayPayload("2026-11-09", {
      price: 563.1,
      basePrice: 560.0,
      foreignEok: 3920,
      withConfirmed1610: true,
    });
    const night1Initial = buildFuturesNightPayload(
      "2026-11-09",
      [
        { at: kstSec("2026-11-09T18:00:00"), price: 564.0 },
        { at: kstSec("2026-11-09T21:00:00"), price: 564.4 },
      ],
      { basePrice: 562.8, openInterest: 312_000, volume: 18_500 },
    );
    const night1Updated = buildFuturesNightPayload(
      "2026-11-09",
      [
        { at: kstSec("2026-11-09T18:00:00"), price: 564.0 },
        { at: kstSec("2026-11-09T21:00:00"), price: 564.4 },
        { at: kstSec("2026-11-09T21:01:00"), price: 564.9 },
      ],
      { basePrice: 562.8, openInterest: 312_100, volume: 19_200 },
    );
    const day2 = buildFuturesDayPayload("2026-11-10", {
      price: 565.5,
      basePrice: 562.8,
      foreignEok: 800,
      openOnly: true,
    });
    const night2 = buildFuturesNightPayload(
      "2026-11-10",
      [{ at: kstSec("2026-11-10T18:00:00"), price: 567.1 }],
      { basePrice: 565.5, openInterest: 314_000, volume: 900 },
    );
    let stage: "night1" | "night1Tick2" | "day2" | "night2" = "night1";
    let tick2Served = false;
    scenario.on(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      () => {
        if (stage === "night1") return { body: { ...day1, futuresNight: night1Initial } };
        if (stage === "night1Tick2") {
          tick2Served = true;
          return { body: { ...day1, futuresNight: night1Updated } };
        }
        if (stage === "day2") return { body: { ...day2, futuresNight: night1Updated } };
        return { body: { ...day2, futuresNight: night2 } };
      },
    );

    await page.goto("/market");
    const cardEl = futuresCard(page);
    const sessionGroup = cardEl.getByRole("group", { name: "세션" });
    await expect(cardEl.getByTestId("futures-price")).toHaveText("564.40");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "night");
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");

    await sessionGroup.getByRole("button", { name: "주간", exact: true }).click();
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("563.10");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "confirmed");
    await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
    const dayTicks = await cardEl.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(dayTicks[0]).toBe("08:45");
    expect(dayTicks.at(-1)).toBe("15:45");
    await expect(cardEl.locator('.mk-mcol-legend [data-line="foreign"] b')).toHaveText("+3,920억");

    await section(page, "top").screenshot({ path: testInfo.outputPath("night-toggle-day.png") });

    stage = "night1Tick2";
    await page.clock.fastForward(60_000);
    await expect.poll(() => tick2Served).toBe(true);
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("563.10");

    stage = "day2";
    await page.clock.fastForward(60_000);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("565.50");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");

    stage = "night2";
    await page.clock.fastForward(60_000);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("567.10");
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-night-no-flow")).toHaveText("야간에는 투자자별 수급이 없습니다");
  });
});

test.describe("2413 AC4·AC5·AC7: 주간 중 야간 토글", () => {
  test.use({ clockStart: "20261110103000", viewport: { width: 1440, height: 900 } });

  test("주간에 야간을 고르면 어젯밤 야간 마감 시세와 수급 없음을 보이고 주간으로 돌아오면 주간 시세와 수급을 복원한다", async ({ page, scenario }, testInfo) => {
    await page.clock.install({ time: scenario.now });
    const today = buildFuturesDayPayload("2026-11-10", {
      price: 566.8,
      basePrice: 562.8,
      foreignEok: 1450,
      openOnly: true,
    });
    const lastNight = buildFuturesNightPayload(
      "2026-11-09",
      [
        { at: kstSec("2026-11-09T18:00:00"), price: 564.0 },
        { at: kstSec("2026-11-10T00:00:00"), price: 564.8 },
        { at: kstSec("2026-11-10T06:00:00"), price: 565.2 },
      ],
      { basePrice: 562.8, openInterest: 310_200, volume: 42_150 },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      { body: { ...today, futuresNight: lastNight } },
    );

    await page.goto("/market");
    const cardEl = futuresCard(page);
    const sessionGroup = cardEl.getByRole("group", { name: "세션" });
    await expect(cardEl.getByTestId("futures-price")).toHaveText("566.80");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "provisional");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");

    await sessionGroup.getByRole("button", { name: "야간", exact: true }).click();
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("565.20");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "nightClosed");
    await expect(cardEl.getByTestId("futures-night-no-flow")).toHaveText("야간에는 투자자별 수급이 없습니다");
    const nightTicks = await cardEl.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(nightTicks[0]).toBe("18:00");
    expect(nightTicks).toContain("00:00");
    expect(nightTicks.at(-1)).toBe("06:00");

    const status = cardEl.getByTestId("card-status");
    await expect(cardEl).not.toContainText("0억");
    await expect(cardEl).not.toContainText("0계약");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="openInterest"] b')).toHaveText("310,200");
    await expect(status.locator('[data-stat="volume"] b')).toHaveText("42,150");
    await expect(status.locator('[data-stat="futuresForeignContracts"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="futuresInstitutionContracts"] b')).toHaveText("—");

    await section(page, "top").screenshot({ path: testInfo.outputPath("day-toggle-night.png") });

    await sessionGroup.getByRole("button", { name: "주간", exact: true }).click();
    await expect(cardEl.getByTestId("futures-price")).toHaveText("566.80");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "provisional");
  });
});

for (const [label, clockStart, serverMode] of [
  ["금요일 야간", "20261113183000", null],
  ["토요일 야간", "20261114183000", null],
  ["일요일 야간", "20261115183000", null],
  ["평일 휴장일 야간", "20261109183000", { mode: "local", marketClosedToday: true, closedDays: ["20261109"] }],
] as const) {
  test.describe(`2413 AC9: ${label} 휴장`, () => {
    test.use({ clockStart, viewport: { width: 1440, height: 900 } });

    test(`${label}에는 주간에 머물고 야간 대기를 붙이지 않는다`, async ({ page, scenario }) => {
      await page.clock.install({ time: scenario.now });
      if (serverMode !== null) {
        scenario.reply("/api/server-mode", { body: serverMode });
      }
      const dayPayload = buildFuturesDayPayload("2026-11-09", {
        price: 563.1,
        basePrice: 560.0,
        foreignEok: 3920,
        withConfirmed1610: true,
      });
      scenario.reply(
        (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
        { body: dayPayload },
      );

      await page.goto("/market");
      const cardEl = futuresCard(page);
      await expect(cardEl.getByTestId("futures-price")).toHaveText("563.10");
      await expect(cardEl.locator('[data-night-waiting="true"]')).toHaveCount(0);
      await expect(cardEl).not.toContainText("야간 대기");
      const sessionGroup = cardEl.getByRole("group", { name: "세션" });
      await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    });
  });
}
