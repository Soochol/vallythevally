import { indexCardWithInvestors, indexCardWithoutBreadth, marketOverviewBaseline } from "./fixtures/market-data";
import { card, main, marketCol, revealCard, section } from "./fixtures/market-page";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, test } from "./harness";

const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const numbersOf = (path: string) => [...path.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));

test("scope=kosdaq 쿼리로 열어도 코스피·코스닥·선물 3열 카드가 모두 정상 표시된다", async ({ page }) => {
  await page.goto("/market?scope=kosdaq");
  await expect(marketCol(page, "kospi").getByTestId("index-level")).toHaveText("2,650.12");
  await expect(marketCol(page, "kospi").getByTestId("card-status").locator('[data-stat="rising"] b')).toHaveText("520");
  await expect(marketCol(page, "kosdaq").getByTestId("index-level")).toHaveText("850.50");
  await expect(marketCol(page, "kosdaq").getByTestId("card-status").locator('[data-stat="rising"] b')).toHaveText("800");
  await expect(marketCol(page, "futures").getByTestId("futures-price")).toHaveText("562.45");
});

test.describe("장 초반 09:36", () => {
  test.use({ clockStart: "20261109093600", viewport: { width: 1440, height: 900 } });

  test("오늘 누적 순매수 그래프는 남은 정규장 시간을 오른쪽 띠로 접고 끝점과 겹치지 않는 시각 축을 그린다", async ({ page, scenario }) => {
    const openAt = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
    const points = Array.from({ length: 37 }, (_, minute) => ({
      at: openAt + minute * 60,
      individualEok: Math.round(minute * 14 + Math.sin(minute / 4) * 35),
      foreignEok: Math.round(-minute * 10 - Math.cos(minute / 5) * 25),
      institutionEok: Math.round(-minute * 4 + Math.sin(minute / 3) * 20),
      programEok: Math.round(minute * 3),
    }));
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      {
        body: {
          context: { market: "kospi", phase: "regular", receivedAt: openAt + 36 * 60, source: "kiwoom" },
          day: "2026-11-09",
          points,
        },
      },
    );

    await page.goto("/market");
    const kospi = marketCol(page, "kospi");
    const levelPlot = kospi.locator('.mk-mcol-plot[data-kind="level"]');
    const flowPlot = kospi.locator('.mk-mcol-plot[data-kind="flow"]');
    await expect(levelPlot.locator('[data-end-dot="level"]')).toBeVisible();
    await expect(flowPlot.locator('[data-end-dot="foreign"]')).toBeVisible();

    await expect(levelPlot.locator("[data-time-fold-band]")).toHaveCount(1);
    await expect(flowPlot.locator("[data-time-fold-band]")).toHaveCount(1);
    await expect(levelPlot.locator("[data-time-fold-rule]")).toHaveCount(1);
    await expect(flowPlot.locator("[data-time-fold-rule]")).toHaveCount(1);

    const xAxis = kospi.locator('.mk-lines-xaxis[data-mode="intraday"]');
    const ticks = await xAxis.locator("[data-time-tick]").allTextContents();
    expect(ticks[0]).toBe("08:00");
    expect(ticks.at(-1)).toBe("20:00");
    await expect(xAxis.locator("[data-time-fold]")).toHaveText("⋯");

    const labelBoxes = await xAxis
      .locator("li")
      .evaluateAll((nodes) =>
        nodes
          .map((node) => node.getBoundingClientRect())
          .map((box) => ({ left: box.left, right: box.right }))
          .sort((a, b) => a.left - b.left),
      );
    for (let i = 1; i < labelBoxes.length; i++) {
      expect(labelBoxes[i - 1]!.right).toBeLessThanOrEqual(labelBoxes[i]!.left);
    }

    for (const key of ["level", "foreign", "institution", "individual"] as const) {
      await expect(kospi.locator(`circle[data-end-dot="${key}"]`)).toHaveCount(1);
    }
    const levelCx = Number(await kospi.locator('circle[data-end-dot="level"]').getAttribute("cx"));
    const foreignCx = Number(await kospi.locator('circle[data-end-dot="foreign"]').getAttribute("cx"));
    expect(Math.abs(levelCx - foreignCx)).toBeLessThanOrEqual(0.5);

    await section(page, "top").screenshot({ path: test.info().outputPath("flow-today-folded.png") });

    const pointer = flowPlot.getByTestId("flow-pointer");
    const pointerBox = (await pointer.boundingBox())!;
    await expect(kospi.getByTestId("card-hover-at")).toHaveText("");

    await page.mouse.move(pointerBox.x + pointerBox.width * 0.25, pointerBox.y + pointerBox.height / 2);
    await expect(flowPlot.locator(".mk-lines-cursor")).toBeVisible();
    await expect(kospi.getByTestId("card-hover-at")).toHaveText(/^09:[0-2]\d$/);

    await page.mouse.move(pointerBox.x + pointerBox.width - 10, pointerBox.y + pointerBox.height / 2);
    await expect(kospi.locator(".mk-lines-cursor")).toHaveCount(0);
    await expect(kospi.getByTestId("card-hover-at")).toHaveText("");
  });
});

test.describe("장 마감 15:30", () => {
  test.use({ clockStart: "20261109153000", viewport: { width: 1440, height: 900 } });

  test("코스피 카드의 오늘 지수 선은 하루치 정규장 분봉을 08:00~20:00 축의 정규장 구간에 그려 지수 칸 높이 안에서 오르내린다", async ({ page }) => {
    await page.goto("/market");
    const levelPlot = marketCol(page, "kospi").locator('.mk-mcol-plot[data-kind="level"]');
    const path = levelPlot.locator('.mk-line[data-line="level"]');
    await expect(path).toHaveAttribute("d", /^M/);
    const plotBox = (await levelPlot.boundingBox())!;
    const foldBandX = Number(await levelPlot.locator("[data-time-fold-band]").getAttribute("x"));
    const points = numbersOf((await path.getAttribute("d"))!);
    const [first, last] = [points[0]!, points.at(-1)!];
    const ys = points.map((point) => point.y);
    expect(points.length).toBeGreaterThan(300);
    expect(first.x).toBeGreaterThan(10);
    expect(Math.abs(last.x - foldBandX)).toBeLessThanOrEqual(1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(8);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(Math.ceil(plotBox.height));
    await marketCol(page, "kospi").screenshot({ path: test.info().outputPath("kospi-card-full-day.png") });
  });
});

test("코스피 카드의 지수 칸 축은 카드 머리의 지수 값과 같은 자리 수준이다", async ({ page }) => {
  await page.goto("/market");
  const kospi = marketCol(page, "kospi");
  await expect(kospi.getByTestId("index-level")).toHaveText("2,650.12");
  const level = await kospi.getByTestId("index-level").innerText();
  const levelPlot = kospi.locator('.mk-mcol-plot[data-kind="level"]');
  await expect(levelPlot.locator('.mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
  const ticks = (await levelPlot.locator(".mk-lines-yaxis li").allTextContents()).slice(0, 2).map((text) => Number(text.replaceAll(",", "")));
  const cardLevel = Number(level.replaceAll(",", ""));
  for (const tick of ticks) expect(Math.abs(tick - cardLevel) / cardLevel).toBeLessThan(0.05);
  await section(page, "top").screenshot({ path: test.info().outputPath("top-section.png") });
});

test("지수 봉을 받지 못해도 누적선은 그리고 지수 선만 비운다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/bars", { status: 503, body: { error: { code: "kiwoom_unavailable", message: "지연", reason: null, retryAt: null, manualActionRequired: false } } });
  await page.goto("/market");
  const kospi = marketCol(page, "kospi");
  await expect(kospi.getByRole("img", { name: "코스피 오늘 누적 순매수" })).toBeVisible();
  await expect(kospi.getByText("지수 선을 받지 못했습니다")).toHaveCount(1);
  await expect(kospi.locator('.mk-line[data-line="level"]')).toHaveCount(0);
  await expect(kospi.getByRole("alert")).toHaveCount(0);
});

test("지수 종목 수가 없어도 지수와 거래대금은 정상이고 카드 현황의 종목 수와 상·하한가는 빈 값이다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi", { body: indexCardWithoutBreadth("kospi") });
  await page.goto("/market");
  const kospi = marketCol(page, "kospi");
  await expect(kospi.getByTestId("index-level")).toHaveText("2,650.12");
  const status = kospi.getByTestId("card-status");
  for (const id of ["rising", "flat", "falling"] as const) {
    await expect(status.locator(`[data-stat="${id}"] b`)).toHaveText("-");
  }
  for (const id of ["upperLimit", "lowerLimit"] as const) {
    await expect(status.locator(`[data-stat="${id}"]`)).toHaveText("-");
  }
  await expect(status.locator('[data-stat="tradeValue"] b')).toHaveText("8.5조");
  await expect(section(page, "top").locator(".mk-breadth-ratio")).toHaveCount(0);
});

test("직전 영업일 스냅샷 응답은 카드 머리·누적 그래프·등락 종목에 MM/DD 마감 기준 배지를 보이고 실시간에는 숨긴다", async ({ page, scenario }) => {
  const derivedBase = marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!.body as { venueShare: { status: "ok"; value: Record<string, unknown> } };
  const intradayBase = (market: "kospi" | "kosdaq") =>
    marketOverviewBaseline(new URL(`http://host/api/market-overview/flow/intraday?market=${market}`), "GET")!.body as Record<string, unknown>;
  scenario.reply((url) => url.pathname === "/api/market-overview/derived", {
    body: { ...derivedBase, phase: "closed", venueShare: { status: "ok", value: { ...derivedBase.venueShare.value, snapshotDay: "2026-11-06" } } },
  });
  for (const market of ["kospi", "kosdaq"] as const) {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === market,
      { body: { ...intradayBase(market), day: "2026-11-06", snapshotDay: "2026-11-06" } },
    );
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  const kospi = marketCol(page, "kospi");
  await expect(kospi.getByTestId("snapshot-fallback-badge").locator(".ui-badge")).toHaveText("11/06 마감 기준");
  await expect(kospi.getByRole("img", { name: "코스피 11/06 마감 기준 누적 순매수" })).toBeVisible();
  const xrayBadge = (await revealCard(page, "등락 종목")).getByTestId("snapshot-fallback-badge");
  await expect(xrayBadge.locator(".ui-badge")).toHaveText("11/06 마감 기준");
  await expect(xrayBadge.locator(".ui-badge")).toHaveAttribute("data-tone", "warning");

  scenario.reply((url) => url.pathname === "/api/market-overview/derived", { body: derivedBase });
  for (const market of ["kospi", "kosdaq"] as const) {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === market,
      { body: intradayBase(market) },
    );
  }
  await page.reload();
  await expect(kospi.getByRole("img", { name: "코스피 오늘 누적 순매수" })).toBeVisible();
  await expect(section(page, "top").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
  await expect((await revealCard(page, "등락 종목")).locator('.mk-venue-item[data-venue="krx"]')).toContainText("82.1%");
  await expect(card(page, "등락 종목").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
});

test("장전(08:00~09:00)에는 지수 카드·등락 종목·거래대금에 NXT 장전 집계를 보이고 빈 현물 누적선 자리는 안내 문구 없이 비워 둔다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const preMarketIndex = (market: "kospi" | "kosdaq") => {
    const base = indexCardWithInvestors(market, { status: "ok", value: null }, "preMarket");
    if (base.index.status !== "ok") return base;
    return { ...base, index: { status: "ok" as const, value: { ...base.index.value, tradeValueEok: market === "kospi" ? 12_000 : 3_000, basis: "nxtPreMarket" as const } } };
  };
  for (const market of ["kospi", "kosdaq"] as const) {
    scenario.reply((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market, { body: preMarketIndex(market) });
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === market,
      { body: { context: { market, phase: "preMarket", receivedAt: 1_794_180_600, source: "kiwoom" }, day: "2026-11-09", points: [] } },
    );
  }
  const labels = ["≤-10%", "-10~-5%", "-5~-2%", "-2~-0.5%", "-0.5~+0.5%", "+0.5~+2%", "+2~+5%", "+5~+10%", "≥+10%"];
  scenario.reply((url) => url.pathname === "/api/market-overview/derived", {
    body: {
      scope: "all",
      phase: "preMarket",
      receivedAt: 1_794_180_600,
      histogramBasis: "nxtPreMarket",
      histogram: { status: "ok", value: labels.map((label, at) => ({ label, count: [2, 15, 48, 126, 60, 210, 102, 32, 6][at], sharePct: 10 })) },
      venueShare: { status: "ok", value: { krxTradeValueEok: 0, nxtTradeValueEok: 15_000, krxRatioPct: 0, nxtRatioPct: 100 } },
      maThrust: { status: "ok", value: { asOf: "2026-11-09", totalStocks: 601, above5Pct: 60, above20Pct: 55, above60Pct: 50, above200Pct: 45, history20d: [{ date: "2026-11-09", above20Pct: 55 }] } },
    },
  });
  scenario.reply((url) => url.pathname === "/api/market-overview/turnover", {
    body: {
      context: { market: "kospi", phase: "preMarket", receivedAt: 1_794_180_600, source: "kiwoom" },
      period: "20",
      basis: "nxtPreMarket",
      days: { status: "ok", value: [{ date: "2026-11-06", tradeValueEok: 82_000 }, { date: "2026-11-09", tradeValueEok: 12_000 }] },
    },
  });

  await page.goto("/market");
  const kospi = marketCol(page, "kospi");
  await expect(kospi.locator(".mk-premarket-tag")).toHaveText("NXT 장전");
  await expect(kospi.getByTestId("snapshot-fallback-badge")).toHaveCount(0);
  await expect(kospi.locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-empty-flow')).toHaveText("");
  for (const line of ["foreign", "institution", "individual"] as const) {
    await expect(kospi.locator(`.mk-mcol-legend [data-line="${line}"] b`)).toHaveText("—");
  }
  await expect(kospi.getByRole("alert")).toHaveCount(0);
  await expect(marketCol(page, "futures")).toContainText("코스피200 선물 주간 시세·수급은 08:45 개시 후 집계합니다");

  const xray = await revealCard(page, "등락 종목");
  await expect(xray.locator(".mk-card-basis")).toContainText("NXT 장전");
  await expect(xray).toContainText("NXT 대상 601종목");

  const turnover = await revealCard(page, "거래대금 추이");
  for (const market of ["코스피", "코스닥"]) {
    const column = turnover.getByRole("region", { name: market, exact: true });
    await expect(column.locator(".mk-part-head")).toContainText("NXT 장전");
    await expect(column.locator('li[data-today="true"]')).toHaveAttribute("aria-label", /NXT 장전/);
  }
});

test.describe("거래일 06:30 초기화 상태", () => {
  test.use({ clockStart: "20261109063000", viewport: { width: 1440, height: 900 } });

  test("06:00 초기화 뒤 표본이 없으면 전일 선·마감 기준 배지·안내 문구 없이 합계만 비운다", async ({ page, scenario }) => {
    const receivedAt = Date.parse("2026-11-09T06:30:00+09:00") / 1000;
    for (const market of ["kospi", "kosdaq"] as const) {
      scenario.reply(
        (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === market,
        { body: { context: { market, phase: "closed", receivedAt, source: "kiwoom" }, day: "2026-11-09", points: [] } },
      );
    }

    await page.goto("/market");
    const kospi = marketCol(page, "kospi");
    await expect(kospi.locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-empty-flow')).toHaveText("");
    await expect(kospi.locator(".mk-line")).toHaveCount(0);
    await expect(kospi.getByTestId("snapshot-fallback-badge")).toHaveCount(0);
    for (const line of ["foreign", "institution", "individual"] as const) {
      await expect(kospi.locator(`.mk-mcol-legend [data-line="${line}"] b`)).toHaveText("—");
    }
  });
});

test.describe("장전 08:05 표본", () => {
  test.use({ clockStart: "20261109080500", viewport: { width: 1440, height: 900 } });

  test("08:05 표본이 오면 KRX 분봉 없이도 08:00~20:00 축에 수급선만 그린다", async ({ page, scenario }) => {
    const t0800 = Date.parse("2026-11-09T08:00:00+09:00") / 1000;
    const t0805 = Date.parse("2026-11-09T08:05:00+09:00") / 1000;
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      {
        body: {
          context: { market: "kospi", phase: "preMarket", receivedAt: t0805, source: "kiwoom" },
          day: "2026-11-09",
          points: [
            { at: t0800, individualEok: 30, foreignEok: -20, institutionEok: -10, programEok: null },
            { at: t0805, individualEok: 80, foreignEok: -55, institutionEok: -25, programEok: null },
          ],
        },
      },
    );
    scenario.reply(
      (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "IDX:001" && url.searchParams.get("period") === "1m",
      { body: { symbol: "IDX:001", venue: null, period: "1m", bars: [], current: null, nextBefore: null, seq: null } },
    );

    await page.goto("/market");
    const kospi = marketCol(page, "kospi");
    await expect(kospi.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
    await expect(kospi.locator('.mk-mcol-plot[data-kind="level"] .mk-line[data-line="level"]')).toHaveCount(0);
    const ticks = await kospi.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(ticks[0]).toBe("08:00");
    expect(ticks.at(-1)).toBe("20:00");
  });
});

test.describe("장후 16:00 확장 표본", () => {
  test.use({ clockStart: "20261109160000", viewport: { width: 1440, height: 900 } });

  test("16:00 표본은 08:00~20:00 축에서 16:00까지 수급선을 그리고 지수 선은 09:00~15:30 구간에만 그린다", async ({ page, scenario }) => {
    const kst = (clock: string) => Date.parse(`2026-11-09T${clock}:00+09:00`) / 1000;
    const t0800 = kst("08:00");
    const flowPoints = Array.from({ length: 49 }, (_, step) => {
      const minute = step * 10;
      return {
        at: t0800 + minute * 60,
        individualEok: Math.round(step * 12),
        foreignEok: Math.round(-step * 8),
        institutionEok: Math.round(-step * 4),
        programEok: Math.round(step * 2),
      };
    });
    const makeBar = (t: number, c: number) => ({ t, o: c, h: c + 2, l: c - 2, c, v: 1_000 });
    const t0900 = kst("09:00");
    const regularBars = Array.from({ length: 40 }, (_, step) => makeBar(t0900 + step * 10 * 60, 2_630 + step * 0.5));
    const bars = [makeBar(kst("08:30"), 2_610), ...regularBars, makeBar(kst("16:00"), 2_680)];

    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      {
        body: {
          context: { market: "kospi", phase: "afterHours", receivedAt: kst("16:00"), source: "kiwoom" },
          day: "2026-11-09",
          points: flowPoints,
        },
      },
    );
    scenario.reply(
      (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "IDX:001" && url.searchParams.get("period") === "1m",
      { body: { symbol: "IDX:001", venue: null, period: "1m", bars, current: null, nextBefore: null, seq: null } },
    );

    await page.goto("/market");
    const kospi = marketCol(page, "kospi");
    const levelPath = kospi.locator('.mk-mcol-plot[data-kind="level"] .mk-line[data-line="level"]');
    const flowPath = kospi.locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="foreign"]');
    await expect(levelPath).toHaveAttribute("d", /^M/);
    await expect(flowPath).toHaveAttribute("d", /^M/);

    const ticks = await kospi.locator('.mk-lines-xaxis[data-mode="intraday"] [data-time-tick]').allTextContents();
    expect(ticks[0]).toBe("08:00");
    expect(ticks.at(-1)).toBe("20:00");

    const foldBandX = Number(await kospi.locator('.mk-mcol-plot[data-kind="flow"] [data-time-fold-band]').getAttribute("x"));
    const flowCoords = numbersOf((await flowPath.getAttribute("d"))!);
    const levelCoords = numbersOf((await levelPath.getAttribute("d"))!);
    const [flowFirst, flowLast] = [flowCoords[0]!, flowCoords.at(-1)!];
    const [levelFirst, levelLast] = [levelCoords[0]!, levelCoords.at(-1)!];

    expect(flowFirst.x).toBeLessThanOrEqual(1);
    expect(Math.abs(flowLast.x - foldBandX)).toBeLessThanOrEqual(1);
    expect(levelFirst.x).toBeGreaterThan(flowFirst.x + 1);
    expect(levelLast.x).toBeLessThan(flowLast.x - 1);
  });
});

test("공개 서버에서도 순매수 상위·특징 종목을 받아 그리고 장중 테마 구획은 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/market");
  await expect(marketCol(page, "kospi")).toBeVisible();

  const leaders = section(page, "leaders");
  await leaders.scrollIntoViewIfNeeded();
  const leaderColumns = leaders.getByTestId("net-leaders").locator("section.mk-quad-col");
  await expect(leaderColumns).toHaveCount(4);
  expect(await leaderColumns.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual([
    "코스피 순매수",
    "코스피 순매도",
    "코스닥 순매수",
    "코스닥 순매도",
  ]);
  await expect(leaders.locator(".mk-rank-row")).toHaveCount(20);
  await expect(leaders.getByTestId("public-unsupported")).toHaveCount(0);
  await expect(leaders.getByTestId("feed-unavailable")).toHaveCount(0);
  await expect(leaders.getByRole("alert")).toHaveCount(0);

  await leaders.getByRole("button", { name: "기관계", exact: true }).click();
  await expect(leaders.getByRole("button", { name: "기관계", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scenario.requests.some((request) => request.url().includes("/api/market-overview/net-leaders?investor=institution"))).toBe(true);
  await expect(leaders.locator(".mk-rank-row")).toHaveCount(20);

  const featuredSection = section(page, "featured");
  await featuredSection.scrollIntoViewIfNeeded();
  const featuredCards = featuredSection.getByTestId("featured").locator("section.mk-card");
  await expect(featuredCards).toHaveCount(4);
  expect(await featuredCards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual([
    "상한가",
    "신고가",
    "거래량 급증",
    "VI 발동",
  ]);
  for (let at = 0; at < 4; at += 1) {
    await expect(featuredCards.nth(at).getByTestId("featured-total")).toContainText("종목");
    await expect(featuredCards.nth(at).locator(".mk-rank-row").first()).toBeVisible();
  }
  await expect(featuredSection.getByTestId("public-unsupported")).toHaveCount(0);
  await expect(featuredSection.getByTestId("feed-unavailable")).toHaveCount(0);
  await expect(featuredSection.getByRole("alert")).toHaveCount(0);

  await expect(page.locator("#mk-section-themes")).toHaveCount(0);
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(paths).not.toContain("/api/market-overview/themes");
  expect(paths).toContain("/api/market-overview/net-leaders");
  expect(paths).toContain("/api/market-overview/featured");
});

test("공개 서버에서 순매수 상위·특징 종목이 not_prepared(404)면 준비 전 안내와 다시 확인을 보이고 나머지는 유지한다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  scenario.on(
    (url) => url.pathname === "/api/market-overview/net-leaders",
    () => ({ status: 404, body: { error: { code: "not_prepared", message: "순매수 상위 자료가 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }),
  );
  scenario.on(
    (url) => url.pathname === "/api/market-overview/featured",
    () => ({ status: 404, body: { error: { code: "not_prepared", message: "특징 종목 자료가 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }),
  );

  await page.goto("/market");
  await expect(marketCol(page, "kospi")).toBeVisible();
  await expect(page.locator("#mk-section-themes")).toHaveCount(0);

  for (const id of ["leaders", "featured"] as const) {
    const target = section(page, id);
    await target.scrollIntoViewIfNeeded();
    await expect(target.locator('[data-kind="not-prepared"]')).toBeVisible();
    await expect(target.getByRole("button", { name: "다시 확인" })).toBeVisible();
  }
  await expect(main(page).getByRole("alert")).toHaveCount(2);
});
