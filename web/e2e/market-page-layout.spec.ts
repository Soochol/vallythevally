import type { Page } from "@playwright/test";
import { indexCardWithInvestors, marketOverviewBaseline, SECTOR_NAMES } from "./fixtures/market-data";
import { card, main, revealCard, sectorTile } from "./fixtures/market-page";
import { expect, fixedWait, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

test.describe("시장 종합 레이아웃", () => {
  const OVERVIEW_ROUTES = ["sectors", "flow/intraday", "turnover"] as const;
  const heightsOfCards = (page: Page) => page.locator(".mk-grid > [data-card]").evaluateAll((cards) => Object.fromEntries(cards.map((c) => [c.getAttribute("data-card")!, c.getBoundingClientRect().height])));

  async function expectSameCardHeightsBeforeAndAfterLoading(page: Page, scenario: Scenario) {
    await page.setViewportSize({ width: 1024, height: 900 });
    const indexKospi = scenario.hold((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi");
    const indexKosdaq = scenario.hold((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq");
    const derived = scenario.hold((url) => url.pathname === "/api/market-overview/derived");
    const pro = scenario.hold((url) => url.pathname === "/api/market-overview/pro");
    const overview = OVERVIEW_ROUTES.map((route) => ({ route, held: scenario.hold((url) => url.pathname === `/api/market-overview/${route}`) }));
    await page.goto("/market");
    await revealCard(page, "누적 순매수");
    await revealCard(page, "업종 지도");
    await revealCard(page, "주요 공시");
    await Promise.all([indexKospi.received, indexKosdaq.received, derived.received, pro.received, ...overview.map(({ held }) => held.received)]);
    await expect(main(page).getByRole("status").first()).toBeVisible();
    const loading = await heightsOfCards(page);

    indexKospi.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/index?market=kospi"), "GET")!);
    indexKosdaq.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/index?market=kosdaq"), "GET")!);
    derived.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!);
    pro.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!);
    for (const { route, held } of overview) held.reply(marketOverviewBaseline(new URL(`http://host/api/market-overview/${route}?market=kospi`), "GET")!);
    await expect(card(page, "지수").getByText("코스피", { exact: true })).toBeVisible();
    await expect(card(page, "지수").getByText("코스닥", { exact: true })).toBeVisible();
    await expect(card(page, "업종 지도").locator(".mk-tile").first()).toBeVisible();
    await expect(card(page, "거래대금 추이").locator(".mk-turnover li").first()).toBeVisible();
    await expect(card(page, "누적 순매수").locator(".mk-line").first()).toBeVisible();
    await expect(card(page, "등락 종목").getByText("KRX 정규장")).toBeVisible();
    await expect(card(page, "주요 공시").locator(".mk-disc-item").first()).toBeVisible();
    const loaded = await heightsOfCards(page);

    expect(Object.keys(loaded).sort()).toEqual(Object.keys(loading).sort());
    const drift = Object.fromEntries(Object.keys(loaded).map((c) => [c, `${Math.round(loading[c]!)} → ${Math.round(loaded[c]!)}`]));
    for (const c of Object.keys(loaded)) expect(Math.abs(loaded[c]! - loading[c]!), JSON.stringify(drift)).toBeLessThanOrEqual(1);
  }

  test("시장 종합 1024px 카드 높이는 불러오기 전후가 같다", async ({ page, scenario }) => {
    await expectSameCardHeightsBeforeAndAfterLoading(page, scenario);
  });

  test("390px 시장 종합 막대는 구역 칩과 시장 메뉴를 44px 이상으로 두고 지수 2열을 유지하며 기간은 누적 순매수 안에서 고른다", async ({ page }) => {
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    const freshness = page.locator(".page-frame-freshness");
    await expect(freshness).toBeVisible();
    expect((await freshness.boundingBox())!.height).toBeLessThanOrEqual(32);

    const nav = main(page).getByRole("navigation", { name: "구역" });
    await expect(nav.getByRole("button")).toHaveCount(4);
    const navHeights = await nav.getByRole("button").evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().height));
    for (const h of navHeights) expect(h).toBeGreaterThanOrEqual(43.5);

    const controls = page.locator(".mk-controls");
    const scopeBtn = controls.getByRole("combobox", { name: "시장 범위", exact: true });
    await expect(scopeBtn).toBeVisible();
    await expect(controls.getByRole("combobox")).toHaveCount(1);
    expect((await scopeBtn.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);

    const index = card(page, "지수");
    const kospiBox = (await index.locator('.mk-market-card[data-market="kospi"]').boundingBox())!;
    const kosdaqBox = (await index.locator('.mk-market-card[data-market="kosdaq"]').boundingBox())!;
    expect(Math.abs(kospiBox.y - kosdaqBox.y)).toBeLessThanOrEqual(2);
    expect(kosdaqBox.x).toBeGreaterThanOrEqual(kospiBox.x + kospiBox.width - 1);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await scopeBtn.click();
    await page.getByRole("menu", { name: "시장 범위", exact: true }).getByRole("menuitemradio", { name: "코스닥", exact: true }).click();
    await expect(page).toHaveURL(/scope=kosdaq/);
    const periods = (await revealCard(page, "누적 순매수")).getByRole("group", { name: "기간" });
    await periods.getByRole("button", { name: "60일", exact: true }).click();
    await expect(page).toHaveURL(/period=60/);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });

  for (const width of [1024, 1440]) {
    test(`${width}px 전체 범위에서 업종을 골라도 수급과 순환 지도 단추, 업종 목록을 모두 볼 수 있다`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/market");
      const sector = (await revealCard(page, "업종 지도")).getByRole("region", { name: "코스피", exact: true });
      await sectorTile(page, SECTOR_NAMES.kospi[0]!).click();
      const panel = sector.getByTestId("sector-panel");
      const box = (await panel.boundingBox())!;
      for (const target of [panel.getByRole("button", { name: "궤적 보기" }), panel.locator(".mk-sector-row").last()]) {
        await target.scrollIntoViewIfNeeded();
        const shown = (await target.boundingBox())!;
        expect(shown.y).toBeGreaterThanOrEqual(box.y - 1);
        expect(shown.y + shown.height).toBeLessThanOrEqual(box.y + box.height + 1);
      }
      expect((await panel.locator(".mk-sector-list").boundingBox())!.height).toBeGreaterThanOrEqual(90);
    });
  }

  test("800px 창에서 두 시장이 위아래로 놓여도 업종 지도를 받기 전후의 카드 높이가 같다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    const sectors = scenario.hold((url) => url.pathname === "/api/market-overview/sectors");
    await page.goto("/market?scope=all");
    const sector = await revealCard(page, "업종 지도");
    await sectors.received;
    const skeleton = (await sector.locator(".mk-sector-main").first().boundingBox())!;
    sectors.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/sectors?market=kospi"), "GET")!);
    await expect(sector.locator(".mk-tile").first()).toBeVisible();
    const loaded = (await sector.locator(".mk-sector-main").first().boundingBox())!;
    expect(Math.abs(loaded.height - skeleton.height), `폭 ${loaded.width} 높이 ${skeleton.height} → ${loaded.height}`).toBeLessThanOrEqual(1);
  });

  test("구역 내비에 단추가 4개 있고 수급을 누르면 누적 순매수 카드가 뷰포트에 들어오고 현재 구역이 된다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const nav = main(page).getByRole("navigation", { name: "구역" });
    await expect(nav.getByRole("button")).toHaveCount(4);
    const flowBtn = nav.getByRole("button", { name: "수급", exact: true });
    await flowBtn.click();
    await expect(card(page, "누적 순매수")).toBeInViewport();
    await expect(flowBtn).toHaveAttribute("aria-current", "true");
  });

  test("아래로 스크롤해도 시장 범위 그룹이 뷰포트 안에 남는다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const disclosures = card(page, "주요 공시");
    await disclosures.scrollIntoViewIfNeeded();
    await expect(disclosures).toBeInViewport();
    await expect(main(page).getByRole("group", { name: "시장 범위" })).toBeInViewport();
  });

  test("전체 범위에서 시장별 카드는 왼쪽 코스피·오른쪽 코스닥이고 한 시장만 고르면 그 시장이 전체 폭을 쓴다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    for (const name of ["누적 순매수", "거래대금 추이", "업종 지도"]) {
      const target = await revealCard(page, name);
      const [kospi, kosdaq] = [(await target.getByRole("region", { name: "코스피", exact: true }).boundingBox())!, (await target.getByRole("region", { name: "코스닥", exact: true }).boundingBox())!];
      expect(Math.abs(kospi.y - kosdaq.y), name).toBeLessThanOrEqual(1);
      expect(Math.abs(kospi.width - kosdaq.width), name).toBeLessThanOrEqual(1);
      expect(kosdaq.x, name).toBeGreaterThanOrEqual(kospi.x + kospi.width);
    }

    await main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" }).click();
    for (const name of ["누적 순매수", "거래대금 추이", "업종 지도"]) {
      const target = await revealCard(page, name);
      await expect(target.getByRole("region", { name: "코스피", exact: true })).toHaveCount(0);
      const [box, kosdaq] = [(await target.boundingBox())!, (await target.getByRole("region", { name: "코스닥", exact: true }).boundingBox())!];
      expect(kosdaq.width, name).toBeGreaterThan(box.width * 0.9);
    }
  });

  test("390×844에서 가로 넘침이 없고 업종 패널은 아래로 가며 터치 대상이 44px 이상이다", async ({ page }) => {
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    await expectNoHorizontalScroll(page);

    const sector = await revealCard(page, "업종 지도");
    await expect(sector.locator(".mk-tile").first()).toBeVisible();
    for (const market of ["코스피", "코스닥"]) {
      const column = sector.getByRole("region", { name: market, exact: true });
      const mapBox = (await column.locator(".mk-map").boundingBox())!;
      const panelBox = (await column.getByTestId("sector-panel").boundingBox())!;
      expect(panelBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height - 1);
    }
    await expectTouchTargets(page, { allow: [".mk-tile"] });
    await expectNoHorizontalScroll(page);

    await expect((await revealCard(page, "주요 공시")).locator(".mk-disc-item").first()).toBeVisible();
    await expectTouchTargets(page, { allow: [".mk-tile"] });
    await expectNoHorizontalScroll(page);
  });

  test("390×844에서 카드 오류의 다시 시도 단추 높이가 44px 이상이다", async ({ page, scenario }) => {
    scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({
      status: 503,
      body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } },
    }));
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    const turnover = await revealCard(page, "거래대금 추이");
    const retry = turnover.getByRole("button", { name: "다시 시도", exact: true }).first();
    await expect(retry).toBeVisible();
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await expectTouchTargets(page);
  });

  test("다크·라이트에서 카드 안쪽 면 배경색이 통일되고 가로 스크롤이 없다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const skins = [
      ["editorial-dark", "dark"],
      ["editorial-light", "light"],
    ] as const;

    await page.goto("/market");
    for (const [theme, mode] of skins) {
      if (theme !== "editorial-dark") {
        await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
        await page.reload();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await expect((await revealCard(page, "이동평균선 위 종목")).locator(".mk-ma-gauge").first()).toBeVisible();
      const rrg = await revealCard(page, "순환 지도");
      await expect(rrg.locator(".mk-rrg-plot-wrap")).toBeVisible();
      const [rrgBg, maBg, overflow] = await page.evaluate(() => [
        getComputedStyle(document.querySelector(".mk-rrg-plot-wrap")!).backgroundColor,
        getComputedStyle(document.querySelector(".mk-ma-gauge")!).backgroundColor,
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ]);
      expect(rrgBg, theme).toBe(maBg);
      expect(overflow, theme).toBeLessThanOrEqual(0);
    }
  });

  test("업종 칸을 누르면 URL에 업종 코드가 남고 새로고침해도 선택과 수급 패널이 유지된다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    await revealCard(page, "업종 지도");
    const [sector] = SECTOR_NAMES.kospi;
    const tile = sectorTile(page, sector!);
    await tile.click();
    await expect(page).toHaveURL(/sector=013/);
    await expect(tile).toHaveAttribute("aria-pressed", "true");

    await page.reload();
    const reloadedCard = await revealCard(page, "업종 지도");
    const reloadedTile = sectorTile(page, sector!);
    await expect(reloadedTile).toHaveAttribute("aria-pressed", "true");
    const detail = reloadedCard.getByRole("region", { name: `${sector} 주체별 수급` });
    await expect(detail).toBeVisible();
    await expect(detail.locator('li[data-subject="foreign"]')).toContainText("+1,500억");
  });

  test("업종 패널의 궤적 보기를 누르면 순환 지도가 업종 모드로 바뀌고 해당 업종이 고정된다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const sectorCard = await revealCard(page, "업종 지도");
    const [sector] = SECTOR_NAMES.kospi;
    await sectorTile(page, sector!).click();
    const panel = sectorCard.getByRole("region", { name: "코스피", exact: true }).getByTestId("sector-panel");
    await panel.getByRole("button", { name: "궤적 보기" }).click();

    await expect(page).toHaveURL(/rrg=sectors/);
    const rrg = card(page, "순환 지도");
    await expect(rrg.getByTestId("rrg-tooltip")).toContainText(sector!);
    await expect(rrg.locator('.mk-rrg-chip[data-code="013"]')).toHaveAttribute("aria-pressed", "true");
  });

  test("구역은 요약, 수급, 업종·테마, 등락·공시 순서다", async ({ page }) => {
    await page.goto("/market");
    await expect(main(page).locator(".mk-section")).toHaveCount(4);
    const order = await main(page).locator(".mk-section").evaluateAll((sections) => sections.map((section) => (section as HTMLElement).dataset.section));
    expect(order).toEqual(["pulse", "flow", "rotation", "breadth"]);
    await expect(page.locator(".mk-nav-btn")).toHaveText(["요약", "수급", "업종·테마", "등락·공시"]);
  });

  test("첫 화면에서는 화면 밖 구역 API를 호출하지 않고 스크롤해 들어오면 요청한다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    await expect(card(page, "지수").getByText("코스피", { exact: true })).toBeVisible();
    await fixedWait(page, 300, "초기 화면에서 화면 밖 구역 API가 호출되지 않는지 확인");

    const countPath = (pathname: string) =>
      scenario.requests.filter((req) => new URL(req.url()).pathname === pathname).length;

    expect(countPath("/api/market-overview/sectors")).toBe(0);
    expect(countPath("/api/market-overview/derived")).toBe(0);
    expect(countPath("/api/market-overview/pro")).toBe(0);

    const disc = await revealCard(page, "주요 공시");
    await expect(disc.locator(".mk-disc-item").first()).toBeVisible();
    expect(countPath("/api/market-overview/pro")).toBe(1);
  });

  test("직전 영업일 스냅샷 폴백 응답은 지표 카드에 MM/DD 마감 기준 배지를 보이고 실시간에는 숨긴다", async ({ page, scenario }) => {
    const derivedBase = marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!.body as {
      venueShare: { status: "ok"; value: Record<string, unknown> };
    };
    const intradayBase = marketOverviewBaseline(new URL("http://host/api/market-overview/flow/intraday?market=kospi"), "GET")!.body as Record<string, unknown>;

    scenario.reply((url) => url.pathname === "/api/market-overview/derived", {
      body: {
        ...derivedBase,
        phase: "closed",
        venueShare: { status: "ok", value: { ...derivedBase.venueShare.value, snapshotDay: "2026-11-06" } },
      },
    });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", {
      body: {
        ...intradayBase,
        day: "2026-11-06",
        snapshotDay: "2026-11-06",
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");

    const flow = await revealCard(page, "누적 순매수");
    await expect(flow.getByRole("img", { name: "코스피 오늘 누적 순매수" })).toBeVisible();
    await expect(flow.getByRole("region", { name: "코스피", exact: true }).getByTestId("snapshot-fallback-badge").locator(".ui-badge")).toHaveText("11/06 마감 기준");

    const xray = await revealCard(page, "등락 종목");
    const xrayBadge = xray.getByRole("region", { name: "거래소 거래대금 비중" }).getByTestId("snapshot-fallback-badge");
    await expect(xrayBadge).toBeVisible();
    await expect(xrayBadge.locator(".ui-badge")).toHaveText("11/06 마감 기준");
    await expect(xrayBadge.locator(".ui-badge")).toHaveAttribute("data-tone", "warning");

    scenario.reply((url) => url.pathname === "/api/market-overview/derived", { body: derivedBase });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: intradayBase });

    await page.reload();
    await revealCard(page, "누적 순매수");
    await expect(card(page, "누적 순매수").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
    await expect((await revealCard(page, "등락 종목")).locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
    await expect(card(page, "등락 종목").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
  });

  test("지수 카드 하단에 외국인·기관·개인 순매수가 축약 표기·정확한 억 원 툴팁으로 보이고 금액에 등락색을 쓰지 않는다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const index = card(page, "지수");

    const kospiStrip = index.locator('.mk-market-card[data-market="kospi"] [data-cell="investors"]');
    await expect(kospiStrip).toHaveAttribute("data-state", "ready");
    await expect(kospiStrip.locator(".mk-inv-cell")).toHaveCount(3);
    await expect(kospiStrip.locator(".mk-inv-cell").nth(0)).toHaveAttribute("data-subject", "foreign");
    await expect(kospiStrip.locator(".mk-inv-cell").nth(1)).toHaveAttribute("data-subject", "institution");
    await expect(kospiStrip.locator(".mk-inv-cell").nth(2)).toHaveAttribute("data-subject", "individual");
    await expect(kospiStrip.locator('.mk-inv-cell[data-subject="foreign"] .mk-inv-val')).toHaveText("+1.2조");
    await expect(kospiStrip.locator('.mk-inv-cell[data-subject="foreign"]')).toHaveAttribute("title", "외국인 +12,480억 원");
    await expect(kospiStrip.locator('.mk-inv-cell[data-subject="institution"] .mk-inv-val')).toHaveText("+3,120억");
    await expect(kospiStrip.locator('.mk-inv-cell[data-subject="institution"]')).toHaveAttribute("title", "기관 +3,120억 원");
    await expect(kospiStrip.locator('.mk-inv-cell[data-subject="individual"] .mk-inv-val')).toHaveText("−1.6조");
    await expect(kospiStrip.locator('.mk-inv-cell[data-subject="individual"]')).toHaveAttribute("title", "개인 −15,600억 원");
    await expect(kospiStrip.locator(".mk-inv-note")).toHaveCount(0);

    const kosdaqStrip = index.locator('.mk-market-card[data-market="kosdaq"] [data-cell="investors"]');
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="foreign"] .mk-inv-val')).toHaveText("−640억");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="foreign"] .mk-inv-val')).not.toHaveAttribute("data-tone");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="institution"] .mk-inv-val')).toHaveText("0억");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="institution"] .mk-inv-val')).toHaveAttribute("data-tone", "flat");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="individual"] .mk-inv-val')).toHaveText("+640억");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="individual"] .mk-inv-val')).not.toHaveAttribute("data-tone");

    await kosdaqStrip.click();
    await expect(page).toHaveURL(/scope=kosdaq/);
  });

  test("지수 카드 수급은 장전·휴장·부분 실패·구버전 응답을 지수 손실 없이 처리한다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
      { body: indexCardWithInvestors("kospi", { status: "ok", value: null }, "preMarket") },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq",
      {
        body: indexCardWithInvestors("kosdaq", {
          status: "failed",
          error: { code: "kiwoom_unavailable", message: "일시 지연", reason: null, retryAt: null, manualActionRequired: false },
        }),
      },
    );
    await page.goto("/market");
    const index = card(page, "지수");

    const kospiTile = index.locator('.mk-market-card[data-market="kospi"]');
    await expect(kospiTile.locator('[data-cell="level"]')).toContainText("2,650.12");
    await expect(kospiTile.locator('[data-cell="investors"]')).toHaveAttribute("data-state", "waiting");
    await expect(kospiTile.locator('[data-cell="investors"] .mk-inv-val')).toHaveText(["—", "—", "—"]);
    await expect(kospiTile.locator('[data-cell="investors"] .mk-inv-note')).toHaveText("투자자 수급 09:00 개시 후 집계");

    const kosdaqTile = index.locator('.mk-market-card[data-market="kosdaq"]');
    await expect(kosdaqTile.locator('[data-cell="level"]')).toContainText("850.50");
    await expect(kosdaqTile.locator('[data-cell="investors"]')).toHaveAttribute("data-state", "failed");
    await expect(kosdaqTile.locator('[data-cell="investors"] .mk-inv-val')).toHaveText(["—", "—", "—"]);
    await expect(kosdaqTile.locator('[data-cell="investors"] .mk-inv-note')).toHaveText("수급 일시 지연");

    scenario.reply(
      (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
      { body: indexCardWithInvestors("kospi", { status: "ok", value: null }, "closed") },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq",
      { body: indexCardWithInvestors("kosdaq", undefined, "closed") },
    );
    await page.reload();
    await expect(kospiTile.locator('[data-cell="investors"] .mk-inv-note')).toHaveText("휴장 · 수급 미수신");
    await expect(kosdaqTile.locator('[data-cell="investors"] .mk-inv-val')).toHaveText(["—", "—", "—"]);
    await expect(kosdaqTile.locator('[data-cell="investors"] .mk-inv-note')).toHaveCount(0);
  });

  test("장전(08:00~09:00)에는 지수·등락 종목·거래대금에 NXT 장전 집계를 보이고 수급은 개시 안내로 구분한다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const preMarketIndex = (market: "kospi" | "kosdaq") => {
      const base = indexCardWithInvestors(
        market,
        market === "kosdaq"
          ? { status: "ok", value: { individualEok: 640, foreignEok: -640, institutionEok: 0 } }
          : { status: "ok", value: null },
        "preMarket",
      );
      if (base.index.status !== "ok") return base;
      return {
        ...base,
        index: {
          status: "ok" as const,
          value: {
            ...base.index.value,
            tradeValueEok: market === "kospi" ? 12_000 : 3_000,
            breadth: market === "kospi"
              ? { rising: 210, flat: 40, falling: 110, upperLimit: null, lowerLimit: null }
              : { rising: 140, flat: 20, falling: 81, upperLimit: null, lowerLimit: null },
            basis: "nxtPreMarket" as const,
          },
        },
      };
    };
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
      { body: preMarketIndex("kospi") },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq",
      { body: preMarketIndex("kosdaq") },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/derived",
      {
        body: {
          scope: "all",
          phase: "preMarket",
          receivedAt: 1_794_180_600,
          histogramBasis: "nxtPreMarket",
          histogram: {
            status: "ok",
            value: [
              { label: "≤-10%", count: 2, sharePct: 0.3 },
              { label: "-10~-5%", count: 15, sharePct: 2.5 },
              { label: "-5~-2%", count: 48, sharePct: 8.0 },
              { label: "-2~-0.5%", count: 126, sharePct: 21.0 },
              { label: "-0.5~+0.5%", count: 60, sharePct: 10.0 },
              { label: "+0.5~+2%", count: 210, sharePct: 34.9 },
              { label: "+2~+5%", count: 102, sharePct: 17.0 },
              { label: "+5~+10%", count: 32, sharePct: 5.3 },
              { label: "≥+10%", count: 6, sharePct: 1.0 },
            ],
          },
          venueShare: {
            status: "ok",
            value: { krxTradeValueEok: 0, nxtTradeValueEok: 15_000, krxRatioPct: 0, nxtRatioPct: 100 },
          },
          attribution: {
            status: "ok",
            value: {
              market: "kospi",
              indexChangePoints: 0,
              basis: "nxtPreMarket",
              topPositive: [{ code: "005930", name: "삼성전자", market: "kospi", changeRate: 2.4, points: 11.42, capDeltaEok: 82_000 }],
              topNegative: [{ code: "051910", name: "LG화학", market: "kospi", changeRate: -1.8, points: -2.1, capDeltaEok: -9_000 }],
              topTwoConcentrationPct: 64.5,
            },
          },
          maThrust: {
            status: "ok",
            value: { asOf: "2026-11-09", totalStocks: 601, above5Pct: 60.0, above20Pct: 55.0, above60Pct: 50.0, above200Pct: 45.0, history20d: [{ date: "2026-11-09", above20Pct: 55.0 }] },
          },
        },
      },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/turnover",
      {
        body: {
          context: { market: "kospi", phase: "preMarket", receivedAt: 1_794_180_600, source: "kiwoom" },
          period: "20",
          basis: "nxtPreMarket",
          days: {
            status: "ok",
            value: [
              { date: "2026-11-06", tradeValueEok: 82_000 },
              { date: "2026-11-09", tradeValueEok: 12_000 },
            ],
          },
        },
      },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow",
      {
        body: {
          context: { market: "kospi", phase: "preMarket", receivedAt: 1_794_180_600, source: "kiwoom" },
          period: "20",
          investors: {
            status: "ok",
            value: [{ date: "2026-11-06", individualEok: -100, foreignEok: 600, institutionEok: -500 }],
          },
          program: {
            status: "ok",
            value: [{ date: "2026-11-06", arbitrageEok: 10, nonArbitrageEok: 90, totalEok: 100 }],
          },
        },
      },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday",
      {
        body: {
          context: { market: "kospi", phase: "preMarket", receivedAt: 1_794_180_600, source: "kiwoom" },
          day: "2026-11-09",
          points: [],
        },
      },
    );

    await page.goto("/market");
    const index = card(page, "지수");
    const kospiTile = index.locator('.mk-market-card[data-market="kospi"]');
    await expect(kospiTile).toContainText("NXT 장전");
    await expect(kospiTile).toContainText("전일 종가 · 공식 지수 09:00 개시");
    await expect(kospiTile.locator('[data-cell="value"]')).toContainText("거래대금 (NXT)");
    await expect(kospiTile.locator('[data-cell="value"]')).toContainText("1.2조");
    await expect(kospiTile.locator('[data-cell="investors"] .mk-inv-note')).toHaveText("투자자 수급 09:00 개시 후 집계");
    const kosdaqTile = index.locator('.mk-market-card[data-market="kosdaq"]');
    await expect(kosdaqTile.locator('[data-cell="investors"]')).toHaveAttribute("data-state", "waiting");
    await expect(kosdaqTile.locator('[data-cell="investors"] .mk-inv-val')).toHaveText(["—", "—", "—"]);
    await expect(kosdaqTile.locator('[data-cell="investors"] .mk-inv-note')).toHaveText("투자자 수급 09:00 개시 후 집계");

    const xray = card(page, "등락 종목");
    await xray.scrollIntoViewIfNeeded();
    await expect(xray.locator(".mk-card-basis")).toContainText("NXT 장전");
    await expect(xray).toContainText("NXT 대상 601종목");

    const turnover = card(page, "거래대금 추이");
    await turnover.scrollIntoViewIfNeeded();
    for (const market of ["코스피", "코스닥"]) {
      const column = turnover.getByRole("region", { name: market, exact: true });
      await expect(column.locator(".mk-part-head")).toContainText("NXT 장전");
      await expect(column.locator('li[data-today="true"]')).toHaveAttribute("aria-label", /NXT 장전/);
    }

    const flow = card(page, "누적 순매수");
    await flow.scrollIntoViewIfNeeded();
    await expect(flow.locator('[role="alert"]')).toHaveCount(0);
    await expect(flow).toContainText("투자자·프로그램 장중 누적선은 09:00 개시 후 집계합니다");
  });

  test("모바일 390px 2열 지수 카드의 수급 스트립은 가로 넘침 없이 3행으로 접힌다", async ({ page }) => {
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    const index = card(page, "지수");
    const kospiStrip = index.locator('.mk-market-card[data-market="kospi"] [data-cell="investors"]');
    await expect(kospiStrip.locator('[data-subject="foreign"] .mk-inv-val')).toHaveText("+1.2조");
    await expect(kospiStrip.locator('[data-subject="individual"] .mk-inv-val')).toHaveText("−1.6조");
    const firstBox = (await kospiStrip.locator(".mk-inv-cell").nth(0).boundingBox())!;
    const secondBox = (await kospiStrip.locator(".mk-inv-cell").nth(1).boundingBox())!;
    expect(secondBox.y).toBeGreaterThan(firstBox.y);
    await expectNoHorizontalScroll(page);
  });
});

