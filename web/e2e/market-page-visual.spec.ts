import type { Page } from "@playwright/test";
import { marketOverviewBaseline, SECTOR_NAMES, serveMarketRankings } from "./fixtures/market-data";
import { card, revealCard, sectorTile } from "./fixtures/market-page";
import { cell, expect, test } from "./harness";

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

const rightEdgeOfText = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().right;
  });

test.describe("1440×900 격자", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("같은 줄의 X-Ray·추세 체력, 기여도·거래대금, 종목·공시는 아래 끝이 같고 수급·업종 지도·RRG는 전체 폭으로 보인다", async ({ page }) => {
    await page.goto("/market");
    const index = card(page, "지수·폭");
    const flow = await revealCard(page, "누가 사고 파나");
    await expect(flow.getByRole("img", { name: "장중 누적선" })).toBeVisible();
    const sector = await revealCard(page, "업종 지도");
    await expect(sector.locator(".mk-tile").first()).toBeVisible();
    const rrg = await revealCard(page, "로테이션 RRG");
    await expect(rrg.locator(".mk-rrg-svg")).toBeVisible();
    await revealCard(page, "종목");
    const [indexBox, flowBox, sectorBox, rrgBox] = [
      await index.boundingBox(),
      await flow.boundingBox(),
      await sector.boundingBox(),
      await rrg.boundingBox(),
    ];
    expect(flowBox!.width).toBeCloseTo(indexBox!.width, 0);
    expect(sectorBox!.width).toBeCloseTo(indexBox!.width, 0);
    expect(rrgBox!.width).toBeCloseTo(indexBox!.width, 0);
    const mapBox = (await sector.locator(".mk-map").boundingBox())!;
    expect(mapBox.height).toBeGreaterThanOrEqual(440);
    const radarBox = (await index.locator(".mk-radar-svg").boundingBox())!;
    expect(radarBox.width).toBeGreaterThanOrEqual(200);
    await expect(index.locator(".mk-radar-vlabel")).toHaveCount(5);
    const rrgSvgBox = (await rrg.locator(".mk-rrg-svg").boundingBox())!;
    expect(rrgSvgBox.height).toBeGreaterThanOrEqual(440);
    const [xrayBox, maBox] = [await card(page, "시장 체력 X-Ray").boundingBox(), await card(page, "시장 추세 체력").boundingBox()];
    expect(xrayBox!.y + xrayBox!.height).toBeCloseTo(maBox!.y + maBox!.height, 0);
    const [attrBox, turnoverBox] = [await card(page, "지수 기여도").boundingBox(), await card(page, "거래대금 추이").boundingBox()];
    expect(attrBox!.y + attrBox!.height).toBeCloseTo(turnoverBox!.y + turnoverBox!.height, 0);
    const [stocksBox, discBox] = [await card(page, "종목").boundingBox(), await card(page, "핵심 공시 레이더").boundingBox()];
    expect(stocksBox!.y + stocksBox!.height).toBeCloseTo(discBox!.y + discBox!.height, 0);
  });

  test("업종 지도의 글자 타일은 대비가 4.5:1 이상이고 색 범례가 보인다", async ({ page }) => {
    await page.goto("/market");
    const sector = await revealCard(page, "업종 지도");
    await expect(sector.getByRole("img", { name: /색 범례/ })).toBeVisible();
    const tiles = sector.locator('.mk-tile:not([data-label="none"])');
    await expect.poll(() => tiles.count()).toBeGreaterThan(0);
    const colors = await tiles.evaluateAll((nodes) => nodes.map((node) => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor, getComputedStyle(node).opacity]));
    const parsed = await rgba(page, colors.flatMap(([ink, fill]) => [ink!, fill!]));
    colors.forEach(([, , opacity], index) => {
      expect(opacity).toBe("1");
      expect(contrast(parsed[index * 2]!, parsed[index * 2 + 1]!)).toBeGreaterThanOrEqual(4.5);
    });
  });

  test("수급 범례는 선과 같은 색의 표시가 있고 개인 선은 상승색이 아니다", async ({ page }) => {
    await page.goto("/market");
    const flow = await revealCard(page, "누가 사고 파나");
    const legend = flow.getByRole("list", { name: "누적선 범례" });
    await expect(legend.locator("li")).toHaveCount(4);
    for (const subject of ["individual", "foreign", "institution", "program"]) {
      const stroke = await flow.locator(`.mk-line[data-subject="${subject}"]`).evaluate((node) => getComputedStyle(node).stroke);
      const swatch = await legend.locator(`li[data-subject="${subject}"] .mk-swatch`).evaluate((node) => getComputedStyle(node).borderTopColor);
      const [a, b] = await rgba(page, [stroke, swatch]);
      expect(a).toEqual(b);
    }
    const individual = await flow.locator('.mk-line[data-subject="individual"]').evaluate((node) => getComputedStyle(node).stroke);
    const [line, up] = await rgba(page, [individual, await cssVar(page, "--up")]);
    expect(line).not.toEqual(up);
    await expect(flow.getByRole("list", { name: "선 끝 값" }).locator("li")).toHaveCount(4);
  });

  test("수급 선 위에 포인터를 올리면 세로선과 네 값이 뜬다", async ({ page }) => {
    await page.goto("/market");
    const flow = await revealCard(page, "누가 사고 파나");
    const pointer = flow.getByTestId("flow-pointer");
    await expect(pointer).toBeVisible();
    await pointer.scrollIntoViewIfNeeded();
    const box = (await pointer.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const tip = pointer.getByRole("tooltip");
    await expect(tip).toBeVisible();
    for (const label of ["개인", "외국인", "기관", "프로그램"]) await expect(tip).toContainText(label);
  });

  test("거래대금 막대는 오늘만 강조색이고 평균선 문구가 보인다", async ({ page }) => {
    await page.goto("/market");
    const turnover = card(page, "거래대금 추이");
    await expect(turnover.getByText(/20일 평균/)).toBeVisible();
    await expect(turnover.locator('li[data-today="true"]')).toHaveCount(1);
    const fills = await turnover.locator(".mk-turnover i").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
    const [accent, ...parsed] = await rgba(page, [await cssVar(page, "--accent"), ...fills]);
    expect(parsed.filter((color) => color.join() === accent!.join())).toHaveLength(1);
    expect(fills.at(-1)).not.toBe(fills[0]);
  });

  test("종목 표의 현재가 머리와 값은 오른쪽 끝이 같고 거래대금은 부호가 없다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await page.goto("/market");
    const stocks = await revealCard(page, "종목");
    await expect(stocks.getByRole("button", { name: "삼성전자" })).toBeVisible();
    const head = await rightEdgeOfText(page, ".mk-table thead th:nth-child(3)");
    const value = await rightEdgeOfText(page, ".mk-table tbody tr:first-child td:nth-child(3)");
    expect(value).toBeCloseTo(head, 0);
    const trade = await stocks.locator(".mk-table tbody td:nth-child(5)").allTextContents();
    expect(trade.length).toBeGreaterThan(0);
    for (const text of trade) expect(text.startsWith("+")).toBe(false);
  });

  test("줄의 숫자 쪽을 눌러도 연동 색 차트가 그 종목을 연다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await page.goto("/market");
    const stocks = await revealCard(page, "종목");
    await stocks.locator('.mk-table tr[data-code="028260"] td:nth-child(3)').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성물산/);
  });

  test("카드 요청이 실패하면 오류 글자는 위험색이고 다시 시도에 테두리가 있다", async ({ page, scenario }) => {
    scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
    await page.goto("/market");
    const alert = card(page, "거래대금 추이").getByRole("alert");
    await expect(alert).toContainText("잠시 뒤 다시 시도하세요");
    const ink = await alert.evaluate((node) => getComputedStyle(node).color);
    const [shown, danger] = await rgba(page, [ink, await cssVar(page, "--danger")]);
    expect(shown).toEqual(danger);
    const retry = alert.getByRole("button", { name: "다시 시도" });
    expect(await retry.evaluate((node) => getComputedStyle(node).borderTopWidth)).not.toBe("0px");
  });

  test("응답을 붙잡았다 풀어도 아래 카드의 y가 변하지 않는다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    const kospiIndex = scenario.hold((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi");
    const kosdaqIndex = scenario.hold((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq");
    const routes = ["sectors", "flow", "flow/intraday"].map((route) => ({ route, held: scenario.hold((url) => url.pathname === `/api/market-overview/${route}`) }));
    await page.goto("/market");
    await revealCard(page, "누가 사고 파나");
    await revealCard(page, "업종 지도");
    await revealCard(page, "종목");
    await Promise.all([kospiIndex.received, kosdaqIndex.received, ...routes.map((entry) => entry.held.received)]);
    const top = async () => [(await card(page, "거래대금 추이").boundingBox())!.y, (await card(page, "종목").boundingBox())!.y];
    await expect(card(page, "종목").getByRole("table")).toBeVisible();
    const waiting = await top();
    kospiIndex.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/index?market=kospi"), "GET")!);
    kosdaqIndex.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/index?market=kosdaq"), "GET")!);
    for (const { route, held } of routes) held.reply(marketOverviewBaseline(new URL(`http://host/api/market-overview/${route}?market=kospi&period=20`), "GET")!);
    await expect(card(page, "누가 사고 파나").getByRole("img", { name: "장중 누적선" })).toBeVisible();
    await expect(card(page, "업종 지도").locator(".mk-tile").first()).toBeVisible();
    await expect(card(page, "지수·폭").getByText("코스피", { exact: true })).toBeVisible();
    expect(await top()).toEqual(waiting);
  });

  test("지수·폭 카드는 코스피·코스닥을 나란히 28px로 보이고 상한·하한·종목 수 없이 거래대금·VKOSPI·체력 요약을 보인다", async ({ page }) => {
    await page.goto("/market");
    const index = card(page, "지수·폭");
    const size = await index.locator(".mk-big").first().evaluate((node) => getComputedStyle(node).fontSize);
    expect(size).toBe("28px");
    const kospiTile = index.locator('.mk-market-card[data-market="kospi"]');
    const kosdaqTile = index.locator('.mk-market-card[data-market="kosdaq"]');
    await expect(kospiTile.locator('[data-cell="level"]')).toContainText("(+0.85%)");
    await expect(kospiTile.locator('[data-cell="value"]')).toContainText("8.5조");
    await expect(kospiTile.locator('[data-cell="vkospi"]')).toContainText("18.40");
    await expect(kosdaqTile.locator('[data-cell="level"]')).toContainText("(−0.30%)");
    await expect(kosdaqTile.locator('[data-cell="value"]')).toContainText("6.0조");
    await expect(kosdaqTile.locator('[data-cell="vkospi"]')).toHaveCount(0);
    await expect(index.locator('[data-cell="limit"]')).toHaveCount(0);
    await expect(index.locator('[data-cell="breadth"]')).toHaveCount(0);
    await expect(index.locator(".mk-breadth-bar")).toHaveCount(0);
    await expect(kospiTile).not.toContainText("상한");
    await expect(kospiTile).not.toContainText("보합");
    await expect(kosdaqTile).not.toContainText("상한");
    await expect(kosdaqTile).not.toContainText("보합");
    await expect(index.getByTestId("market-diagnosis")).toContainText("상승 비중");
  });

  test("종목 탭은 화살표 키로 옮기고 업종 칸은 다시 누르면 풀린다", async ({ page }) => {
    await page.goto("/market");
    const stocks = await revealCard(page, "종목");
    await stocks.getByRole("tab", { name: "거래대금" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(stocks.getByRole("tab", { name: "상승" })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(stocks.getByRole("tab", { name: "VI 발동" })).toHaveAttribute("aria-selected", "true");
    const [sector] = SECTOR_NAMES.kospi;
    await revealCard(page, "업종 지도");
    const tile = sectorTile(page, sector!);
    await tile.click();
    await expect(tile).toHaveAttribute("aria-pressed", "true");
    await tile.click();
    await expect(tile).toHaveAttribute("aria-pressed", "false");
  });

  test("파생 응답이 늦게 도착해도 시장 체력 X-Ray와 아래 카드들의 y가 변하지 않는다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    const derivedHold = scenario.hold((url) => url.pathname === "/api/market-overview/derived");
    await page.goto("/market");
    await derivedHold.received;
    await revealCard(page, "종목");
    await expect(card(page, "종목").getByRole("table")).toBeVisible();

    const snapshot = async () => ({
      xrayHeight: (await card(page, "시장 체력 X-Ray").boundingBox())!.height,
      turnoverY: (await card(page, "거래대금 추이").boundingBox())!.y,
      stocksY: (await card(page, "종목").boundingBox())!.y,
      attributionY: (await card(page, "지수 기여도").boundingBox())!.y,
      maThrustY: (await card(page, "시장 추세 체력").boundingBox())!.y,
    });

    const before = await snapshot();
    derivedHold.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!);
    await expect(card(page, "시장 체력 X-Ray").locator(".mk-hist-col")).toHaveCount(9);
    const after = await snapshot();
    expect(after).toEqual(before);
  });

  test("업종 지도를 주도 종목이 많은 8개 장중 테마로 전환해도 아래 카드의 y가 변하지 않는다", async ({ page, scenario }) => {
    const eightWrappedThemes = Array.from({ length: 8 }, (_, idx) => ({
      code: `30${idx}`,
      name: `긴이름테마 ${idx + 1}`,
      stockCount: 25,
      changeRate: 5.5 - idx * 0.6,
      periodReturn: 7.0 - idx * 0.5,
      rising: 18,
      falling: 5,
      leaders: ["삼성전자", "SK하이닉스", "삼성바이오로직스", "LG에너지솔루션", "HD현대중공업"],
    }));
    scenario.reply((url) => url.pathname === "/api/market-overview/themes", {
      body: { phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom", themes: { status: "ok", value: eightWrappedThemes } },
    });
    await page.goto("/market");
    const sector = await revealCard(page, "업종 지도");
    await expect(sector.locator(".mk-tile").first()).toBeVisible();
    const rrgBefore = (await card(page, "로테이션 RRG").boundingBox())!.y;

    await sector.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();
    await expect(sector.locator(".mk-theme-row")).toHaveCount(eightWrappedThemes.length);
    const rrgAfter = (await card(page, "로테이션 RRG").boundingBox())!.y;
    expect(rrgAfter).toBe(rrgBefore);
  });

  test("프로 응답이 늦게 도착해도 2행 프로 카드의 y가 변하지 않는다", async ({ page, scenario }) => {
    const heldPro = scenario.hold((url) => url.pathname === "/api/market-overview/pro");
    await page.goto("/market");
    const book = await revealCard(page, "창구·호가 압력");
    await heldPro.received;

    const disc = card(page, "핵심 공시 레이더");
    await expect(book).toBeVisible();
    await expect(disc).toBeVisible();
    const beforeBookY = (await book.boundingBox())!.y;
    const beforeDiscY = (await disc.boundingBox())!.y;

    heldPro.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!);
    await expect(book.getByTestId("broker-pressure-bar")).toBeVisible();

    expect((await book.boundingBox())!.y).toBe(beforeBookY);
    expect((await disc.boundingBox())!.y).toBe(beforeDiscY);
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

      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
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

      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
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

      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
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
      await expect(async () => {
        await page.clock.runFor(0);
        await expect(freshness).toHaveAttribute("data-tone", "ok", { timeout: 500 });
      }).toPass();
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
      await expect(async () => {
        await page.clock.runFor(0);
        await expect(freshness).toHaveAttribute("data-tone", "closed", { timeout: 500 });
      }).toPass();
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
      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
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

      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
      await expect(clock).toHaveAttribute("data-session", "regular");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("정규장");

      const freshness = page.getByRole("status", { name: "자료 신선도" });
      await expect(async () => {
        await page.clock.runFor(0);
        await expect(freshness).toHaveAttribute("data-tone", "ok", { timeout: 500 });
      }).toPass();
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

      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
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
      await expect(async () => {
        await page.clock.runFor(0);
        await expect(freshness).toHaveAttribute("data-tone", "closed", { timeout: 500 });
      }).toPass();
      await expect(freshness).toContainText("장 마감 · 11/06 마감 기준");

      failRefetch = true;
      await page.clock.runFor(10_000);
      const clock = page.getByRole("toolbar", { name: "페이지 도구 막대" }).getByTestId("topbar-clock");
      await expect(clock.locator(".topbar-clock-session")).toHaveText("장전");
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness).toContainText("받지 못함");
      await expect(freshness).toContainText("장전");
      await expect(freshness).not.toContainText("장 마감");
      await expect(freshness.locator("[data-phase]")).toHaveAttribute("data-phase", "preMarket");

      await page.clock.runFor(60_000);
      await expect.poll(() => failedRefetchCalls).toBeGreaterThanOrEqual(2);
      await expect(freshness).toHaveAttribute("data-tone", "stale");
      await expect(freshness).toContainText("장전");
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
      await expect(async () => {
        await page.clock.runFor(0);
        await expect(freshness).toHaveAttribute("data-tone", "closed", { timeout: 500 });
      }).toPass();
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
      await expect(async () => {
        await page.clock.runFor(0);
        await expect(freshness).toHaveAttribute("data-tone", "ok", { timeout: 500 });
      }).toPass();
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
