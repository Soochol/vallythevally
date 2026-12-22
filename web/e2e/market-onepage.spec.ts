import type { Locator, Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { card, main, marketCol, openView, section, viewButton } from "./fixtures/market-page";
import { expect, test } from "./harness";

const GAP_PX = 32;
const TITLE_PX = 24;
const MAX_RATIO = 4.5;
const MAX_CARD_HEIGHT_PX = 353;

const SECTION_IDS = ["top", "detail", "leaders", "turnoverCredit", "sectors", "breadth", "featured", "disclosures"] as const;
const SECTION_TITLES = ["기관 세부 순매수", "순매수 상위 종목", "거래대금 · 신용융자", "업종 · 테마", "등락 분포", "특징 종목", "주요 공시"];
const MARKET_COLS = ["kospi", "kosdaq", "futures"] as const;
const INVESTOR_COLORS = [
  ["foreign", "rgb(236, 156, 121)"],
  ["institution", "rgb(143, 121, 221)"],
  ["individual", "rgb(97, 189, 212)"],
] as const;

const evidence = (name: string, value: unknown) => console.log(`[evidence] ${name} ${JSON.stringify(value)}`);

const scroller = (page: Page) => main(page);
const bar = (page: Page) => main(page).locator(".mk-bar");
const top = (page: Page) => section(page, "top");

async function marketColBoxes(page: Page) {
  const [kospi, kosdaq, futures] = await Promise.all([
    marketCol(page, "kospi").boundingBox(),
    marketCol(page, "kosdaq").boundingBox(),
    marketCol(page, "futures").boundingBox(),
  ]);
  return [kospi!, kosdaq!, futures!] as const;
}

async function loaded(page: Page) {
  await page.goto("/market");
  for (const col of MARKET_COLS) {
    await expect(marketCol(page, col)).toBeVisible();
    await expect(marketCol(page, col).locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-plot')).toBeVisible();
  }
  await expect(section(page, "detail").getByTestId("institution-detail")).toBeVisible();
  await section(page, "leaders").scrollIntoViewIfNeeded();
  await expect(section(page, "leaders").locator(".mk-rank-row").first()).toBeVisible();
  await expect(page.locator("#mk-section-themes")).toHaveCount(0);
  await section(page, "featured").scrollIntoViewIfNeeded();
  await expect(section(page, "featured").locator(".mk-rank-row").first()).toBeVisible();
  await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
  await expect(card(page, "업종 지도").locator(".mk-tile").first()).toBeVisible();
  await expect(card(page, "순환 지도").locator(".mk-rrg-svg")).toBeVisible();
  await expect(card(page, "등락 종목").locator(".mk-hist-btn").first()).toBeVisible();
  await expect(card(page, "신용융자 잔고").locator(".mk-lines-plot").first()).toBeVisible();
  await expect(card(page, "거래대금 추이").locator(".mk-turnover").first()).toBeVisible();
  await scroller(page).evaluate((root) => root.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.getByTestId("market-summary")).toHaveCount(0);
}

async function offsetBelowBar(page: Page, target: Locator): Promise<number> {
  const [targetBox, barBox] = [(await target.boundingBox())!, (await bar(page).boundingBox())!];
  return targetBox.y - (barBox.y + barBox.height);
}

test.describe("1440×900 한 장 구성", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("탭 없이 구획이 정해진 차례로 쌓이고, 제목은 24px이며 구획 사이는 32px 여백과 1px 선이다. 카드 안에 스크롤이 없고 길이 비율은 4.5 이하다", async ({ page }, testInfo) => {
    await loaded(page);
    await expect(main(page).getByRole("tab")).toHaveCount(0);
    await expect(main(page).locator(".mk-section").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-section")))).resolves.toEqual([...SECTION_IDS]);
    const titles = await main(page).locator(".mk-section-head h2").allTextContents();
    expect(titles).toEqual(SECTION_TITLES);
    const sizes = await main(page).locator(".mk-section-head h2").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontSize));
    expect(new Set(sizes)).toEqual(new Set([`${TITLE_PX}px`]));

    const boxes = await main(page).locator(".mk-section").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()).map((box) => ({ top: box.top, bottom: box.bottom })));
    const gaps = boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index]!.bottom));
    evidence("구획 사이 간격(px)", gaps);
    expect(new Set(gaps)).toEqual(new Set([GAP_PX]));
    const lines = await main(page).locator(".mk-section").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).borderTopWidth));
    expect(lines).toEqual(["0px", ...SECTION_TITLES.map(() => "1px")]);

    const scrolling = await main(page).evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>("*")]
        .filter((element) => ["auto", "scroll"].includes(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
        .map((element) => element.className),
    );
    evidence("안쪽 스크롤 요소", scrolling);
    expect(scrolling).toEqual([]);

    const metrics = await scroller(page).evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
    const ratio = metrics.scrollHeight / metrics.clientHeight;
    evidence("길이 비율", { ...metrics, ratio: Number(ratio.toFixed(2)) });
    expect(ratio).toBeLessThanOrEqual(MAX_RATIO);

    for (const id of SECTION_IDS) {
      const target = section(page, id);
      await target.scrollIntoViewIfNeeded();
      const path = testInfo.outputPath(`section-${id}.png`);
      await target.screenshot({ path });
      evidence("구획 화면", { id, path });
    }
  });

  test("위 막대는 왼쪽에 보기 버튼과 오른쪽에 단위·기간 조각을 한 줄에 두고, 맨 아래로 스크롤해도 상단에 고정된다", async ({ page }, testInfo) => {
    await loaded(page);
    const nav = bar(page).getByRole("navigation", { name: "보기" });
    const pick = bar(page).locator(".mk-bar-pick");
    const unitGroup = pick.getByRole("group", { name: "단위" });
    const periodGroup = pick.getByRole("group", { name: "기간" });

    expect(await nav.getByRole("button").allTextContents()).toEqual(["수급", "업종·테마", "등락·공시"]);
    expect(await unitGroup.getByRole("button").allTextContents()).toEqual(["일", "주", "월"]);
    expect(await periodGroup.getByRole("button").allTextContents()).toEqual(["오늘", "20일", "60일", "120일", "1년", "3년", "5년"]);

    const [navBox, pickBox, barBox] = [(await nav.boundingBox())!, (await pick.boundingBox())!, (await bar(page).boundingBox())!];
    expect(navBox.x + navBox.width).toBeLessThan(pickBox.x);
    expect(Math.abs(navBox.y - pickBox.y)).toBeLessThanOrEqual(6);
    expect(barBox.height).toBeLessThanOrEqual(48);

    await expect(page.getByTestId("market-summary")).toHaveCount(0);
    await expect(viewButton(page, "수급")).toHaveAttribute("aria-current", "true");

    await openView(page, "업종·테마");
    await expect.poll(async () => Math.round(await offsetBelowBar(page, section(page, "sectors")))).toBeLessThanOrEqual(10);
    await expect(viewButton(page, "업종·테마")).toHaveAttribute("aria-current", "true");
    evidence("업종·테마 버튼 뒤 구획 위치(막대 아래 px)", await offsetBelowBar(page, section(page, "sectors")));
    await expect(page.getByTestId("market-summary")).toBeVisible();
    await expect(page.getByTestId("market-summary")).toContainText("코스피");
    await expect(page.getByTestId("market-summary")).toContainText("외국인");
    await expect(page.getByTestId("market-summary")).toContainText("기관");

    await openView(page, "등락·공시");
    await expect.poll(async () => Math.round(await offsetBelowBar(page, section(page, "breadth")))).toBeLessThanOrEqual(10);
    await expect(viewButton(page, "등락·공시")).toHaveAttribute("aria-current", "true");

    await scroller(page).evaluate((root) => root.scrollTo({ top: root.scrollHeight, behavior: "instant" }));
    const [stickyBar, stickyUnit, stickyPeriod] = [
      (await bar(page).boundingBox())!,
      (await unitGroup.boundingBox())!,
      (await periodGroup.boundingBox())!,
    ];
    evidence("맨 아래 스크롤 뒤 상단 고정 막대", { bar: stickyBar, unit: stickyUnit, period: stickyPeriod });
    for (const box of [stickyBar, stickyUnit, stickyPeriod]) {
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(100);
    }
    const stickyShot = testInfo.outputPath("bar-sticky-bottom.png");
    await page.screenshot({ path: stickyShot });
    evidence("상단 고정 막대 화면", stickyShot);

    await openView(page, "수급");
    await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
    await expect(page.getByTestId("market-summary")).toHaveCount(0);
    await expect(viewButton(page, "수급")).toHaveAttribute("aria-current", "true");
  });

  for (const [value, id] of [["flow", "top"], ["rotation", "sectors"], ["breadth", "breadth"], ["pulse", "top"], ["nothing", "top"]] as const) {
    test(`?view=${value}로 열면 ${id} 구획에서 시작한다`, async ({ page }) => {
      await page.goto(`/market?view=${value}`);
      await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
      if (id === "top") {
        await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
      } else {
        await expect.poll(async () => Math.round(await offsetBelowBar(page, section(page, id)))).toBeLessThanOrEqual(10);
        evidence(`view=${value}`, await offsetBelowBar(page, section(page, id)));
      }
    });
  }

  test("첫 구획: 코스피·코스닥·선물 3열 카드가 1440px와 1024px에서 나란히 서고 높이가 353px 이하이며 한 차트에 손을 올리면 3개 카드가 같은 시각으로 함께 움직인다", async ({ page }, testInfo) => {
    await loaded(page);
    await expect(top(page).locator("button.mk-icard")).toHaveCount(0);
    await expect(top(page).locator("article.mk-mcol")).toHaveCount(3);

    const [kospiBox, kosdaqBox, futuresBox] = await marketColBoxes(page);
    expect(Math.abs(kospiBox.y - kosdaqBox.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(kosdaqBox.y - futuresBox.y)).toBeLessThanOrEqual(1);
    expect(kospiBox.x).toBeLessThan(kosdaqBox.x);
    expect(kosdaqBox.x).toBeLessThan(futuresBox.x);

    const heights = { kospi: Math.round(kospiBox.height), kosdaq: Math.round(kosdaqBox.height), futures: Math.round(futuresBox.height) };
    evidence("3열 카드 높이(1440px, 오늘)", heights);
    for (const height of Object.values(heights)) {
      expect(height).toBeLessThanOrEqual(MAX_CARD_HEIGHT_PX);
    }

    const beforeLegends = await Promise.all(MARKET_COLS.map((col) => marketCol(page, col).locator(".mk-mcol-legend").innerText()));
    const beforeKospiPrice = await marketCol(page, "kospi").getByTestId("index-level").innerText();
    const beforeKosdaqPrice = await marketCol(page, "kosdaq").getByTestId("index-level").innerText();
    const beforeFuturesPrice = await marketCol(page, "futures").getByTestId("futures-price").innerText();
    for (const col of MARKET_COLS) {
      await expect(marketCol(page, col).getByTestId("card-hover-at")).toHaveText("");
    }

    const pointer = marketCol(page, "kospi").locator('.mk-mcol-plot[data-kind="flow"]').getByTestId("flow-pointer");
    const pointerBox = (await pointer.boundingBox())!;
    await page.mouse.move(pointerBox.x + 1, pointerBox.y + pointerBox.height / 2);

    for (let index = 0; index < MARKET_COLS.length; index += 1) {
      const col = marketCol(page, MARKET_COLS[index]!);
      await expect(col.locator('.mk-mcol-plot[data-kind="level"] .mk-lines-cursor')).toBeVisible();
      await expect(col.locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-cursor')).toBeVisible();
      await expect(col.getByTestId("card-hover-at")).toHaveText("09:00");
      await expect.poll(() => col.locator(".mk-mcol-legend").innerText()).not.toBe(beforeLegends[index]);
    }
    await expect(marketCol(page, "kospi").getByTestId("index-level")).not.toHaveText(beforeKospiPrice);
    await expect(marketCol(page, "kosdaq").getByTestId("index-level")).not.toHaveText(beforeKosdaqPrice);
    await expect(marketCol(page, "futures").getByTestId("futures-price")).not.toHaveText(beforeFuturesPrice);
    const hoverShot = testInfo.outputPath("three-up-sync-hover.png");
    await top(page).screenshot({ path: hoverShot });
    evidence("3열 연동 손 올림 화면", hoverShot);

    await page.mouse.move(0, 0);
    for (let index = 0; index < MARKET_COLS.length; index += 1) {
      const col = marketCol(page, MARKET_COLS[index]!);
      await expect(col.locator(".mk-lines-cursor")).toHaveCount(0);
      await expect(col.getByTestId("card-hover-at")).toHaveText("");
      await expect.poll(() => col.locator(".mk-mcol-legend").innerText()).toBe(beforeLegends[index]);
    }
    await expect(marketCol(page, "kospi").getByTestId("index-level")).toHaveText(beforeKospiPrice);
    await expect(marketCol(page, "kosdaq").getByTestId("index-level")).toHaveText(beforeKosdaqPrice);
    await expect(marketCol(page, "futures").getByTestId("futures-price")).toHaveText(beforeFuturesPrice);

    await page.setViewportSize({ width: 1024, height: 900 });
    const [kospi1024, kosdaq1024, futures1024] = await marketColBoxes(page);
    expect(Math.abs(kospi1024.y - kosdaq1024.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(kosdaq1024.y - futures1024.y)).toBeLessThanOrEqual(1);
    expect(kospi1024.x).toBeLessThan(kosdaq1024.x);
    expect(kosdaq1024.x).toBeLessThan(futures1024.x);
  });

  test("각 시장 카드는 머리·지수·수급·범례·현황 순서를 지키고 누적 순매수 문구와 비율 막대가 없으며 핵심 지표를 모두 보인다", async ({ page }) => {
    await loaded(page);
    await expect(top(page).locator(".mk-breadth-ratio")).toHaveCount(0);

    for (const col of MARKET_COLS) {
      const cardEl = marketCol(page, col);
      await expect(cardEl).not.toContainText("누적 순매수");
      await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
      await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] text, .mk-lines-end-label')).toHaveCount(0);

      const [headBox, levelBox, flowBox, legendBox, footBox] = await Promise.all([
        cardEl.locator("header.mk-mcol-head").boundingBox(),
        cardEl.locator('.mk-mcol-plot[data-kind="level"]').boundingBox(),
        cardEl.locator('.mk-mcol-plot[data-kind="flow"]').boundingBox(),
        cardEl.locator(".mk-mcol-legend").boundingBox(),
        cardEl.getByTestId("card-status").boundingBox(),
      ]);
      expect(headBox!.y + headBox!.height).toBeLessThanOrEqual(levelBox!.y + 1);
      expect(levelBox!.y + levelBox!.height).toBeLessThanOrEqual(flowBox!.y + 1);
      expect(flowBox!.y + flowBox!.height).toBeLessThanOrEqual(legendBox!.y + 1);
      expect(legendBox!.y + legendBox!.height).toBeLessThanOrEqual(footBox!.y + 1);
    }

    for (const market of ["kospi", "kosdaq"] as const) {
      const status = marketCol(page, market).getByTestId("card-status");
      const labels = await status.locator("> div small").allTextContents();
      expect(labels).toEqual(["상승", "보합", "하락", "거래대금", "프로그램", "상한가 · 하한가"]);
    }
    const kospiStatus = marketCol(page, "kospi").getByTestId("card-status");
    await expect(kospiStatus.locator('[data-stat="rising"] b')).toHaveText("520");
    await expect(kospiStatus.locator('[data-stat="tradeValue"] b')).toHaveText("8.5조");
    await expect(kospiStatus.locator('[data-stat="program"] b')).toContainText("억");
    await expect(kospiStatus.locator('[data-stat="upperLimit"]')).toHaveText("3");
    await expect(kospiStatus.locator('[data-stat="lowerLimit"]')).toHaveText("1");

    const kosdaqStatus = marketCol(page, "kosdaq").getByTestId("card-status");
    await expect(kosdaqStatus.locator('[data-stat="rising"] b')).toHaveText("800");
    await expect(kosdaqStatus.locator('[data-stat="tradeValue"] b')).toHaveText("6.0조");
    await expect(kosdaqStatus.locator('[data-stat="upperLimit"]')).toHaveText("5");
    await expect(kosdaqStatus.locator('[data-stat="lowerLimit"]')).toHaveText("2");

    const futuresStatus = marketCol(page, "futures").getByTestId("card-status");
    const futuresLabels = await futuresStatus.locator("> div small").allTextContents();
    expect(futuresLabels).toEqual(["베이시스", "미결제약정", "거래량", "VKOSPI", "외국인 계약", "기관 계약"]);
    await expect(futuresStatus.locator('[data-stat="basis"] b')).toHaveText("+1.15");
    await expect(futuresStatus.locator('[data-stat="openInterest"] b')).toHaveText("312,480");
    await expect(futuresStatus.locator('[data-stat="volume"] b')).toHaveText("214,906");
    await expect(futuresStatus.locator('[data-stat="vkospi"] b')).toContainText("18.40");
    await expect(futuresStatus.locator('[data-stat="futuresForeignContracts"] b')).toHaveText("−360");
    await expect(futuresStatus.locator('[data-stat="futuresInstitutionContracts"] b')).toHaveText("+240");
  });

  test("외국인·기관·개인 선 색과 범례 표식은 다크·라이트 테마 모두 지정 RGB와 1.25px 두께를 유지한다", async ({ page }) => {
    await loaded(page);
    const kospi = marketCol(page, "kospi");

    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((nextTheme) => {
        document.documentElement.dataset.theme = nextTheme;
      }, theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const [line, color] of INVESTOR_COLORS) {
        const path = kospi.locator(`.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="${line}"]`);
        const swatch = kospi.locator(`.mk-mcol-legend .mk-swatch[data-line="${line}"]`);
        await expect(path).toHaveCSS("stroke", color);
        await expect(path).toHaveCSS("stroke-width", "1.25px");
        await expect(swatch).toHaveCSS("border-top-color", color);
      }
    }
  });

  test("기관 세부 순매수는 순매수 상위 바로 위에 코스피·코스닥을 함께 보이고, 주체를 켜면 양 시장 차트와 범례 아래 줄에 표시되며 표 위치가 흔들리지 않는다. 기간·단위는 전체 구획에 함께 적용된다", async ({ page, scenario }) => {
    await loaded(page);
    const detailSection = section(page, "detail");
    const leadersSection = section(page, "leaders");
    const detail = page.getByTestId("institution-detail");
    const detailWrap = detailSection.locator(".mk-dt-wrap");

    const [detailBox, leadersBox] = [(await detailSection.boundingBox())!, (await leadersSection.boundingBox())!];
    expect(detailBox.y + detailBox.height).toBeLessThan(leadersBox.y);
    await expect(detail.locator('.mk-dt-market[data-market="kospi"]')).toContainText("코스피");
    await expect(detail.locator('.mk-dt-market[data-market="kosdaq"]')).toContainText("코스닥");
    expect(await detail.locator("button.mk-dt-name").allTextContents()).toEqual([
      "금융투자",
      "투신",
      "연기금등",
      "사모펀드",
      "보험",
      "은행",
      "기타금융",
      "국가",
      "기타법인",
      "차익",
      "비차익",
    ]);

    await scroller(page).evaluate((root) => root.scrollTo({ top: 60, behavior: "instant" }));
    const bankBtn = detail.locator('button.mk-dt-name[data-line="bank"]');
    const beforeTop = await detailWrap.evaluate((element) => element.getBoundingClientRect().top);
    await bankBtn.click();
    await expect(bankBtn).toHaveAttribute("aria-pressed", "true");
    await expect(bankBtn.locator(".mk-swatch")).toHaveCount(1);

    for (const market of ["kospi", "kosdaq"] as const) {
      const col = marketCol(page, market);
      await expect(col.locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="bank"]')).toHaveCount(1);
      const extra = col.getByTestId("card-extra-lines");
      await expect(extra.locator('span[data-line="bank"]')).toBeVisible();
      const [legendBox, extraBox, footBox] = await Promise.all([
        col.locator(".mk-mcol-legend").boundingBox(),
        extra.boundingBox(),
        col.getByTestId("card-status").boundingBox(),
      ]);
      expect(extraBox!.y).toBeGreaterThanOrEqual(legendBox!.y + legendBox!.height - 1);
      expect(extraBox!.y + extraBox!.height).toBeLessThanOrEqual(footBox!.y + 1);
    }
    await expect(marketCol(page, "futures").locator('[data-line="bank"]')).toHaveCount(0);

    const afterTop = await detailWrap.evaluate((element) => element.getBoundingClientRect().top);
    evidence("기관 세부 토글 전후 위치(px)", { beforeTop, afterTop, delta: afterTop - beforeTop });
    expect(Math.abs(afterTop - beforeTop)).toBeLessThanOrEqual(1);

    await bankBtn.click();
    await expect(bankBtn).toHaveAttribute("aria-pressed", "false");
    const untoggleTop = await detailWrap.evaluate((element) => element.getBoundingClientRect().top);
    expect(Math.abs(untoggleTop - afterTop)).toBeLessThanOrEqual(1);
    await expect(marketCol(page, "kospi").locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="bank"]')).toHaveCount(0);

    const periodGroup = bar(page).getByRole("group", { name: "기간" });
    const unitGroup = bar(page).getByRole("group", { name: "단위" });
    await periodGroup.getByRole("button", { name: "60일", exact: true }).click();
    await expect(periodGroup.getByRole("button", { name: "60일", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(detailSection.locator(".mk-section-meta")).toContainText("최근 60일 누적");
    await expect(detailSection.getByTestId("institution-detail-coverage")).toHaveText("3/60일");
    await expect(detail.locator('.mk-dt-cell[data-market="kospi"][data-line="financialInvestment"] b')).toHaveText("−240억");
    await expect(detail.locator('.mk-dt-cell[data-market="kospi"][data-line="arbitrage"] b')).toHaveText("−10억");
    await expect(detail.locator('.mk-dt-cell[data-market="kospi"][data-line="nonArbitrage"] b')).toHaveText("+140억");

    await unitGroup.getByRole("button", { name: "주", exact: true }).click();
    await expect(card(page, "거래대금 추이").getByRole("list", { name: /주/ }).first()).toBeVisible();
    const calls = scenario.requests.map((request) => new URL(request.url())).filter((url) => /\/api\/market-overview\/(flow|turnover|credit)$/.test(url.pathname));
    evidence("기간 요청", calls.map((url) => `${url.pathname.split("/").at(-1)}:${url.searchParams.get("market")}:${url.searchParams.get("period")}`));
    expect(calls.filter((url) => url.searchParams.get("period") === "60").map((url) => url.pathname.split("/").at(-1))).toEqual(expect.arrayContaining(["flow", "turnover", "credit"]));
  });

  test("1440px·1024px의 다크·라이트 테마와 390px 모바일에서 가로 넘침이 없고 390px에서는 3열 카드가 세로로 쌓인다", async ({ page }) => {
    await loaded(page);
    for (const width of [1440, 1024] as const) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ["dark", "light"] as const) {
        await page.evaluate((nextTheme) => {
          document.documentElement.dataset.theme = nextTheme;
        }, theme);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const overflow = await main(page).evaluate((root) => root.scrollWidth - root.clientWidth);
        expect(overflow, `${width}px ${theme} 가로 넘침`).toBeLessThanOrEqual(0);
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const phoneScreen = page.getByTestId("phone-market-screen");
    await expect(phoneScreen).toBeVisible();
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(mobileOverflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("tablist", { name: "시장 종합 하단 메뉴" }).getByRole("tab")).toHaveText([
      "수급",
      "업종 · 테마",
      "등락 · 공시",
    ]);
    await expect(phoneScreen.getByTestId("phone-market-index-strip")).toBeVisible();
    await expect(phoneScreen.getByTestId("phone-institution-detail")).toBeVisible();
    await expect(phoneScreen.getByTestId("phone-market-rotation")).toHaveCount(0);
    await expect(phoneScreen.getByTestId("phone-breadth-distribution")).toHaveCount(0);
  });

  test("한 줄 그래프(신용융자·20일선 위 비율): 손을 올리면 머리 줄에 날짜와 값이 보이고 그래프 위에 글자가 겹치지 않는다", async ({ page }) => {
    await loaded(page);
    const credit = card(page, "신용융자 잔고");
    const pointer = credit.getByTestId("flow-pointer").first();
    await credit.scrollIntoViewIfNeeded();
    const box = (await pointer.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
    const text = credit.getByTestId("credit-hover");
    await expect(text).toBeVisible();
    evidence("신용융자 머리 줄", await text.innerText());
    expect(await text.innerText()).toMatch(/\d/);
    expect(await credit.locator(".mk-lines-tip").count()).toBe(0);
    const [textBox, plot] = [(await text.boundingBox())!, (await credit.locator(".mk-lines-flow").first().boundingBox())!];
    expect(textBox.y + textBox.height).toBeLessThanOrEqual(plot.y);

    const ma = card(page, "이동평균선 위 종목");
    await ma.scrollIntoViewIfNeeded();
    const maBox = (await ma.getByTestId("ma-pointer").boundingBox())!;
    await page.mouse.move(maBox.x + maBox.width * 0.1, maBox.y + maBox.height / 2);
    evidence("MA20 머리 줄", await ma.getByTestId("ma-hover").innerText());
    await expect(ma.getByTestId("ma-hover")).toContainText("%");
  });

  test("순매수 상위: 주체를 고르면 네 열(코스피 순매수·순매도, 코스닥 순매수·순매도)에 다섯 종목이 순위·이름·금액·등락률로 보인다", async ({ page, scenario }) => {
    await loaded(page);
    const leaders = section(page, "leaders");
    const pills = await leaders.locator(".mk-pills button").allTextContents();
    evidence("주체 알약", pills);
    expect(pills).toEqual(["외국인", "기관계", "금융투자", "투신", "연기금등", "보험", "은행", "기타금융", "국가"]);
    const columns = leaders.getByTestId("net-leaders").locator("section.mk-quad-col");
    expect(await columns.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual(["코스피 순매수", "코스피 순매도", "코스닥 순매수", "코스닥 순매도"]);
    for (let at = 0; at < 4; at += 1) {
      const rows = columns.nth(at).locator(".mk-rank-row");
      await expect(rows).toHaveCount(5);
      await expect(rows.first().locator(".mk-rank-no")).toHaveText("1");
      await expect(rows.first().locator(".mk-rank-name b")).not.toHaveText("");
      await expect(rows.first().locator(".mk-rank-value b")).toContainText("억");
      await expect(rows.first().locator("svg, img, .symbol-mark").first()).toBeVisible();
    }
    const rowHeights = await columns.first().locator(".mk-rank-row").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
    evidence("목록 줄 높이", rowHeights);
    await leaders.getByRole("button", { name: "기관계", exact: true }).click();
    await expect(leaders.getByRole("button", { name: "기관계", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => scenario.requests.filter((request) => request.url().includes("/net-leaders?investor=institution")).length).toBeGreaterThan(0);
  });

  test("순매수 상위: 새 주체의 응답을 기다리는 동안 이전 주체의 종목을 보이지 않고 골격을 보인다", async ({ page, scenario }) => {
    await loaded(page);
    const leaders = section(page, "leaders");
    await expect(leaders.locator(".mk-rank-row")).toHaveCount(20);
    const held = scenario.hold((url) => url.pathname === "/api/market-overview/net-leaders" && url.searchParams.get("investor") === "institution");
    await leaders.getByRole("button", { name: "기관계", exact: true }).click();
    await held.received;
    await expect(leaders.getByRole("status", { name: "순매수 상위 종목을 받는 중" })).toBeVisible();
    await expect(leaders.locator(".mk-rank-row")).toHaveCount(0);
    held.reply({ body: marketOverviewBaseline(new URL("http://host/api/market-overview/net-leaders?investor=institution"), "GET")!.body });
    await expect(leaders.locator(".mk-rank-row")).toHaveCount(20);
  });

  test("순매수 상위·특징 종목은 화면 가까이 올 때까지 요청하지 않는다", async ({ page, scenario }) => {
    await page.goto("/market");
    await expect(marketCol(page, "kospi")).toBeVisible();
    await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
    const paths = () => scenario.requests.map((request) => new URL(request.url()).pathname);
    expect(paths()).not.toContain("/api/market-overview/featured");
    await section(page, "featured").scrollIntoViewIfNeeded();
    await expect(section(page, "featured").locator(".mk-rank-row").first()).toBeVisible();
    expect(paths()).toContain("/api/market-overview/featured");
  });

  test("업종·테마: 업종 지도와 순환 지도는 같은 너비이고, 업종 순위 표는 위·아래 5개 뒤 펼치면 전부 보이며 업종을 누르면 순환 지도에서 궤적이 켜진다", async ({ page }) => {
    await loaded(page);
    const [sectorBox, rrgBox] = [(await card(page, "업종 지도").boundingBox())!, (await card(page, "순환 지도").boundingBox())!];
    evidence("업종 지도 / 순환 지도 너비", { sector: sectorBox.width, rrg: rrgBox.width, rrgSvgHeight: (await card(page, "순환 지도").locator(".mk-rrg-svg").boundingBox())!.height, mapHeight: (await card(page, "업종 지도").locator(".mk-map").first().boundingBox())!.height });
    expect(Math.abs(sectorBox.width - rrgBox.width)).toBeLessThanOrEqual(1);

    const table = card(page, "업종 순위");
    const kospi = table.getByRole("table", { name: "코스피 업종 순위" });
    const kosdaq = table.getByRole("table", { name: "코스닥 업종 순위" });
    expect(await kospi.locator("thead th").allTextContents()).toEqual(expect.arrayContaining(["등락률", "거래대금", "외국인", "기관", "개인"]));
    const [left, right] = [(await kospi.boundingBox())!, (await kosdaq.boundingBox())!];
    expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
    const before = await kospi.locator("tbody tr").count();
    evidence("업종 표 줄 수(접힘)", { kospi: before, kosdaq: await kosdaq.locator("tbody tr").count() });
    expect(before).toBe(11);
    await kospi.getByRole("button", { name: /더 보기/ }).click();
    await expect(kospi.locator("tbody tr")).toHaveCount(14);
    evidence("업종 표 줄 수(펼침)", await kospi.locator("tbody tr").count());

    await expect(page.locator("#mk-section-themes")).toHaveCount(0);
    const rrg = card(page, "순환 지도");
    await kospi.getByRole("button", { name: "금융업", exact: true }).click();
    await expect(page).toHaveURL(/rrg=sectors/);
    await expect(rrg.getByRole("button", { name: "업종", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(rrg.locator(".mk-rrg-series")).toHaveCount(1);
    const row = rrg.locator('.mk-rrg-row[data-selected="true"]');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("금융업");
    await expect(row).toHaveAttribute("aria-pressed", "true");
  });

  test("특징 종목은 네 카드이고 종목 수와 다섯 종목을 보인다. 공시는 알약 개수와 두 열 목록이다. 머리 줄에는 세션 이름과 갱신 주기가 없다", async ({ page }) => {
    await loaded(page);
    const featured = section(page, "featured").getByTestId("featured");
    const cards = featured.locator("section.mk-card");
    await expect(cards).toHaveCount(4);
    expect(await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual(["상한가", "신고가", "거래량 급증", "VI 발동"]);
    for (let at = 0; at < 4; at += 1) {
      await expect(cards.nth(at).getByTestId("featured-total")).toContainText("종목");
      await expect(cards.nth(at).locator(".mk-rank-row")).toHaveCount(5);
    }
    evidence("특징 종목 총수", await featured.getByTestId("featured-total").allTextContents());
    await cards.nth(0).getByRole("button", { name: "하한", exact: true }).click();
    await expect(cards.nth(0)).toHaveAttribute("aria-label", "하한가");
    await expect(cards.nth(0).locator(".mk-rank-row")).toHaveCount(2);
    await cards.nth(1).getByRole("button", { name: "신저", exact: true }).click();
    await expect(cards.nth(1)).toHaveAttribute("aria-label", "신저가");

    const disclosures = section(page, "disclosures");
    const pills = await disclosures.locator(".mk-pills button").allInnerTexts();
    evidence("공시 알약", pills.map((text) => text.replace(/\s+/g, " ")));
    expect(pills.map((text) => text.replace(/\s*\d+$/, "").trim())).toEqual(["전체", "수주·계약", "주주환원", "실적", "증자·CB"]);
    const columnCount = await disclosures.locator(".mk-disc-list").evaluate((element) => getComputedStyle(element).columnCount);
    expect(columnCount).toBe("2");
    await disclosures.locator(".mk-pills").getByRole("button", { name: /^실적/ }).click();
    await expect(disclosures.locator(".mk-disc-item").first()).toHaveAttribute("data-category", "earnings");
  });
});

test.describe("정규장 중 머리 줄", () => {
  test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

  test("정상 상태의 신선도 줄에는 세션 이름과 갱신 주기가 없다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await page.goto("/market");
    const freshness = page.getByRole("status", { name: "자료 신선도" });
    await expect(freshness).toHaveAttribute("data-tone", "ok");
    await expect(freshness.locator("[data-phase]")).toHaveAttribute("data-phase", "regular");
    const text = ((await freshness.textContent()) ?? "").trim();
    evidence("신선도 문구", text);
    expect(text).not.toMatch(/정규장|갱신/);
  });
});

test.describe("1920×1080", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("본문 너비는 1680을 넘지 않는다", async ({ page }, testInfo) => {
    await loaded(page);
    const width = await top(page).evaluate((element) => element.getBoundingClientRect().width);
    const frame = await main(page).locator(".page-frame, .mk-page").first().evaluate((element) => element.getBoundingClientRect().width);
    evidence("1920 본문 너비", { top: width, frame });
    expect(width).toBeLessThanOrEqual(1680);
    await page.screenshot({ path: testInfo.outputPath("full-1920.png") });
    evidence("1920 화면", testInfo.outputPath("full-1920.png"));
  });
});
