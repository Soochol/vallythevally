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
