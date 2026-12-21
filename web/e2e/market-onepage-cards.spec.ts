import type { Locator, Page } from "@playwright/test";
import { PHONE } from "./phone";
import { marketOverviewBaseline, SECTOR_NAMES } from "./fixtures/market-data";
import { card, main, marketCol, revealCard, section } from "./fixtures/market-page";
import { cell, expect, test } from "./harness";

const MARKET_COLS = ["kospi", "kosdaq", "futures"] as const;
const TRANSPARENT = "rgba(0, 0, 0, 0)";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const isoDayFrom = (baseIso: string, offset: number): string => {
  const base = Date.parse(`${baseIso}T00:00:00Z`);
  return new Date(base + offset * 86_400_000).toISOString().slice(0, 10);
};

async function resolveTokens(page: Page) {
  return page.evaluate(() => {
    const read = (token: string): string => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = `var(${token})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    };
    return {
      bg: read("--bg"),
      surface: read("--surface"),
      hover: read("--hover"),
      accentSoft: read("--accent-soft"),
    };
  });
}

async function expectSurfaceOrTransparent(locator: Locator, surface: string, label: string) {
  const backgrounds = await locator.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
  expect(backgrounds.length, `${label} count`).toBeGreaterThan(0);
  for (const background of backgrounds) {
    expect([TRANSPARENT, surface], label).toContain(background);
  }
}

async function expectStrokeEquals(locator: Locator, expected: string, label: string) {
  const strokes = await locator.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).stroke));
  expect(strokes.length, `${label} count`).toBeGreaterThan(0);
  for (const stroke of strokes) {
    expect(stroke, label).toBe(expected);
  }
}

function proWithSinglePointTheme(): Record<string, unknown> {
  const reply = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET");
  if (reply === null || !isRecord(reply.body) || !isRecord(reply.body.rrg) || !isRecord(reply.body.rrg.value)) {
    throw new Error("pro baseline missing rrg value");
  }
  const themes = reply.body.rrg.value.themes;
  if (!Array.isArray(themes)) {
    throw new Error("pro baseline missing rrg themes");
  }
  return {
    ...reply.body,
    rrg: {
      ...reply.body.rrg,
      value: {
        ...reply.body.rrg.value,
        themes: themes.map((item) =>
          isRecord(item) && item.code === "304" && Array.isArray(item.points)
            ? { ...item, points: item.points.slice(-1) }
            : item,
        ),
      },
    },
  };
}

function partialFuturesFlow60(): Record<string, unknown> {
  const reply = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=60"), "GET");
  if (reply === null || !isRecord(reply.body)) {
    throw new Error("flow baseline missing body");
  }
  const sixtyDates = Array.from({ length: 60 }, (_, idx) => isoDayFrom("2026-08-20", idx));
  const investors = sixtyDates.map((date, idx) => ({
    date,
    individualEok: -20 + (idx % 5) * 10,
    foreignEok: 30 + (idx % 3) * 15,
    institutionEok: -10 - (idx % 4) * 5,
  }));
  const days = sixtyDates.slice(-12).map((date, idx) => ({
    date,
    foreignEok: (idx % 2 === 0 ? 1 : -1) * (150 + idx * 10),
    institutionEok: (idx % 2 === 0 ? -1 : 1) * (90 + idx * 5),
    individualEok: (idx % 2 === 0 ? -1 : 1) * (60 + idx * 5),
    foreignContracts: (idx % 2 === 0 ? 1 : -1) * (250 + idx * 12),
    institutionContracts: (idx % 2 === 0 ? -1 : 1) * (150 + idx * 8),
    individualContracts: (idx % 2 === 0 ? -1 : 1) * (100 + idx * 4),
  }));
  return {
    ...reply.body,
    investors: { status: "ok", value: investors },
    futures: { status: "ok", value: { index: "kospi200", coverageDays: 12, days } },
  };
}

test("등락 종목은 9구간 분포를 보이고 구간을 누르면 개수가 읽히며 KRX·NXT 거래대금 비중을 보인다", async ({ page }) => {
  await page.goto("/market");
  const xray = await revealCard(page, "등락 종목");
  await expect(xray.locator(".mk-hist-col")).toHaveCount(9);
  await xray.locator('.mk-hist-col[data-bucket="+0.5~+2%"] button').click();
  await expect(xray.getByTestId("histogram-readout")).toContainText("+0.5~+2%");
  await expect(xray.locator('.mk-venue-item[data-venue="krx"]')).toContainText("82.1%");
  await expect(xray.locator('.mk-venue-item[data-venue="nxt"]')).toContainText("17.9%");
});

test("이동평균선 위 종목은 5·20·60·200일선 비율을 보이고 20일선 추이를 그린다", async ({ page }) => {
  await page.goto("/market");
  const maThrust = await revealCard(page, "이동평균선 위 종목");
  for (const ma of ["ma5", "ma20", "ma60", "ma200"]) await expect(maThrust.locator(`[data-ma="${ma}"]`)).toBeVisible();
  await expect(maThrust.locator(".mk-ma-path")).toHaveAttribute("d", /^M/);
});

test("순환 지도는 사분면 바탕 없이 모서리 이름과 기본 3개 궤적·회색 점을 그리고 목록 줄을 누르면 그 궤적으로 바뀐다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealCard(page, "순환 지도");
  await expect(rrg.locator(".mk-rrg-svg")).toBeVisible();
  await expect(rrg.locator(".mk-rrg-bg")).toHaveCount(0);
  await expect(rrg.locator(".mk-rrg-quad-pill")).toHaveCount(0);
  await expect(rrg.getByTestId("rrg-tooltip")).toHaveCount(0);
  for (const [quadrant, label] of [["improving", "강해지는 중"], ["leading", "주도"], ["lagging", "소외"], ["weakening", "힘 빠지는 중"]] as const) {
    await expect(rrg.locator(`.mk-rrg-quad-text[data-quadrant="${quadrant}"]`)).toHaveText(label);
    await expect(rrg.locator(`.mk-rrg-filter-btn[data-quadrant="${quadrant}"]`)).toContainText(label);
  }
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(1);

  const row = rrg.locator('.mk-rrg-row[data-code="304"]');
  await expect(row).toContainText("바이오 신약");
  await expect(row).toContainText("99.50");
  await expect(row).toContainText("101.30");
  await expect(row).toContainText("+1.42%");
  await row.click();
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(1);
  await expect(rrg.locator('.mk-rrg-series[data-code="304"]')).toBeVisible();
  await expect(row).toHaveAttribute("data-selected", "true");
  await expect(row).toHaveAttribute("aria-pressed", "true");
});

test("순환 지도 대상을 업종으로 바꾸면 업종 계열이 그려지고 업종 순위 표의 업종을 누르면 그 업종 궤적이 켜지고 목록 줄이 고른 상태가 된다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealCard(page, "순환 지도");
  await rrg.getByRole("group", { name: "순환 지도 대상" }).getByRole("button", { name: "업종" }).click();
  await expect(page).toHaveURL(/rrg=sectors/);
  await expect(rrg.locator('.mk-rrg-row[data-code="013"]')).toBeVisible();
  const [sector] = SECTOR_NAMES.kospi;
  await card(page, "업종 순위").getByRole("table", { name: "코스피 업종 순위" }).getByRole("button", { name: sector!, exact: true }).click();
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(1);
  await expect(rrg.locator('.mk-rrg-series[data-code="013"]')).toBeVisible();
  const selectedRow = rrg.locator('.mk-rrg-row[data-code="013"]');
  await expect(selectedRow).toContainText(sector!);
  await expect(selectedRow).toHaveAttribute("data-selected", "true");
  await expect(selectedRow).toHaveAttribute("aria-pressed", "true");
});

test("주요 공시는 공시 원문 새 탭 링크를 두고 유형을 거른 뒤 종목을 누르면 차트가 그 종목으로 바뀐다", async ({ page }) => {
  await page.goto("/market");
  const disclosures = section(page, "disclosures");
  const source = disclosures.getByRole("link", { name: "SK하이닉스 공시 원문, 새 탭" });
  await expect(source).toHaveAttribute("href", "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261109000101");
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("rel", "noopener noreferrer");

  await disclosures.getByRole("group", { name: "공시 유형 필터" }).getByRole("button", { name: /^실적/ }).click();
  await disclosures.locator('.mk-disc-item[data-code="196170"] .mk-disc-row').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 알테오젠/);
});

test("다크와 라이트에서 카드 안 회색 상자를 빼고 카드 바탕색과 같은 면·점 테두리를 쓰며 예외 조작부와 상태를 유지한다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", { body: proWithSinglePointTheme() });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  for (const [theme, mode] of [["editorial-dark", "dark"], ["editorial-light", "light"]] as const) {
    if (theme !== "editorial-dark") {
      await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
      await page.reload();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    const tokens = await resolveTokens(page);
    expect(tokens.bg, `${theme} bg differs from surface`).not.toBe(tokens.surface);

    for (const col of MARKET_COLS) {
      const colCard = marketCol(page, col);
      await expect(colCard.locator('.mk-mcol-plot[data-kind="level"] .mk-lines-plot')).toBeVisible();
      await expect(colCard.locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-plot')).toBeVisible();
      const cardSurface = await colCard.evaluate((node) => getComputedStyle(node).backgroundColor);
      expect(cardSurface, `${theme} ${col} card`).toBe(tokens.surface);
      await expectSurfaceOrTransparent(colCard.locator('.mk-mcol-plot[data-kind="level"]'), cardSurface, `${theme} ${col} level`);
      await expectSurfaceOrTransparent(colCard.locator('.mk-mcol-plot[data-kind="flow"]'), cardSurface, `${theme} ${col} flow`);
      await expectSurfaceOrTransparent(colCard.locator(".mk-lines-plot"), cardSurface, `${theme} ${col} lines-plot`);
      await expectSurfaceOrTransparent(colCard.locator(".mk-mcol-box"), cardSurface, `${theme} ${col} box`);
      await expectStrokeEquals(colCard.locator(".mk-line-end"), cardSurface, `${theme} ${col} line-end`);
    }

    const futuresSession = marketCol(page, "futures").locator(".mk-futures-session");
    await expect(futuresSession).toBeVisible();
    await expect(futuresSession).toHaveCSS("background-color", tokens.bg);

    const credit = await revealCard(page, "신용융자 잔고");
    await expect(credit.locator(".mk-lines-plot").first()).toBeVisible();
    const creditSurface = await credit.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(creditSurface, `${theme} credit card`).toBe(tokens.surface);
    await expectSurfaceOrTransparent(credit.locator(".mk-lines-plot"), creditSurface, `${theme} credit plot`);

    const rrg = await revealCard(page, "순환 지도");
    await expect(rrg.locator(".mk-rrg-plot-wrap")).toBeVisible();
    await expect(rrg.locator(".mk-rrg-list")).toBeVisible();
    await expect(rrg.locator(".mk-rrg-head")).toHaveCount(1);
    await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(2);
    await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(1);
    const rrgSurface = await rrg.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(rrgSurface, `${theme} rrg card`).toBe(tokens.surface);
    await expectSurfaceOrTransparent(rrg.locator(".mk-rrg-plot-wrap"), rrgSurface, `${theme} rrg plot`);
    await expectSurfaceOrTransparent(rrg.locator(".mk-rrg-list"), rrgSurface, `${theme} rrg list`);
    await expectStrokeEquals(rrg.locator('.mk-rrg-dot:not([data-start="true"])'), rrgSurface, `${theme} rrg dot`);
    await expectStrokeEquals(rrg.locator(".mk-rrg-head"), rrgSurface, `${theme} rrg head`);
    await expectStrokeEquals(rrg.locator(".mk-rrg-arrow"), rrgSurface, `${theme} rrg arrow`);
    await expectStrokeEquals(rrg.locator(".mk-rrg-node-label"), rrgSurface, `${theme} rrg label`);
    await expectStrokeEquals(rrg.locator(".mk-rrg-rest"), rrgSurface, `${theme} rrg rest`);

    const xray = await revealCard(page, "등락 종목");
    const histBtn = xray.locator(".mk-hist-btn").first();
    await expect(histBtn).toBeVisible();
    await page.mouse.move(0, 0);
    const xraySurface = await xray.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(xraySurface, `${theme} xray card`).toBe(tokens.surface);
    await expectSurfaceOrTransparent(xray.locator(".mk-hist-btn"), xraySurface, `${theme} hist rest`);
    await histBtn.hover();
    await expect(histBtn).toHaveCSS("background-color", tokens.hover);
    await histBtn.click();
    await expect(histBtn).toHaveAttribute("aria-pressed", "true");
    await expect(histBtn).toHaveCSS("background-color", tokens.accentSoft);
    await histBtn.click();
    await expect(histBtn).toHaveAttribute("aria-pressed", "false");
    await page.mouse.move(0, 0);

    const ma = await revealCard(page, "이동평균선 위 종목");
    await expect(ma.locator(".mk-ma-gauge").first()).toBeVisible();
    await expect(ma.locator(".mk-ma-spark")).toBeVisible();
    const maSurface = await ma.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(maSurface, `${theme} ma card`).toBe(tokens.surface);
    await expectSurfaceOrTransparent(ma.locator(".mk-ma-gauge"), maSurface, `${theme} ma gauge`);
    await expectSurfaceOrTransparent(ma.locator(".mk-ma-spark"), maSurface, `${theme} ma spark`);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${theme} overflow`).toBeLessThanOrEqual(0);
  }
});

test("선물 기간 보기의 수집 전 공백 띠는 다크와 라이트에서 --hover 채움을 유지한다", async ({ page, scenario }) => {
  scenario.reply(
    (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi" && url.searchParams.get("period") === "60",
    { body: partialFuturesFlow60() },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  await main(page).locator(".mk-bar").getByRole("group", { name: "기간" }).getByRole("button", { name: "60일", exact: true }).click();
  const voidBand = marketCol(page, "futures").locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-void-band[data-void-band]');
  await expect(voidBand).toBeVisible();

  for (const mode of ["dark", "light"] as const) {
    await page.evaluate((next) => {
      document.documentElement.dataset.theme = next;
    }, mode);
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    const tokens = await resolveTokens(page);
    await expect(voidBand).toHaveCSS("fill", tokens.hover);
  }
});

test("시장 카드 그래프 간격, 등락 막대 신장, 이동평균선 왼쪽 기준선과 1440·1024·390 반응형 높이를 지킨다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  for (const col of MARKET_COLS) {
    const colCard = marketCol(page, col);
    const levelPlot = colCard.locator('.mk-mcol-plot[data-kind="level"]');
    const flowPlot = colCard.locator('.mk-mcol-plot[data-kind="flow"]');
    await expect(levelPlot.locator(".mk-lines-plot")).toBeVisible();
    await expect(flowPlot.locator(".mk-lines-plot")).toBeVisible();
    const [levelBox, flowBox] = [(await levelPlot.boundingBox())!, (await flowPlot.boundingBox())!];
    const plotGap = flowBox.y - (levelBox.y + levelBox.height);
    expect(plotGap, col).toBeGreaterThanOrEqual(11.5);
    expect(plotGap, col).toBeLessThanOrEqual(12.5);
  }

  const xray = await revealCard(page, "등락 종목");
  const ma = await revealCard(page, "이동평균선 위 종목");
  await expect(xray.locator(".mk-hist-btn").first()).toBeVisible();
  await expect(ma.locator(".mk-ma-gauge-top span").first()).toBeVisible();
  await expect(ma.locator(".mk-ma-spark-head span").first()).toBeVisible();
  const [trackBox, btnBox, shareBox] = await Promise.all([
    xray.locator(".mk-hist-track").first().boundingBox(),
    xray.locator(".mk-hist-btn").first().boundingBox(),
    xray.locator(".mk-hist-share").first().boundingBox(),
  ]);
  expect(trackBox!.height).toBeGreaterThan(64);
  const desktopBarHeights = await xray.locator(".mk-hist-track i").evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().height),
  );
  expect(Math.max(...desktopBarHeights)).toBeGreaterThan(0);
  const bottomInset = btnBox!.y + btnBox!.height - (shareBox!.y + shareBox!.height);
  expect(bottomInset).toBeGreaterThanOrEqual(0);
  expect(bottomInset).toBeLessThanOrEqual(8);

  const [titleBox, gaugeLabelBox, sparkLabelBox] = await Promise.all([
    ma.locator(".mk-card-head h3").boundingBox(),
    ma.locator(".mk-ma-gauge-top span").first().boundingBox(),
    ma.locator(".mk-ma-spark-head span").first().boundingBox(),
  ]);
  expect(Math.abs(gaugeLabelBox!.x - titleBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(sparkLabelBox!.x - titleBox!.x)).toBeLessThanOrEqual(1);

  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(desktopOverflow).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1024, height: 900 });
  const responsiveXray = await revealCard(page, "등락 종목");
  await expect(responsiveXray.locator(".mk-hist-btn").first()).toBeVisible();
  await expect.poll(async () => {
    const heights = await responsiveXray.locator(".mk-hist-track i").evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height),
    );
    return Math.max(0, ...heights);
  }).toBeGreaterThan(0);
  const tabletOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(tabletOverflow, "1024x900").toBeLessThanOrEqual(0);

  await page.setViewportSize(PHONE.viewport);
  await page.getByRole("tablist", { name: "시장 종합 하단 메뉴" }).getByRole("tab", { name: "등락 · 공시", exact: true }).click();
  const phoneBreadth = page.getByTestId("phone-breadth-distribution");
  await expect(phoneBreadth).toBeVisible();
  await expect(phoneBreadth.getByTestId("phone-breadth-tick")).toHaveCount(8);
  const phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(phoneOverflow, "390x844").toBeLessThanOrEqual(0);
});

test("390×844에서 카드 오류의 다시 시도 단추 높이가 44px 이상이다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({
    status: 503,
    body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } },
  }));
  await page.setViewportSize(PHONE.viewport);
  await page.goto("/market");
  const turnover = page.getByTestId("phone-market-turnover");
  await turnover.scrollIntoViewIfNeeded();
  const retry = turnover.getByRole("button", { name: "다시 시도", exact: true }).first();
  await expect(retry).toBeVisible();
  expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await expect(turnover.getByRole("alert").first()).toBeVisible();
});
