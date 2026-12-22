import type { Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { expectFreshnessTone, revealCard, section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const rgba = (page: Page, colors: string[]) =>
  page.evaluate((list) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    return list.map((value) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#000";
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    });
  }, colors);

const luminance = ([r, g, b]: number[]): number => {
  const [lr, lg, lb] = [r!, g!, b!].map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
};

const contrast = (foreground: number[], background: number[]): number => {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
};

const cssVar = (page: Page, name: string) => page.evaluate((key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), name);

test.describe("1440×900 격자", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("업종 지도의 글자 타일은 등락률과 투자자 색 기준에서 모두 대비가 4.5:1 이상이다", async ({ page }) => {
    await page.goto("/market");
    const sector = section(page, "sectors");
    await sector.scrollIntoViewIfNeeded();
    for (const measure of ["등락률", "외국인"]) {
      await sector.getByRole("group", { name: "색 기준" }).getByRole("button", { name: measure, exact: true }).click();
      const tiles = sector.locator('.mk-tile:not([data-label="none"])');
      await expect.poll(() => tiles.count()).toBeGreaterThan(0);
      const colors = await tiles.evaluateAll((nodes) => nodes.map((node) => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor, getComputedStyle(node).opacity]));
      const parsed = await rgba(page, colors.flatMap(([ink, fill]) => [ink!, fill!]));
      colors.forEach(([, , opacity], index) => {
        expect(opacity).toBe("1");
        expect(contrast(parsed[index * 2]!, parsed[index * 2 + 1]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
  });

  test("거래대금 막대는 오늘만 강조색이고 평균 문구는 두 시장 모두 위 띠에 있어 그래프와 막대를 가리지 않는다", async ({ page }) => {
    await page.goto("/market");
    const turnoverCard = await revealCard(page, "거래대금 추이");
    for (const market of ["코스피", "코스닥"] as const) {
      const column = turnoverCard.getByRole("region", { name: market, exact: true });
      const strip = column.locator(".mk-turnover-strip");
      const legend = strip.locator(".mk-turnover-legend");
      await expect(strip).toContainText("최대");
      await expect(legend).toContainText(/20일 평균/);
      await expect(legend.locator("i")).toHaveCount(1);
      const plot = column.locator(".mk-turnover-plot");
      await expect(plot.locator(".mk-turnover-average")).toHaveCount(1);
      await expect(plot.locator(".mk-turnover-average")).toHaveText("");

      const legendBox = (await legend.boundingBox())!;
      const plotBox = (await plot.boundingBox())!;
      expect(legendBox.y + legendBox.height, market).toBeLessThanOrEqual(plotBox.y + 0.5);

      const barOverlaps = await column.locator(".mk-turnover i").evaluateAll(
        (nodes, rect) =>
          nodes.filter((node) => {
            const box = node.getBoundingClientRect();
            return box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top;
          }).length,
        { left: legendBox.x, right: legendBox.x + legendBox.width, top: legendBox.y, bottom: legendBox.y + legendBox.height },
      );
      expect(barOverlaps, market).toBe(0);
    }

    const kospi = turnoverCard.getByRole("region", { name: "코스피", exact: true });
    await expect(kospi.locator('li[data-today="true"]')).toHaveCount(1);
    const fills = await kospi.locator(".mk-turnover i").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
    const [accent, ...parsed] = await rgba(page, [await cssVar(page, "--accent"), ...fills]);
    expect(parsed.filter((color) => color.join() === accent!.join())).toHaveLength(1);
    expect(fills.at(-1)).not.toBe(fills[0]);
  });

  test("카드 요청이 실패하면 오류 글자는 위험색이고 다시 시도에 테두리가 있다", async ({ page, scenario }) => {
    scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
    await page.goto("/market");
    const alert = (await revealCard(page, "거래대금 추이")).getByRole("alert").first();
    await expect(alert).toContainText("잠시 뒤 다시 시도하세요");
    const ink = await alert.evaluate((node) => getComputedStyle(node).color);
    const [shown, danger] = await rgba(page, [ink, await cssVar(page, "--danger")]);
    expect(shown).toEqual(danger);
    const retry = alert.getByRole("button", { name: "다시 시도" });
    expect(await retry.evaluate((node) => getComputedStyle(node).borderTopWidth)).not.toBe("0px");
  });

});

test.describe("시장 종합 쉬는 날·장 마감 상단 표시", () => {
  test.describe("일요일 2026-12-06 19:11 KST", () => {
    test.use({ clockStart: "20261206191100", viewport: { width: 1440, height: 900 } });

    test("금요일 애프터마켓 스냅샷이 와도 오류·지연 경고 없이 휴장 마감 기준과 시계 휴장을 보인다", async ({ page, scenario }) => {
      const fridayReceivedAt = Math.floor(Date.parse("2026-12-04T19:59:47+09:00") / 1000);
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.reply(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          { body: { ...base, context: { ...base.context, phase: "afterMarket", receivedAt: fridayReceivedAt } } },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expect(freshness).toHaveAttribute("data-tone", "closed");
      await expect(freshness).toContainText("휴장 · 12/04 마감 기준");
      await expect(freshness).not.toContainText("받지 못함");
      await expect(freshness).not.toContainText("NXT 애프터");
      await expect(freshness).not.toContainText("자료가 늦어지고 있습니다");
      await expect(freshness).not.toContainText("1분마다 갱신");

      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "closed");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("휴장");
    });
  });

  test.describe("평일 공휴일 2026-11-09 10:00 KST", () => {
    test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

    test("서버 phase closed와 marketClosedToday true면 중립 휴장 상태와 시계 휴장을 보인다", async ({ page, scenario }) => {
      const fridayReceivedAt = Math.floor(Date.parse("2026-11-06T19:59:47+09:00") / 1000);
      scenario.reply("/api/server-mode", { body: { mode: "local", marketClosedToday: true } });
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.reply(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          { body: { ...base, context: { ...base.context, phase: "closed", receivedAt: fridayReceivedAt } } },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expect(freshness).toHaveAttribute("data-tone", "closed");
      await expect(freshness).toContainText("휴장 · 11/06 마감 기준");
      await expect(freshness).not.toContainText("받지 못함");
      await expect(freshness).not.toContainText("자료가 늦어지고 있습니다");
      await expect(freshness).not.toContainText("1분마다 갱신");

      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "closed");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("휴장");
    });
  });

  test.describe("평일 장 마감 뒤 2026-11-09 20:10 KST", () => {
    test.use({ clockStart: "20261109201000", viewport: { width: 1440, height: 900 } });

    test("장 마감 MM/DD 마감 기준을 보이고 지연 경고를 띄우지 않는다", async ({ page, scenario }) => {
      const closeReceivedAt = Math.floor(Date.parse("2026-11-09T19:59:47+09:00") / 1000);
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.reply(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          { body: { ...base, context: { ...base.context, phase: "closed", receivedAt: closeReceivedAt } } },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expect(freshness).toHaveAttribute("data-tone", "closed");
      await expect(freshness).toContainText("장 마감 · 11/09 마감 기준");
      await expect(freshness).not.toContainText("받지 못함");
      await expect(freshness).not.toContainText("자료가 늦어지고 있습니다");
      await expect(freshness).not.toContainText("1분마다 갱신");

      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "closed");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("장 마감");
    });
  });

  test.describe("평일 정규장 2026-11-09 10:00 KST", () => {
    test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

    test("정규장에 응답이 61초 이상 늦으면 받지 못함 경고가 정상 동작한다", async ({ page, scenario }) => {
      scenario.hold((url) => url.pathname === "/api/market-overview/index");
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expectFreshnessTone(page, freshness, "ok");
      await expect(freshness).toContainText("자료를 기다립니다");
      await expect(freshness).not.toContainText("받지 못함");

      await page.clock.runFor(61_000);
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness).toContainText("받지 못함 · 마지막 —");
    });
  });

  test.describe("F14 공개 모드 자정 넘어 평일 공휴일 진입 2026-11-08 23:59:50 KST", () => {
    test.use({ clockStart: "20261108235950", viewport: { width: 1440, height: 900 } });

    test("자정 경계에서 /api/server-mode를 다시 조회하고 공휴일 phase=closed를 휴장으로 유지한다", async ({ page, scenario }) => {
      scenario.publicMode.enable({ provider: "google", createdAt: 1_700_000_000 });
      const fridayReceivedAt = Math.floor(Date.parse("2026-11-06T19:59:47+09:00") / 1000);
      let modeCalls = 0;
      scenario.on(
        (url, req) => url.pathname === "/api/server-mode" && req.method() === "GET",
        () => {
          modeCalls += 1;
          return { body: { mode: "public", marketClosedToday: true } };
        },
      );
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.reply(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          { body: { ...base, context: { ...base.context, phase: "closed", receivedAt: fridayReceivedAt } } },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.clock.pauseAt(scenario.now);
      await page.goto("/market");
      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expectFreshnessTone(page, freshness, "closed");
      await expect(freshness).toContainText("휴장 · 11/06 마감 기준");
      expect(modeCalls).toBe(1);

      for (let tick = 0; tick < 15 && modeCalls < 2; tick += 1) {
        await page.clock.runFor(1_000);
      }
      await expect.poll(() => modeCalls).toBe(2);
      await expect(freshness).toHaveAttribute("data-tone", "closed");
      await expect(freshness).toContainText("휴장 · 11/06 마감 기준");
      await expect(freshness).not.toContainText("받지 못함");
      await expect(freshness).not.toContainText("정규장");
      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "closed");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("휴장");
    });
  });

  test.describe("F14 공개 모드 주말 open override 스냅샷 전 2026-11-07 10:00 KST", () => {
    test.use({ clockStart: "20261107100000", viewport: { width: 1440, height: 900 } });

    test("marketClosedToday=false면 스냅샷 전에도 정규장과 지연 경고를 정상 표시한다", async ({ page, scenario }) => {
      scenario.publicMode.enable({ provider: "google", createdAt: 1_700_000_000 });
      scenario.reply("/api/server-mode", { body: { mode: "public", marketClosedToday: false } });
      scenario.hold((url) => url.pathname === "/api/market-overview/index");
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");

      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "regular");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("정규장");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expectFreshnessTone(page, freshness, "ok");
      await expect(freshness).toContainText("자료를 기다립니다");

      await page.clock.runFor(61_000);
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness).toContainText("받지 못함");
    });
  });

  test.describe("F14 공개 모드 주말 open override 20시 이후 2026-11-07 20:05 KST", () => {
    test.use({ clockStart: "20261107200500", viewport: { width: 1440, height: 900 } });

    test("marketClosedToday=false고 20시 이후면 휴장이 아니라 장 마감을 표시한다", async ({ page, scenario }) => {
      scenario.publicMode.enable({ provider: "google", createdAt: 1_700_000_000 });
      const satClose = Math.floor(Date.parse("2026-11-07T19:59:47+09:00") / 1000);
      scenario.reply("/api/server-mode", { body: { mode: "public", marketClosedToday: false } });
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.reply(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          { body: { ...base, context: { ...base.context, phase: "closed", receivedAt: satClose } } },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.goto("/market");

      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "closed");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("장 마감");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expect(freshness).toHaveAttribute("data-tone", "closed");
      await expect(freshness).toContainText("장 마감 · 11/07 마감 기준");
      await expect(freshness).not.toContainText("휴장");
    });
  });

  test.describe("F22 영업일 08:00 장 시작 전환 및 재조회 실패 2026-11-09 07:59:50 KST", () => {
    test.use({ clockStart: "20261109075950", viewport: { width: 1440, height: 900 } });

    test("영업일(marketClosedToday=false)에 08:00을 넘겨 재조회가 500 실패해도 캐시 phase=closed에 고착되지 않고 장전과 받지 못함 경고를 띄운다", async ({ page, scenario }) => {
      scenario.publicMode.enable({ provider: "google", createdAt: 1_700_000_000 });
      const fridayClose = Math.floor(Date.parse("2026-11-06T19:59:47+09:00") / 1000);
      scenario.reply("/api/server-mode", { body: { mode: "public", marketClosedToday: false } });
      let failRefetch = false;
      let failedRefetchCalls = 0;
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.on(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          () => {
            if (failRefetch) {
              failedRefetchCalls += 1;
              return { status: 500, body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } } };
            }
            return { body: { ...base, context: { ...base.context, phase: "closed", receivedAt: fridayClose } } };
          },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.clock.pauseAt(scenario.now);
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expectFreshnessTone(page, freshness, "closed");
      await expect(freshness).toContainText("장 마감 · 11/06 마감 기준");

      failRefetch = true;
      await page.clock.runFor(10_000);
      const clock = page.getByRole("toolbar", { name: "사이트 메뉴" }).getByTestId("topbar-clock");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("장전");
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness).toContainText("받지 못함");
      await expect(freshness).not.toContainText("장 마감");
      await expect(freshness.locator("[data-phase]")).toHaveAttribute("data-phase", "preMarket");

      await page.clock.runFor(60_000);
      await expect.poll(() => failedRefetchCalls).toBeGreaterThanOrEqual(2);
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness.locator("[data-phase]")).toHaveAttribute("data-phase", "preMarket");
    });
  });

  test.describe("F29 영업일 장외 콜드스타트 2026-11-09 20:05 KST", () => {
    test.use({ clockStart: "20261109200500", viewport: { width: 1440, height: 900 } });

    test("영업일 장외에 phase=closed·receivedAt=null 응답이어도 녹색 점(ok)이 아니라 closed를 표시한다", async ({ page, scenario }) => {
      scenario.publicMode.enable({ provider: "google", createdAt: 1_700_000_000 });
      scenario.reply("/api/server-mode", { body: { mode: "public", marketClosedToday: false } });
      for (const market of ["kospi", "kosdaq"] as const) {
        const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/index?market=${market}`), "GET")!.body as {
          context: Record<string, unknown>;
        };
        scenario.reply(
          (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === market,
          { body: { ...base, context: { ...base.context, phase: "closed", receivedAt: null } } },
        );
      }
      await page.clock.install({ time: scenario.now });
      await page.clock.pauseAt(scenario.now);
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expectFreshnessTone(page, freshness, "closed");
      await expect(freshness).toContainText("장 마감 · 마지막 거래일 기준");
      await expect(freshness.locator("[data-phase]")).toHaveAttribute("data-phase", "closed");
    });
  });

  test.describe("F15 리사이즈 시 초기 적재 지연 유지 2026-11-09 10:00 KST", () => {
    test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

    test("1440px에서 초기 적재 지연(stale)이 뜬 뒤 1024px로 줄여도 받지 못함 경고가 유지된다", async ({ page, scenario }) => {
      scenario.publicMode.enable({ provider: "google", createdAt: 1_700_000_000 });
      scenario.reply("/api/server-mode", { body: { mode: "public", marketClosedToday: false } });
      scenario.hold((url) => url.pathname === "/api/market-overview/index");
      await page.clock.install({ time: scenario.now });
      await page.clock.pauseAt(scenario.now);
      await page.goto("/market");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expectFreshnessTone(page, freshness, "ok");
      await page.clock.runFor(61_000);
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness).toContainText("받지 못함");

      await page.setViewportSize({ width: 1024, height: 900 });
      const stripFreshness = page.locator(".page-frame-status-strip").getByRole("status", { name: "자료 신선도" });
      await expect(stripFreshness).toHaveAttribute("data-tone", "stale");
      await expect(stripFreshness).toContainText("받지 못함");
    });
  });
});
