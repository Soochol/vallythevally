import type { Locator, Page } from "@playwright/test";
import { PHONE } from "./phone";
import { marketOverviewBaseline, serveMarketRankings } from "./fixtures/market-data";
import { featuredRows, main, marketCol, periodGroup, revealCard, rotationMap, section } from "./fixtures/market-page";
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
      pageBg: read("--page-bg"),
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

test("등락 구획은 9구간 종목 수와 비율, 이동평균선 위 비율, KRX·NXT 거래대금 비중을 보인다", async ({ page }) => {
  await page.goto("/");
  const breadth = section(page, "breadth");
  await expect(breadth.locator(".wl-buckets li")).toHaveCount(9);
  await expect(breadth.locator(".wl-total")).toHaveText("전체 2,200종목");
  const bucket = breadth.locator('.wl-buckets li[data-bucket="+0.5~+2%"]');
  await expect(bucket.locator("b")).toHaveText("560");
  await expect(bucket.locator("small")).toHaveText("25.5%");
  for (const [ma, share] of [["ma5", "62.4%"], ["ma20", "58.6%"], ["ma60", "54.1%"], ["ma200", "49.8%"]] as const) {
    await expect(breadth.locator(`.wl-averages li[data-ma="${ma}"] b`)).toHaveText(share);
  }
  await expect(breadth.getByTestId("venue-share")).toContainText("82.1%");
  await expect(breadth.getByTestId("venue-share")).toContainText("17.9%");
});

test("특징 종목을 누르면 차트가 그 종목으로 바뀐다", async ({ page }) => {
  await page.goto("/");
  await section(page, "breadth").scrollIntoViewIfNeeded();
  const first = featuredRows(page).first();
  const code = await first.getAttribute("data-code");
  await first.click();
  await expect(page).toHaveURL(/\/chart$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", new RegExp(`^칸 1: ${code}`));
});

test("주체별 매매 종목의 기간을 바꾸면 그 기간의 합계 목록과 주체 금액으로 바뀌고, 하루치 등락률은 1일에만 보인다", async ({ page, scenario }) => {
  await page.goto("/");
  const leaders = section(page, "leaders");
  await leaders.scrollIntoViewIfNeeded();
  const span = leaders.getByRole("group", { name: "매매 기간" });
  expect(await span.getByRole("button").allTextContents()).toEqual(["1일", "3일", "5일", "10일", "20일"]);
  const firstBought = leaders.locator('.iv-market[data-market="kospi"] .iv-leader[data-side="buy"]').first();
  await expect(firstBought).toContainText("1,200억");
  await expect(firstBought.locator(".iv-leader-rate")).toHaveCount(1);
  const oneDayAmount = await leaders.locator('.iv-whole[data-line="foreign"] b').innerText();

  await span.getByRole("button", { name: "3일", exact: true }).click();
  await expect(firstBought).toContainText("3,600억");
  await expect(leaders.locator(".iv-leader-rate")).toHaveCount(0);
  await expect(leaders.locator('.iv-whole[data-line="foreign"] b')).not.toHaveText(oneDayAmount);
  await expect(leaders.locator(".mk-section-lead")).toContainText("최근 3거래일 동안");

  await leaders.locator('.iv-whole[data-line="privateFund"]').click();
  await expect
    .poll(() => scenario.requests.some((request) => request.url().includes("/api/market-overview/net-leaders?investor=privateFund&period=3")))
    .toBe(true);
  await expect(span.getByRole("button", { name: "3일", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("주요 공시는 공시 원문 새 탭 링크를 두고 유형을 거른 뒤 종목을 누르면 차트가 그 종목으로 바뀐다", async ({ page }) => {
  await page.goto("/");
  const disclosures = section(page, "disclosures");
  const source = disclosures.getByRole("link", { name: "SK하이닉스 공시 원문, 새 탭" });
  await expect(source).toHaveAttribute("href", "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261109000101");
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("rel", "noopener noreferrer");

  await disclosures.getByRole("group", { name: "공시 유형 필터" }).getByRole("button", { name: /^실적/ }).click();
  await disclosures.locator('.mk-disc-item[data-code="196170"] .mk-disc-row').click();
  await expect(page).toHaveURL(/\/chart$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 알테오젠/);
});

test("다크와 라이트에서 카드 면이 없고 안쪽 면·점 테두리가 페이지 바탕색과 같으며 가로 넘침이 없다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", { body: proWithSinglePointTheme() });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  for (const [theme, mode] of [["editorial-dark", "dark"], ["editorial-light", "light"]] as const) {
    if (theme !== "editorial-dark") {
      await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
      await page.reload();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    const tokens = await resolveTokens(page);
    expect(tokens.bg, `${theme} bg differs from surface`).not.toBe(tokens.surface);
    const pageSurface = await main(page).evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(pageSurface, `${theme} page`).toBe(tokens.pageBg);

    for (const col of MARKET_COLS) {
      const colCard = marketCol(page, col);
      await expect(colCard.locator('.mk-mcol-plot[data-kind="level"] .mk-lines-plot')).toBeVisible();
      await expect(colCard.locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-plot')).toBeVisible();
      await expect(colCard, `${theme} ${col} card`).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expectSurfaceOrTransparent(colCard.locator('.mk-mcol-plot[data-kind="level"]'), pageSurface, `${theme} ${col} level`);
      await expectSurfaceOrTransparent(colCard.locator('.mk-mcol-plot[data-kind="flow"]'), pageSurface, `${theme} ${col} flow`);
      await expectSurfaceOrTransparent(colCard.locator(".mk-lines-plot"), pageSurface, `${theme} ${col} lines-plot`);
      await expectSurfaceOrTransparent(colCard.locator(".mk-mcol-box"), pageSurface, `${theme} ${col} box`);
      await expectStrokeEquals(colCard.locator(".mk-line-end"), pageSurface, `${theme} ${col} line-end`);
    }

    const futuresSession = marketCol(page, "futures").locator(".mk-futures-session");
    await expect(futuresSession).toBeVisible();
    await expect(futuresSession).toHaveCSS("border-top-width", "0px");
    await expect(futuresSession.locator(".page-plate")).toBeVisible();

    const credit = await revealCard(page, "신용융자 잔고");
    await expect(credit.locator(".mk-lines-plot").first()).toBeVisible();
    await expect(credit, `${theme} credit card`).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expectSurfaceOrTransparent(credit.locator(".mk-lines-plot"), pageSurface, `${theme} credit plot`);

    const rotation = rotationMap(page);
    await rotation.scrollIntoViewIfNeeded();
    await expect(rotation.locator(".rt-mark[data-code]")).toHaveCount(4);
    await expectSurfaceOrTransparent(rotation, pageSurface, `${theme} rotation`);
    await expectStrokeEquals(rotation.locator(".rt-head"), pageSurface, `${theme} rotation head`);
    await expectStrokeEquals(rotation.locator(".rt-label"), pageSurface, `${theme} rotation label`);

    const breadth = section(page, "breadth");
    await breadth.scrollIntoViewIfNeeded();
    await expect(featuredRows(page).first()).toBeVisible();
    await page.mouse.move(0, 0);
    await expectSurfaceOrTransparent(breadth.locator(".wl-buckets li, .wl-featured, .wl-stock"), pageSurface, `${theme} breadth`);
    await featuredRows(page).first().hover();
    await expect(featuredRows(page).first()).toHaveCSS("background-color", tokens.hover);
    await expectSurfaceOrTransparent(section(page, "leaders").locator("section.iv-market"), pageSurface, `${theme} leaders`);
    await expect(section(page, "leaders").getByRole("button", { name: /^기관 전체/ })).toHaveCSS("background-color", TRANSPARENT);
    await page.mouse.move(0, 0);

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
  await page.goto("/");
  await periodGroup(page).getByRole("button", { name: "60일", exact: true }).click();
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

test("시장 카드 그래프 간격, 종목 분포와 구간 숫자의 같은 축, 1440·1024·390 가로 폭을 지킨다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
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

  const breadth = section(page, "breadth");
  await breadth.scrollIntoViewIfNeeded();
  const wall = breadth.locator("canvas.home-swarm");
  await expect(wall).toBeVisible();
  const [wallBox, countBox, averageBox] = [(await wall.boundingBox())!, (await breadth.locator('.wl-buckets li[data-bucket="-0.5~+0.5%"]').boundingBox())!, (await breadth.locator(".wl-averages b").first().boundingBox())!];
  expect(wallBox.height).toBeGreaterThan(64);
  expect(Math.abs(countBox.x + countBox.width / 2 - (wallBox.x + wallBox.width / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(averageBox.x - wallBox.x)).toBeLessThanOrEqual(1);

  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(desktopOverflow).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1024, height: 900 });
  await breadth.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await wall.boundingBox())!.width).toBeLessThanOrEqual(1024);
  const tabletOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(tabletOverflow, "1024x900").toBeLessThanOrEqual(0);

  await page.setViewportSize(PHONE.viewport);
  await page.goto("/market");
  await page.getByTestId("phone-view-row").getByRole("tab", { name: "등락", exact: true }).click();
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
