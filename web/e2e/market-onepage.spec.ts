import type { Locator, Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { card, detailAmount, detailButton, featuredPick, featuredRows, leaderRows, lineEnd, main, marketCol, openView, periodGroup, rotationMap, section, unitGroup, viewButton } from "./fixtures/market-page";
import { expect, test } from "./harness";

const GAP_PX = 32;
const TITLE_PX = 24;
const MAX_RATIO = 7;
const MAX_CARD_HEIGHT_PX = 540;

const SECTION_IDS = ["river", "top", "leaders", "breadth", "sectors", "themes", "ranking", "disclosures", "turnoverCredit", "funds"] as const;
const SECTION_TITLES = [
  "외국인이 코스피에서 210억 원어치를 팔았습니다",
  "코스피 기관 안에서는 국가와 기타금융이 사고 금융투자와 투신이 팔았습니다",
  "오른 종목이 내린 종목보다 110개 많습니다",
  "HBM·AI반도체가 테마를 이끌고 있습니다",
  "오늘의 테마",
  "종목 순위",
  "주요 공시",
  "거래대금과 신용융자",
  "ETF 자금과 고래 체결",
];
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
  await page.goto("/home");
  await expect(section(page, "river").getByTestId("river-headline")).toBeVisible();
  for (const col of MARKET_COLS) {
    await expect(marketCol(page, col)).toBeVisible();
    await expect(marketCol(page, col).locator('.mk-mcol-plot[data-kind="flow"] .mk-lines-plot')).toBeVisible();
  }
  await section(page, "leaders").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("institution-detail")).toBeVisible();
  await expect(leaderRows(page).first()).toBeVisible();
  await expect(rotationMap(page).locator(".rt-mark").first()).toBeVisible();
  await expect(section(page, "sectors").locator(".mk-tile").first()).toBeVisible();
  await section(page, "breadth").scrollIntoViewIfNeeded();
  await expect(featuredRows(page).first()).toBeVisible();
  await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
  await section(page, "turnoverCredit").scrollIntoViewIfNeeded();
  await expect(card(page, "신용융자 잔고").locator(".mk-lines-plot").first()).toBeVisible();
  await expect(card(page, "거래대금 추이").locator(".mk-turnover").first()).toBeVisible();
  await scroller(page).evaluate((root) => root.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.getByTestId("market-summary")).toHaveCount(0);
}

const atPageEnd = (page: Page): Promise<boolean> =>
  scroller(page).evaluate((element) => element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1);

async function offsetBelowBar(page: Page, target: Locator): Promise<number> {
  const [targetBox, barBox] = [(await target.boundingBox())!, (await bar(page).boundingBox())!];
  return targetBox.y - (barBox.y + barBox.height);
}

test.describe("1440×900 한 장 구성", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test(`탭 없이 구획이 정해진 차례로 쌓이고, 제목은 지금 상황을 24px 문장으로 말하며 구획 사이는 32px 여백과 1px 선이다. 카드 안에 스크롤이 없고 구획을 접는 버튼이 없으며 길이 비율은 ${MAX_RATIO} 이하다`, async ({ page }, testInfo) => {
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

    for (const id of ["disclosures", "turnoverCredit"] as const) await expect(section(page, id).getByRole("button", { name: /(접기|펼치기)$/ })).toHaveCount(0);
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

  test("위 막대는 보기 버튼 아홉 개를 한 줄에 두고 맨 아래로 스크롤해도 상단에 고정되며, 기간은 시간별 구획 안에서 고른다", async ({ page }, testInfo) => {
    await loaded(page);
    const nav = bar(page).getByRole("navigation", { name: "보기" });
    expect(await nav.getByRole("button").allTextContents()).toEqual(["돈의 흐름", "시간별", "주체와 종목", "등락", "업종과 테마", "순위", "공시", "거래대금과 신용", "ETF·고래"]);
    expect((await bar(page).boundingBox())!.height).toBeLessThanOrEqual(48);
    await expect(bar(page).getByRole("group", { name: "기간" })).toHaveCount(0);
    expect(await unitGroup(page).getByRole("button").allTextContents()).toEqual(["일", "주", "월"]);
    expect(await periodGroup(page).getByRole("button").allTextContents()).toEqual(["오늘", "5일", "10일", "20일", "60일", "120일", "1년", "3년", "5년"]);

    await expect(page.getByTestId("market-summary")).toHaveCount(0);
    await expect(viewButton(page, "돈의 흐름")).toHaveAttribute("aria-current", "true");

    await openView(page, "업종과 테마");
    await expect.poll(async () => Math.round(await offsetBelowBar(page, section(page, "sectors")))).toBeLessThanOrEqual(10);
    await expect(viewButton(page, "업종과 테마")).toHaveAttribute("aria-current", "true");
    evidence("업종과 테마 버튼 뒤 구획 위치(막대 아래 px)", await offsetBelowBar(page, section(page, "sectors")));
    await expect(page.getByTestId("market-summary")).toBeVisible();
    await expect(page.getByTestId("market-summary")).toContainText("코스피");
    await expect(page.getByTestId("market-summary")).toContainText("외국인");
    await expect(page.getByTestId("market-summary")).toContainText("기관");

    await openView(page, "등락");
    await expect.poll(async () => Math.round(await offsetBelowBar(page, section(page, "breadth")))).toBeLessThanOrEqual(10);
    await expect(viewButton(page, "등락")).toHaveAttribute("aria-current", "true");

    await scroller(page).evaluate((root) => root.scrollTo({ top: root.scrollHeight, behavior: "instant" }));
    const stickyBar = (await bar(page).boundingBox())!;
    evidence("맨 아래 스크롤 뒤 상단 고정 막대", stickyBar);
    expect(stickyBar.y).toBeGreaterThanOrEqual(0);
    expect(stickyBar.y + stickyBar.height).toBeLessThanOrEqual(100);
    const stickyShot = testInfo.outputPath("bar-sticky-bottom.png");
    await page.screenshot({ path: stickyShot });
    evidence("상단 고정 막대 화면", stickyShot);

    await openView(page, "돈의 흐름");
    await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
    await expect(page.getByTestId("market-summary")).toHaveCount(0);
    await expect(viewButton(page, "돈의 흐름")).toHaveAttribute("aria-current", "true");
  });

  for (const [value, id] of [["flow", "river"], ["time", "top"], ["investors", "leaders"], ["rotation", "sectors"], ["breadth", "breadth"], ["ranking", "ranking"], ["disclosures", "disclosures"], ["money", "turnoverCredit"], ["nothing", "river"]] as const) {
    test(`?view=${value}로 열면 ${id} 구획에서 시작한다`, async ({ page }) => {
      await page.goto(`/home?view=${value}`);
      await expect(rotationMap(page).locator(".rt-mark").first()).toBeVisible();
      if (id === "river") {
        await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
      } else {
        await expect.poll(async () => (await offsetBelowBar(page, section(page, id))) <= 10.5 || (await atPageEnd(page))).toBe(true);
        await expect(section(page, id)).toBeInViewport();
        evidence(`view=${value}`, await offsetBelowBar(page, section(page, id)));
      }
    });
  }

  test("페이지를 열자마자 멀리 있는 보기를 눌러도 그 단추가 바로 켜지고 구획이 다 채워진 뒤에도 켜져 있다", async ({ page }) => {
    await page.goto("/home");
    await viewButton(page, "공시").click();
    await expect(viewButton(page, "공시")).toHaveAttribute("aria-current", "true");
    await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeInViewport();
    await expect(featuredRows(page).first()).toBeVisible();
    await expect(viewButton(page, "공시")).toHaveAttribute("aria-current", "true");
  });

  test("화면 끝에 있어 위로 끝까지 올라오지 않는 구획도 고른 보기가 켜져 있고, 직접 스크롤하면 맨 아래 구획이 켜진다", async ({ page }) => {
    await page.goto("/home?view=funds");
    await expect(rotationMap(page).locator(".rt-mark").first()).toBeVisible();
    await expect(section(page, "funds")).toBeInViewport();
    await expect(viewButton(page, "ETF·고래")).toHaveAttribute("aria-current", "true");
    await openView(page, "공시");
    await expect(viewButton(page, "공시")).toHaveAttribute("aria-current", "true");
    await openView(page, "거래대금과 신용");
    await expect(viewButton(page, "거래대금과 신용")).toHaveAttribute("aria-current", "true");

    await page.keyboard.press("Home");
    await expect(viewButton(page, "돈의 흐름")).toHaveAttribute("aria-current", "true");
    await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
    await page.keyboard.press("End");
    await expect(viewButton(page, "ETF·고래")).toHaveAttribute("aria-current", "true");
    await openView(page, "거래대금과 신용");
    await expect(viewButton(page, "거래대금과 신용")).toHaveAttribute("aria-current", "true");

    await scroller(page).hover();
    await page.mouse.wheel(0, -200);
    await page.mouse.wheel(0, 1_200);
    await expect(viewButton(page, "ETF·고래")).toHaveAttribute("aria-current", "true");
  });

  test("시간별: 코스피·코스닥·선물 3열 카드가 1440px와 1024px에서 나란히 서고 높이가 540px 이하이며 한 차트에 손을 올리면 3개 카드가 같은 시각으로 함께 움직인다", async ({ page }, testInfo) => {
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

    await top(page).scrollIntoViewIfNeeded();
    const beforeLegends = await Promise.all(MARKET_COLS.map((col) => marketCol(page, col).locator(".mk-line-ends").innerText()));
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
      await expect.poll(() => col.locator(".mk-line-ends").innerText()).not.toBe(beforeLegends[index]);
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
      await expect.poll(() => col.locator(".mk-line-ends").innerText()).toBe(beforeLegends[index]);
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

  test("각 시장 카드는 머리·지수·수급·현황 순서를 지키고 선 끝에 주체 이름과 값을 붙이며 핵심 지표를 모두 보인다", async ({ page }) => {
    await loaded(page);
    for (const col of MARKET_COLS) {
      const cardEl = marketCol(page, col);
      await expect(cardEl).not.toContainText("누적 순매수");
      await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] .mk-line:not([data-line="level"])')).toHaveCount(3);
      await expect(cardEl.locator('.mk-mcol-plot[data-kind="flow"] text')).toHaveCount(0);
      for (const [line] of INVESTOR_COLORS) await expect(lineEnd(cardEl, line)).toHaveText(/억$/);

      const [headBox, levelBox, flowBox, footBox] = await Promise.all([
        cardEl.locator("header.mk-mcol-head").boundingBox(),
        cardEl.locator('.mk-mcol-plot[data-kind="level"]').boundingBox(),
        cardEl.locator('.mk-mcol-plot[data-kind="flow"]').boundingBox(),
        cardEl.getByTestId("card-status").boundingBox(),
      ]);
      expect(headBox!.y + headBox!.height).toBeLessThanOrEqual(levelBox!.y + 1);
      expect(levelBox!.y + levelBox!.height).toBeLessThanOrEqual(flowBox!.y + 1);
      expect(flowBox!.y + flowBox!.height).toBeLessThanOrEqual(footBox!.y + 1);
    }

    for (const market of ["kospi", "kosdaq"] as const) {
      const status = marketCol(page, market).getByTestId("card-status");
      const labels = await status.locator("> div small").allTextContents();
      expect(labels).toEqual(["보합", "거래대금", "프로그램", "상한가 · 하한가"]);
    }
    const kospiStatus = marketCol(page, "kospi").getByTestId("card-status");
    await expect(marketCol(page, "kospi").getByTestId("card-breadth")).toHaveAccessibleName("상승 520, 보합 60, 하락 310");
    await expect(kospiStatus.locator('[data-stat="tradeValue"] b')).toHaveText("8.5조");
    await expect(kospiStatus.locator('[data-stat="program"] b')).toContainText("억");
    await expect(kospiStatus.locator('[data-stat="upperLimit"]')).toHaveText("3");
    await expect(kospiStatus.locator('[data-stat="lowerLimit"]')).toHaveText("1");

    const kosdaqStatus = marketCol(page, "kosdaq").getByTestId("card-status");
    await expect(marketCol(page, "kosdaq").getByTestId("card-breadth")).toHaveAccessibleName("상승 800, 보합 80, 하락 900");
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

  test("외국인·기관·개인 선과 선 끝 이름표는 다크·라이트 테마 모두 지정 RGB와 2px 두께를 유지한다", async ({ page }) => {
    await loaded(page);
    const kospi = marketCol(page, "kospi");

    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((nextTheme) => {
        document.documentElement.dataset.theme = nextTheme;
      }, theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const [line, color] of INVESTOR_COLORS) {
        const path = kospi.locator(`.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="${line}"]`);
        const label = kospi.locator(`.mk-line-ends li[data-line="${line}"]`);
        await expect(path).toHaveCSS("stroke", color);
        await expect(path).toHaveCSS("stroke-width", "2px");
        await expect(label).toHaveCSS("border-left-color", color);
      }
    }
  });

  test("주체와 종목: 세부 주체를 켜면 코스피·코스닥 그래프에 선과 값이 붙고 선물에는 없으며 누른 자리가 흔들리지 않는다. 기간과 단위는 전체 구획에 함께 적용된다", async ({ page, scenario }) => {
    await loaded(page);
    const detail = page.getByTestId("institution-detail");
    expect(await detail.locator(".iv-detail-name").allTextContents()).toEqual(["금융투자", "투신", "연기금등", "사모펀드", "보험", "은행", "기타금융", "국가", "기타법인", "차익", "비차익"]);
    await expect(detailAmount(page, "kospi", "bank")).toHaveAccessibleName("코스피 +30억");
    await expect(detailAmount(page, "kosdaq", "bank")).toHaveAccessibleName("코스닥 +30억");

    const bank = detailButton(page, "bank");
    await bank.scrollIntoViewIfNeeded();
    const topOf = () => detail.evaluate((element) => element.getBoundingClientRect().top);
    const beforeTop = await topOf();
    await bank.click();
    await expect(bank).toHaveAttribute("aria-pressed", "true");
    for (const market of ["kospi", "kosdaq"] as const) {
      const col = marketCol(page, market);
      await expect(col.locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="bank"]')).toHaveCount(1);
      await expect(lineEnd(col, "bank")).toHaveText("+30억");
    }
    await expect(marketCol(page, "futures").locator('[data-line="bank"]')).toHaveCount(0);
    expect(Math.abs((await topOf()) - beforeTop)).toBeLessThanOrEqual(1);

    await detailButton(page, "state").click();
    await expect(bank).toHaveAttribute("aria-pressed", "false");
    await expect(marketCol(page, "kospi").locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="bank"]')).toHaveCount(0);
    await expect(lineEnd(marketCol(page, "kospi"), "state")).toHaveText("+90억");
    await detailButton(page, "state").click();
    await expect(detailButton(page, "state")).toHaveAttribute("aria-pressed", "false");
    await expect(marketCol(page, "kospi").locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="state"]')).toHaveCount(0);

    await periodGroup(page).getByRole("button", { name: "60일", exact: true }).click();
    await expect(periodGroup(page).getByRole("button", { name: "60일", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(section(page, "leaders").locator(".mk-section-meta")).toContainText("막대는 최근 3일 합계(세부 주체는 3/60일만 있음)");
    await expect(section(page, "leaders").getByTestId("institution-detail-coverage")).toHaveText("3/60일");
    await expect(detailAmount(page, "kospi", "financialInvestment")).toHaveText("−240억");
    await expect(detailAmount(page, "kospi", "arbitrage")).toHaveText("−10억");
    await expect(detailAmount(page, "kospi", "nonArbitrage")).toHaveText("+140억");

    await unitGroup(page).getByRole("button", { name: "주", exact: true }).click();
    await section(page, "turnoverCredit").scrollIntoViewIfNeeded();
    await expect(card(page, "거래대금 추이").getByRole("list", { name: /주/ }).first()).toBeVisible();
    const sixtyDayCalls = () =>
      scenario.requests
        .map((request) => new URL(request.url()))
        .filter((url) => /\/api\/market-overview\/(flow|turnover|credit)$/.test(url.pathname) && url.searchParams.get("period") === "60")
        .map((url) => url.pathname.split("/").at(-1));
    await expect.poll(sixtyDayCalls).toEqual(expect.arrayContaining(["flow", "turnover", "credit"]));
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
    await page.goto("/market");
    const phoneScreen = page.getByTestId("phone-market-screen");
    await expect(phoneScreen).toBeVisible();
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(mobileOverflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("tablist", { name: "시장 하단 메뉴" }).getByRole("tab")).toHaveText([
      "오늘",
      "수급",
      "업종 · 테마",
      "등락 · 공시",
    ]);
    await expect(phoneScreen.getByTestId("phone-market-index-strip")).toBeVisible();
    await expect(phoneScreen.getByTestId("phone-institution-detail")).toBeVisible();
    await expect(phoneScreen.getByTestId("phone-market-rotation")).toHaveCount(0);
    await expect(phoneScreen.getByTestId("phone-breadth-distribution")).toHaveCount(0);
  });

  test("신용융자 그래프: 손을 올리면 머리 줄에 날짜와 값이 보이고 그래프 위에 글자가 겹치지 않는다", async ({ page }) => {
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
  });

  test("주체와 종목: 외국인·기관 전체·세부 주체를 고르면 시장마다 판 종목과 산 종목 다섯 줄이 이름·등락률·금액으로 보인다", async ({ page, scenario }) => {
    await loaded(page);
    const wholes = section(page, "leaders").getByRole("group", { name: "외국인·기관 고르기" });
    await expect(wholes.getByRole("button", { name: /^외국인/ })).toHaveAttribute("aria-pressed", "true");
    await expect(leaderRows(page)).toHaveCount(20);
    for (const name of ["코스피 순매수 상위", "코스닥 순매수 상위"]) {
      const market = section(page, "leaders").getByRole("region", { name, exact: true });
      for (const side of ["sell", "buy"]) {
        const rows = market.locator(`button.iv-leader[data-side="${side}"]`);
        await expect(rows).toHaveCount(5);
        await expect(rows.first().locator(".iv-leader-name b")).not.toHaveText("");
        await expect(rows.first().locator(".iv-leader-name small")).toHaveText(/%$/);
        await expect(rows.first().locator(".iv-leader-amount")).toHaveText(/억$/);
        await expect(rows.first().locator("svg, img, .symbol-mark").first()).toBeVisible();
      }
    }

    await wholes.getByRole("button", { name: /^기관 전체/ }).click();
    await expect(wholes.getByRole("button", { name: /^기관 전체/ })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => scenario.requests.filter((request) => request.url().includes("/net-leaders?investor=institution")).length).toBeGreaterThan(0);
    await detailButton(page, "pensionFund").click();
    await expect(page.getByTestId("net-leaders").locator(".iv-leaders-who")).toContainText("연기금등은");
    await expect.poll(() => scenario.requests.filter((request) => request.url().includes("/net-leaders?investor=pensionFund")).length).toBeGreaterThan(0);
  });

  test("주체와 종목: 새 주체의 응답을 기다리는 동안 이전 주체의 종목을 보이지 않고 골격을 보인다", async ({ page, scenario }) => {
    await loaded(page);
    await expect(leaderRows(page)).toHaveCount(20);
    const held = scenario.hold((url) => url.pathname === "/api/market-overview/net-leaders" && url.searchParams.get("investor") === "institution");
    await section(page, "leaders").getByRole("button", { name: /^기관 전체/ }).click();
    await held.received;
    await expect(section(page, "leaders").getByRole("status", { name: "순매수 상위 종목을 받는 중" })).toBeVisible();
    await expect(leaderRows(page)).toHaveCount(0);
    held.reply({ body: marketOverviewBaseline(new URL("http://host/api/market-overview/net-leaders?investor=institution"), "GET")!.body });
    await expect(leaderRows(page)).toHaveCount(20);
  });

  test("특징 종목은 등락 구획이 화면 가까이 올 때까지 요청하지 않는다", async ({ page, scenario }) => {
    await page.goto("/home");
    await expect(marketCol(page, "kospi")).toBeVisible();
    await expect(rotationMap(page).locator(".rt-mark").first()).toBeVisible();
    const paths = () => scenario.requests.map((request) => new URL(request.url()).pathname);
    expect(paths()).not.toContain("/api/market-overview/featured");
    await section(page, "breadth").scrollIntoViewIfNeeded();
    await expect(featuredRows(page).first()).toBeVisible();
    expect(paths()).toContain("/api/market-overview/featured");
  });

  test("업종과 테마: 업종 지도의 색 기준을 바꾸면 칸 숫자가 그 주체의 순매수로 바뀌고, 업종을 누르면 순환 지도가 업종으로 바뀌어 그 업종만 강조된다", async ({ page }) => {
    await loaded(page);
    const sectors = section(page, "sectors");
    const kospi = sectors.getByRole("group", { name: "코스피 업종 지도" });
    const finance = kospi.locator(".mk-tile").filter({ hasText: "금융업" });
    await expect(finance.locator(".mk-tile-rate")).toHaveText("−0.80%");
    await sectors.getByRole("group", { name: "색 기준" }).getByRole("button", { name: "외국인", exact: true }).click();
    await expect(finance.locator(".mk-tile-rate")).toHaveText("−200억");
    await expect(finance).toHaveAccessibleName("금융업 −0.80%, 거래대금 1.2조, 외국인 −200억, 기관 −100억, 개인 +300억");

    await finance.click();
    await expect(page).toHaveURL(/rrg=sectors/);
    await expect(sectors.getByRole("group", { name: "테마·업종" }).getByRole("button", { name: "업종", exact: true })).toHaveAttribute("aria-pressed", "true");
    const pinned = rotationMap(page).getByRole("button", { name: /^금융업/ });
    await expect(pinned).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(0, 0);
    await expect(rotationMap(page).locator('.rt-mark[data-code][data-hot="true"]')).toHaveCount(1);
    await expect(rotationMap(page).locator(".rt-tip")).toContainText("금융업");
  });

  test("등락: 특징 종목을 고르는 단추에 종목 수가 붙고 고른 목록만 보인다. 공시는 알약 개수와 두 열 목록이다", async ({ page }) => {
    await loaded(page);
    const picks = section(page, "breadth").getByRole("group", { name: "특징 종목 고르기" }).getByRole("button");
    expect(await picks.allTextContents()).toEqual(["상한가 13", "하한가 9", "신고가 13", "신저가 10", "거래량 급증 13", "VI 발동 13"]);
    const featured = section(page, "breadth").getByTestId("featured");
    await expect(featured.getByRole("heading", { name: "상한가" })).toBeVisible();
    await expect(featuredRows(page)).not.toHaveCount(0);
    await featuredPick(page, /^하한가/).click();
    await expect(featured.getByRole("heading", { name: "하한가" })).toBeVisible();
    await expect(featuredRows(page)).toHaveCount(2);
    await featuredPick(page, /^신저가/).click();
    await expect(featured.getByRole("heading", { name: "신저가" })).toBeVisible();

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
    await page.goto("/home");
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
