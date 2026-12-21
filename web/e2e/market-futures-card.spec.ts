import type { Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { card, main, section } from "./fixtures/market-page";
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

const futuresCard = (page: Page) => section(page, "top").locator('button.mk-icard[data-card-target="futures"]');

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

test.describe("코스피200 선물 카드와 주간 패널", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("AC1: 5개 카드가 정해진 순서로 배치되고 코스피200 선물 카드에 월물·가격·등락·스파크라인·외국인 순매수가 보인다", async ({ page }, testInfo) => {
    await page.goto("/market");
    const cards = section(page, "top").locator(".mk-icards > .mk-icard");
    await expect(cards).toHaveCount(5);
    const names = await cards.locator(".mk-icard-name").allInnerTexts();
    expect(names.map((text) => text.trim())).toEqual([
      expect.stringContaining("코스피"),
      expect.stringContaining("코스닥"),
      expect.stringContaining("코스피200 선물"),
      "VKOSPI",
      "거래대금",
    ]);
    expect(names[0]).not.toContain("선물");

    const cardEl = futuresCard(page);
    await expect(cardEl.getByTestId("futures-contract")).toHaveText("12월물");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("562.45");
    await expect(cardEl.getByTestId("futures-change")).toHaveText("+2.45 (+0.44%)");
    await expect(cardEl.locator('.mk-icard-spark .mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
    await expect(cardEl.getByTestId("futures-foreign")).toContainText("억");

    const overflow = await main(page).evaluate((root) => root.scrollWidth - root.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    await section(page, "top").locator(".mk-top-cards").screenshot({ path: testInfo.outputPath("futures-card-row.png") });
  });

  test("AC2·AC3: 선물 카드를 누르면 08:45~15:45 가격선과 3개 누적선·선물 현황이 열리고 현물 세부·프로그램 선과 오른쪽 열이 빠지며 현물 복귀도 유지된다", async ({ page, scenario }, testInfo) => {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      { body: buildFullDayFuturesIntraday() },
    );

    await page.goto("/market");
    const rail = page.getByTestId("institution-rail");
    await rail.locator('button[data-line="bank"]').click();
    await expect(rail.locator('button[data-line="bank"]')).toHaveAttribute("aria-pressed", "true");

    await futuresCard(page).click();
    await expect(futuresCard(page)).toHaveAttribute("aria-pressed", "true");

    const flow = card(page, "누적 순매수");
    await expect(flow.getByRole("heading", { name: "코스피200 선물 누적 순매수" })).toBeVisible();
    await expect(flow.locator('.mk-lines-level .mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
    await expect(flow.locator('.mk-lines-flow .mk-line:not([data-line="level"])')).toHaveCount(3);
    const plottedLines = await flow
      .locator('.mk-lines-flow .mk-line:not([data-line="level"])')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-line")));
    expect(plottedLines).toEqual(["foreign", "institution", "individual"]);
    await expect(flow.locator('[data-line="bank"], [data-line="arbitrage"], [data-line="nonArbitrage"]')).toHaveCount(0);
    await expect(page.getByTestId("institution-rail")).toHaveCount(0);

    const xAxis = flow.locator('.mk-lines-xaxis[data-mode="intraday"]');
    const ticks = await xAxis.locator("[data-time-tick]").allTextContents();
    expect(ticks[0]).toBe("08:45");
    expect(ticks.at(-1)).toBe("15:45");

    const pointer = flow.getByTestId("flow-pointer");
    const box = (await pointer.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
    await expect(flow.getByTestId("flow-hover")).toContainText("선물 ");
    await expect(flow.getByRole("list", { name: "누적선 범례" })).toContainText("계약");

    const status = page.getByTestId("market-status");
    await expect(status).toHaveAttribute("aria-label", "선물 현황");
    await expect(status.getByRole("heading", { name: "선물 현황" })).toBeVisible();
    for (const id of ["futuresForeign", "futuresInstitution", "futuresIndividual"] as const) {
      await expect(status.locator(`[data-stat="${id}"]`)).toContainText("억");
      await expect(status.locator(`[data-stat="${id}"]`)).toContainText("계약");
    }
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("+1.15");
    await expect(status.locator('[data-stat="openInterest"] b')).toHaveText("312,480");
    await expect(status.locator('[data-stat="volume"] b')).toHaveText("214,906");

    await section(page, "top").screenshot({ path: testInfo.outputPath("futures-panel-and-status.png") });

    await section(page, "top").locator('button.mk-icard[data-market="kospi"]').click();
    await expect(page.getByTestId("institution-rail")).toBeVisible();
    await expect(status).toHaveAttribute("aria-label", "시장 현황");
    for (const id of ["rising", "flat", "falling", "tradeValue", "upperLimit", "lowerLimit"] as const) {
      await expect(status.locator(`[data-stat="${id}"]`)).toBeVisible();
    }

    await section(page, "top").locator('button.mk-icard[data-market="kosdaq"]').click();
    await expect(flow.getByRole("heading", { name: "코스닥 누적 순매수" })).toBeVisible();
    await expect(status.locator('[data-stat="rising"] b')).toHaveText("800");
    await expect(page.getByTestId("institution-rail")).toBeVisible();
  });

  test("AC5: 선물 기간 보기는 오늘·5일·20일·60일만 두고 20일 원장 커버리지(12/20일)와 3개 누적선을 그린다", async ({ page, scenario }) => {
    const twelveDays = Array.from({ length: 12 }, (_, idx) => ({
      date: `2026-10-${String(12 + idx).padStart(2, "0")}`,
      foreignEok: (idx % 2 === 0 ? 1 : -1) * (150 + idx * 10),
      institutionEok: (idx % 2 === 0 ? -1 : 1) * (90 + idx * 5),
      individualEok: (idx % 2 === 0 ? -1 : 1) * (60 + idx * 5),
      foreignContracts: (idx % 2 === 0 ? 1 : -1) * (250 + idx * 12),
      institutionContracts: (idx % 2 === 0 ? -1 : 1) * (150 + idx * 8),
      individualContracts: (idx % 2 === 0 ? -1 : 1) * (100 + idx * 4),
    }));
    const base20 = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=20"), "GET")!.body as Record<string, unknown>;
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi" && url.searchParams.get("period") === "20",
      {
        body: {
          ...base20,
          futures: { status: "ok", value: { index: "kospi200", coverageDays: 12, days: twelveDays } },
        },
      },
    );

    await page.goto("/market");
    await futuresCard(page).click();

    const flow = card(page, "누적 순매수");
    await expect(flow.getByRole("group", { name: "단위" })).toHaveCount(0);
    const periodGroup = flow.getByRole("group", { name: "기간" });
    const periodLabels = await periodGroup.getByRole("button").allTextContents();
    expect(periodLabels).toEqual(["오늘", "5일", "20일", "60일"]);

    await periodGroup.getByRole("button", { name: "20일", exact: true }).click();
    await expect(flow.getByTestId("futures-coverage")).toContainText("12/20일");
    await expect(page.getByTestId("market-status").getByTestId("futures-status-coverage")).toHaveText("12/20일");
    await expect(flow.locator('.mk-lines-flow .mk-line:not([data-line="level"])')).toHaveCount(3);

    await periodGroup.getByRole("button", { name: "5일", exact: true }).click();
    await expect.poll(() =>
      scenario.requests.some((request) => request.url().includes("/api/market-overview/flow?market=kospi&period=5")),
    ).toBe(true);

    await periodGroup.getByRole("button", { name: "60일", exact: true }).click();
    await expect.poll(() =>
      scenario.requests.some((request) => request.url().includes("/api/market-overview/flow?market=kospi&period=60")),
    ).toBe(true);
  });

  test("선물 기간 전환(5일→20일) 응답 대기 중에 이전 기간 커버리지나 합계가 잘못 표시되지 않는다", async ({ page, scenario }) => {
    const base20 = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=20"), "GET")!.body as Record<string, unknown>;
    const twelveDays = Array.from({ length: 12 }, (_, idx) => ({
      date: `2026-10-${String(12 + idx).padStart(2, "0")}`,
      foreignEok: 100,
      institutionEok: -60,
      individualEok: -40,
      foreignContracts: 150,
      institutionContracts: -90,
      individualContracts: -60,
    }));
    const held20 = scenario.hold(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi" && url.searchParams.get("period") === "20",
    );

    await page.goto("/market");
    await futuresCard(page).click();

    const flow = card(page, "누적 순매수");
    const periodGroup = flow.getByRole("group", { name: "기간" });
    const status = page.getByTestId("market-status");

    await periodGroup.getByRole("button", { name: "5일", exact: true }).click();
    await expect(flow.getByTestId("futures-coverage")).toContainText("3/5일");
    await expect(status.getByTestId("futures-status-coverage")).toHaveText("3/5일");

    await periodGroup.getByRole("button", { name: "20일", exact: true }).click();
    await held20.received;

    await expect(flow.getByTestId("futures-coverage")).toHaveCount(0);
    await expect(status.getByTestId("futures-status-coverage")).toHaveCount(0);
    await expect(status.locator('[data-stat="futuresForeign"] b')).toHaveText("—");

    held20.reply({
      body: {
        ...base20,
        futures: { status: "ok", value: { index: "kospi200", coverageDays: 12, days: twelveDays } },
      },
    });

    await expect(flow.getByTestId("futures-coverage")).toContainText("12/20일");
    await expect(status.getByTestId("futures-status-coverage")).toHaveText("12/20일");
    await expect(status.locator('[data-stat="futuresForeign"] b')).toHaveText("+1,200억");
  });

  test("AC8: 선물 시세가 빠져도 카드·현물 카드·3개 수급 누적선이 오류 배너 없이 유지된다", async ({ page, scenario }) => {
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
    await expect(cardEl.locator(".mk-icard-spark")).toHaveCount(0);
    await expect(cardEl.getByTestId("futures-foreign")).toContainText("억");

    const topSection = section(page, "top");
    await expect(topSection.locator('button.mk-icard[data-market="kospi"]').getByTestId("index-level")).toHaveText("2,650.12");
    await expect(topSection.locator('button.mk-icard[data-market="kosdaq"]').getByTestId("index-level")).toHaveText("850.50");
    await expect(topSection.locator('[data-cell="vkospi"]')).toContainText("18.40");
    await expect(topSection.locator('[data-cell="value"]')).toContainText("8.5조");

    await cardEl.click();
    const flow = card(page, "누적 순매수");
    await expect(flow.locator(".mk-lines-level")).toHaveCount(0);
    await expect(flow.locator('.mk-lines-flow .mk-line:not([data-line="level"])')).toHaveCount(3);
    await expect(flow.getByRole("alert")).toHaveCount(0);

    const status = page.getByTestId("market-status");
    await expect(status.locator('[data-stat="futuresForeign"]')).toContainText("억");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="openInterest"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="volume"] b')).toHaveText("—");
  });
});

for (const [clockStart, statusCode, label] of [
  ["20261109154400", "provisional", "잠정"],
  ["20261109155000", "tallying", "집계 중"],
  ["20261109161000", "confirmed", "확정"],
] as const) {
  test.describe(`AC4: ${clockStart.slice(8, 10)}:${clockStart.slice(10, 12)} KST 선물 수급 상태`, () => {
    test.use({ clockStart, viewport: { width: 1440, height: 900 } });

    test(`카드와 선물 현황이 ${label} 상태를 보인다`, async ({ page, scenario }) => {
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");
      const cardTag = futuresCard(page).locator("[data-futures-status]");
      await expect(cardTag).toHaveAttribute("data-futures-status", statusCode);
      await expect(cardTag).toHaveText(label);

      await futuresCard(page).click();
      const statusTag = page.getByTestId("market-status").locator("[data-futures-status]");
      await expect(statusTag).toHaveAttribute("data-futures-status", statusCode);
      await expect(statusTag).toHaveText(label);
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
    await expect(cardEl.getByTestId("futures-price")).toHaveText("563.10");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "confirmed");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("확정");
    await expect(cardEl.getByTestId("futures-foreign")).toHaveAttribute("data-night-waiting", "true");
    await expect(cardEl.getByTestId("futures-foreign")).toContainText("야간 대기");

    await cardEl.click();
    const flow = card(page, "누적 순매수");
    const sessionGroup = flow.getByRole("group", { name: "세션" });
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "false");

    await section(page, "top").screenshot({ path: testInfo.outputPath("night-waiting-before.png") });

    nightArrived = true;
    await page.clock.fastForward(60_000);

    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "night");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("야간");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("564.00");
    await expect(cardEl.getByTestId("futures-change")).toHaveText("+1.20 (+0.21%)");
    await expect(cardEl.getByTestId("futures-foreign")).toHaveText("야간 · 수급 없음");
    await expect(cardEl.getByTestId("futures-foreign")).not.toHaveAttribute("data-night-waiting", "true");

    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(flow.getByTestId("futures-night-no-flow")).toHaveText("야간 수급 없음");
    const xTicks = await flow.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(xTicks[0]).toBe("18:00");
    expect(xTicks.at(-1)).toBe("06:00");

    const status = page.getByTestId("market-status");
    await expect(status.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "night");
    await expect(status.getByTestId("futures-status-no-flow")).toHaveText("야간 수급 없음");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("—");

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
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "nightClosed");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("야간 마감");
    await expect(cardEl.getByTestId("futures-foreign")).toHaveText("주간 08:45 개장");

    await cardEl.click();
    const sessionGroup = card(page, "누적 순매수").getByRole("group", { name: "세션" });
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");

    dayOpened = true;
    await page.clock.fastForward(6 * 60_000);

    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "provisional");
    await expect(cardEl.locator("[data-futures-status]")).toHaveText("잠정");
    await expect(cardEl.getByTestId("futures-price")).toHaveText("566.00");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("2413 AC4·AC5·AC7: 야간 중 주간 토글과 자동 전환 복귀", () => {
  test.use({ clockStart: "20261109210000", viewport: { width: 1440, height: 900 } });

  test("야간에 주간을 고르면 카드는 야간을 유지하고 다음 자동 전환 전까지 수동 선택이 유지된다", async ({ page, scenario }, testInfo) => {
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
    scenario.on(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      () => {
        if (stage === "night1") return { body: { ...day1, futuresNight: night1Initial } };
        if (stage === "night1Tick2") return { body: { ...day1, futuresNight: night1Updated } };
        if (stage === "day2") return { body: { ...day2, futuresNight: night1Updated } };
        return { body: { ...day2, futuresNight: night2 } };
      },
    );

    await page.goto("/market");
    const cardEl = futuresCard(page);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("564.40");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "night");

    await cardEl.click();
    const flow = card(page, "누적 순매수");
    const sessionGroup = flow.getByRole("group", { name: "세션" });
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");

    await sessionGroup.getByRole("button", { name: "주간", exact: true }).click();
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(flow.locator('.mk-lines-flow .mk-line:not([data-line="level"])')).toHaveCount(3);
    const dayTicks = await flow.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(dayTicks[0]).toBe("08:45");
    expect(dayTicks.at(-1)).toBe("15:45");

    const status = page.getByTestId("market-status");
    await expect(status.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "confirmed");
    await expect(status.locator('[data-stat="futuresForeign"] b')).toHaveText("+3,920억");

    await expect(cardEl.getByTestId("futures-price")).toHaveText("564.40");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "night");

    await section(page, "top").screenshot({ path: testInfo.outputPath("night-toggle-day.png") });

    stage = "night1Tick2";
    await page.clock.fastForward(60_000);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("564.90");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");

    stage = "day2";
    await page.clock.fastForward(60_000);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("565.50");
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");

    stage = "night2";
    await page.clock.fastForward(60_000);
    await expect(cardEl.getByTestId("futures-price")).toHaveText("567.10");
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(flow.getByTestId("futures-night-no-flow")).toHaveText("야간 수급 없음");
  });
});

test.describe("2413 AC4·AC5·AC7: 주간 중 야간 토글", () => {
  test.use({ clockStart: "20261110103000", viewport: { width: 1440, height: 900 } });

  test("주간에 야간을 고르면 패널과 현황은 어젯밤 야간 마감과 수급 없음을 보이고 카드는 주간을 유지한다", async ({ page, scenario }, testInfo) => {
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
    await expect(cardEl.getByTestId("futures-price")).toHaveText("566.80");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "provisional");

    await cardEl.click();
    const flow = card(page, "누적 순매수");
    const sessionGroup = flow.getByRole("group", { name: "세션" });
    await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");

    await sessionGroup.getByRole("button", { name: "야간", exact: true }).click();
    await expect(sessionGroup.getByRole("button", { name: "야간", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(flow.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "nightClosed");
    await expect(flow.getByTestId("futures-night-no-flow")).toHaveText("야간 수급 없음");
    const nightTicks = await flow.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(nightTicks[0]).toBe("18:00");
    expect(nightTicks).toContain("00:00");
    expect(nightTicks.at(-1)).toBe("06:00");

    const status = page.getByTestId("market-status");
    await expect(status.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "nightClosed");
    await expect(status.getByTestId("futures-status-no-flow")).toHaveText("야간 수급 없음");
    await expect(status).not.toContainText("0억");
    await expect(status).not.toContainText("0계약");
    await expect(status.locator('[data-stat="basis"] b')).toHaveText("—");
    await expect(status.locator('[data-stat="openInterest"] b')).toHaveText("310,200");
    await expect(status.locator('[data-stat="volume"] b')).toHaveText("42,150");

    await expect(cardEl.getByTestId("futures-price")).toHaveText("566.80");
    await expect(cardEl.locator("[data-futures-status]")).toHaveAttribute("data-futures-status", "provisional");

    await section(page, "top").screenshot({ path: testInfo.outputPath("day-toggle-night.png") });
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
      await expect(cardEl.getByTestId("futures-foreign")).not.toHaveAttribute("data-night-waiting", "true");
      await expect(cardEl.getByTestId("futures-foreign")).not.toContainText("야간 대기");

      await cardEl.click();
      const sessionGroup = card(page, "누적 순매수").getByRole("group", { name: "세션" });
      await expect(sessionGroup.getByRole("button", { name: "주간", exact: true })).toHaveAttribute("aria-pressed", "true");
    });
  });
}
