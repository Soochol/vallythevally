import type { Locator, Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { card, main, openView, section, viewButton } from "./fixtures/market-page";
import { expect, test } from "./harness";

const GAP_PX = 32;
const TITLE_PX = 20;
const MAX_RATIO = 4.3;

const SECTION_IDS = ["top", "leaders", "turnoverCredit", "sectors", "themes", "breadth", "featured", "disclosures"] as const;
const SECTION_TITLES = ["순매수 상위 종목", "거래대금 · 신용융자", "업종 · 테마", "장중 테마", "등락 분포", "특징 종목", "주요 공시"];

const evidence = (name: string, value: unknown) => console.log(`[evidence] ${name} ${JSON.stringify(value)}`);

const scroller = (page: Page) => main(page);
const bar = (page: Page) => main(page).locator(".mk-bar");
const top = (page: Page) => section(page, "top");

async function loaded(page: Page) {
  await page.goto("/market");
  await expect(top(page).locator("button.mk-icard").first()).toBeVisible();
  await section(page, "leaders").scrollIntoViewIfNeeded();
  await expect(section(page, "leaders").locator(".mk-rank-row").first()).toBeVisible();
  await expect(section(page, "themes").locator(".mk-rank-row").first()).toBeVisible();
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

  test("탭 없이 구획이 정해진 차례로 쌓이고, 제목은 20px이며 구획 사이는 32px이다. 카드 안에 스크롤이 없고 길이 비율은 4.3 이하다", async ({ page }, testInfo) => {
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

  test("위 막대는 수급·업종·테마·등락·공시 버튼을 두고, 누르면 그 구획이 막대 바로 아래로 오며 지금 보는 구획을 가리킨다. 요약은 지수 카드 줄이 막대 밑으로 들어간 뒤에만 보인다", async ({ page }) => {
    await loaded(page);
    const buttons = await bar(page).getByRole("button").allTextContents();
    expect(buttons).toEqual(["수급", "업종·테마", "등락·공시"]);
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

  test("첫 구획: 지수 카드를 누르면 그래프·시장 현황·오른쪽 열이 그 시장으로 바뀌고, 시장 현황 값과 선물 값이 맞다", async ({ page }) => {
    await loaded(page);
    const status = page.getByTestId("market-status");
    const rail = page.getByTestId("institution-rail");
    const flow = card(page, "누적 순매수");
    await expect(flow.getByRole("heading", { name: "코스피 누적 순매수" })).toBeVisible();
    const stat = (id: string) => status.locator(`[data-stat="${id}"] b`);
    const kospi = { rising: await stat("rising").innerText(), foreign: await stat("foreign").innerText(), futuresForeign: await stat("futuresForeign").innerText(), futuresInstitution: await stat("futuresInstitution").innerText(), tradeValue: await stat("tradeValue").innerText(), upperLimit: await stat("upperLimit").innerText(), lowerLimit: await stat("lowerLimit").innerText() };
    evidence("코스피 시장 현황", kospi);
    expect(kospi.rising).toBe("520");
    expect(kospi.upperLimit).toBe("3");
    expect(kospi.lowerLimit).toBe("1");
    expect(kospi.futuresForeign).not.toBe("—");
    expect(kospi.futuresInstitution).not.toBe("—");
    const kospiFinancial = await rail.locator('button[data-line="financialInvestment"] b').innerText();

    await top(page).locator('button.mk-icard[data-market="kosdaq"]').click();
    await expect(top(page).locator('button.mk-icard[data-market="kosdaq"]')).toHaveAttribute("aria-pressed", "true");
    await expect(flow.getByRole("heading", { name: "코스닥 누적 순매수" })).toBeVisible();
    await expect(stat("rising")).toHaveText("800");
    await expect(stat("foreign")).not.toHaveText(kospi.foreign);
    await expect(stat("futuresForeign")).toHaveText("—");
    await expect(stat("futuresInstitution")).toHaveText("—");
    await expect(rail).toContainText("코스닥");
    expect(await rail.locator('button[data-line="financialInvestment"] b').innerText()).toBeTruthy();
    evidence("코스닥 선물", { foreign: await stat("futuresForeign").innerText(), institution: await stat("futuresInstitution").innerText(), railFinancialKospi: kospiFinancial });

    await top(page).locator('button.mk-icard[data-market="kospi"]').click();
    await expect(stat("rising")).toHaveText("520");
  });

  test("누적 그래프: 처음엔 외국인·기관·개인만, 오른쪽 열 줄을 누르면 선이 켜지고 색 표시가 붙는다. 범례는 그림 위 띠이며 손을 올리면 그 시각 값으로 바뀐다", async ({ page }, testInfo) => {
    await loaded(page);
    const flow = card(page, "누적 순매수");
    const rail = page.getByTestId("institution-rail");
    const legend = flow.getByRole("list", { name: "누적선 범례" });
    await expect(legend.locator("li[data-line]")).toHaveCount(3);
    expect(await legend.locator("li[data-line]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-line")))).toEqual(["foreign", "institution", "individual"]);
    await expect(flow.locator('.mk-lines-flow .mk-line:not([data-line="level"])')).toHaveCount(3);

    const rows = rail.locator("button.mk-rail-row");
    await expect(rows).toHaveCount(11);
    expect(await rail.locator("button.mk-rail-row .mk-rail-mark .mk-swatch").count()).toBe(0);
    const rowLabels = await rows.locator(".mk-rail-name").allTextContents();
    evidence("오른쪽 열 줄", rowLabels);
    expect(rowLabels).toEqual(["금융투자", "투신", "연기금등", "사모펀드", "보험", "은행", "기타금융", "국가", "기타법인", "차익", "비차익"]);

    await rail.locator('button[data-line="bank"]').click();
    await expect(rail.locator('button[data-line="bank"]')).toHaveAttribute("aria-pressed", "true");
    await expect(rail.locator('button[data-line="bank"] .mk-swatch')).toHaveCount(1);
    await expect(legend.locator('li[data-line="bank"]')).toBeVisible();
    await expect(flow.locator('.mk-lines-flow .mk-line[data-line="bank"]')).toHaveCount(1);
    await rail.locator('button[data-line="bank"]').click();
    await expect(legend.locator('li[data-line="bank"]')).toHaveCount(0);

    const [legendBox, plotBox] = [(await legend.boundingBox())!, (await flow.locator(".mk-lines-flow").boundingBox())!];
    evidence("범례 아래 끝 / 그림 위 끝", { legendBottom: legendBox.y + legendBox.height, plotTop: plotBox.y });
    expect(legendBox.y + legendBox.height).toBeLessThanOrEqual(plotBox.y);
    await expect(flow.locator(".mk-lines-flow text, .mk-lines-end-label")).toHaveCount(0);

    const before = await legend.innerText();
    const pointer = flow.getByTestId("flow-pointer");
    const pointerBox = (await pointer.boundingBox())!;
    await page.mouse.move(pointerBox.x + 1, pointerBox.y + pointerBox.height / 2);
    await expect(flow.getByTestId("legend-time")).not.toHaveText("");
    const hovered = await legend.innerText();
    evidence("범례 값(손 올리기 전/후)", { before, hovered });
    expect(hovered).not.toBe(before);
    await expect(flow.getByTestId("flow-hover")).toContainText("09:01");
    evidence("그래프 머리 줄", await flow.getByTestId("flow-hover").innerText());
    const hoverShot = testInfo.outputPath("flow-hover.png");
    await top(page).screenshot({ path: hoverShot });
    evidence("손 올린 화면", hoverShot);
    await page.mouse.move(0, 0);
    await expect.poll(() => legend.innerText()).toBe(before);
  });

  test("기간 화면에서는 세부 값이 —이고 줄을 못 누른다. 기간·단위는 누적·거래대금·신용융자 세 카드에 함께 적용된다", async ({ page, scenario }) => {
    await loaded(page);
    const rail = page.getByTestId("institution-rail");
    const flow = card(page, "누적 순매수");
    await flow.getByRole("button", { name: "60일", exact: true }).click();
    await expect(flow.getByRole("button", { name: "60일", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(rail.locator('button[data-line="bank"]')).toBeDisabled();
    expect(await rail.locator("button.mk-rail-row b").allTextContents()).toEqual(Array(11).fill("—"));
    await flow.getByRole("button", { name: "주", exact: true }).click();
    await expect(card(page, "거래대금 추이").getByRole("list", { name: /주/ }).first()).toBeVisible();
    const calls = scenario.requests.map((request) => new URL(request.url())).filter((url) => /\/api\/market-overview\/(flow|turnover|credit)$/.test(url.pathname));
    evidence("기간 요청", calls.map((url) => `${url.pathname.split("/").at(-1)}:${url.searchParams.get("market")}:${url.searchParams.get("period")}`));
    expect(calls.filter((url) => url.searchParams.get("period") === "60").map((url) => url.pathname.split("/").at(-1))).toEqual(expect.arrayContaining(["flow", "turnover", "credit"]));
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
    await expect(top(page).locator("button.mk-icard").first()).toBeVisible();
    await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
    const paths = () => scenario.requests.map((request) => new URL(request.url()).pathname);
    expect(paths()).not.toContain("/api/market-overview/featured");
    await section(page, "featured").scrollIntoViewIfNeeded();
    await expect(section(page, "featured").locator(".mk-rank-row").first()).toBeVisible();
    expect(paths()).toContain("/api/market-overview/featured");
  });

  test("업종·테마: 업종 지도와 순환 지도는 같은 너비이고, 업종 순위 표는 위·아래 5개 뒤 펼치면 전부 보인다. 장중 테마 줄을 누르면 순환 지도에서 그 테마가 골라진다", async ({ page }) => {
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

    const themes = section(page, "themes");
    const rows = themes.locator(".mk-rank-row");
    evidence("장중 테마 줄 수", await rows.count());
    const columnLefts = await rows.evaluateAll((nodes) => [...new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().left)))]);
    expect(columnLefts.length).toBe(4);
    const rrg = card(page, "순환 지도");
    await kospi.getByRole("button", { name: "금융업", exact: true }).click();
    await expect(page).toHaveURL(/rrg=sectors/);
    await expect(rrg.getByRole("button", { name: "업종", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(rrg.locator(".mk-rrg-readout-head strong")).toHaveText("금융업");
    const target = rows.first();
    const name = await target.locator(".mk-rank-name b").innerText();
    await target.click();
    await expect(rrg.getByRole("button", { name: "테마", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(rrg.locator(".mk-rrg-readout-head strong")).toHaveText(name);
    await expect(target).toHaveAttribute("aria-pressed", "true");
    evidence("고른 테마", name);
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
