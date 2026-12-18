import type { Locator } from "@playwright/test";
import { anyMarketOverviewCall, indexCardWithoutBreadth, marketOverviewBaseline, marketOverviewCalls, marketOverviewScopedCalls, SECTOR_NAMES } from "./fixtures/market-data";
import { card, main, revealCard, sectorTile } from "./fixtures/market-page";
import { KIS_MARKET_SOURCE, KIWOOM_MARKET_SOURCE } from "./fixtures/market-source";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, expect, fixedWait, test } from "./harness";

const PER_MARKET_CARDS = ["누적 순매수", "거래대금 추이", "업종 지도"] as const;


test("첫 화면은 코스피·코스닥을 동시에 보이고 카드를 눌러 범위를 좁히고 다시 누르면 전체로 돌아간다", async ({ page, scenario }) => {
  await page.goto("/market");
  const index = card(page, "지수 · 누적 순매수");
  await expect(index.getByText("코스피", { exact: true })).toBeVisible();
  await expect(index.getByText("코스닥", { exact: true })).toBeVisible();
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "전체" })).toHaveAttribute("aria-pressed", "true");
  for (const name of PER_MARKET_CARDS) {
    const columns = (await revealCard(page, name)).locator(".mk-market");
    await expect(columns).toHaveCount(2);
    await expect(columns.nth(0)).toHaveAttribute("aria-label", "코스피");
    await expect(columns.nth(1)).toHaveAttribute("aria-label", "코스닥");
  }
  for (const route of ["sectors", "flow/intraday", "turnover"]) {
    for (const market of ["kospi", "kosdaq"] as const) await expect.poll(() => marketOverviewCalls(scenario, route, market)).toBeGreaterThan(0);
  }

  const kosdaqTile = (await revealCard(page, "지수 · 누적 순매수")).locator('.mk-index-summary[data-market="kosdaq"]');
  await kosdaqTile.click();
  await expect(page).toHaveURL(/scope=kosdaq/);
  await expect(kosdaqTile).toHaveAttribute("aria-pressed", "true");
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" })).toHaveAttribute("aria-pressed", "true");
  for (const name of PER_MARKET_CARDS) await expect((await revealCard(page, name)).locator(".mk-market")).toHaveCount(1);
  await expect(sectorTile(page, SECTOR_NAMES.kosdaq[0]!)).toBeVisible();
  await expect(sectorTile(page, SECTOR_NAMES.kospi[0]!)).toHaveCount(0);
  await revealCard(page, "등락 종목");
  await expect.poll(() => marketOverviewScopedCalls(scenario, "derived", "kosdaq")).toBeGreaterThan(0);

  await page.reload();
  await expect(page).toHaveURL(/scope=kosdaq/);
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" })).toHaveAttribute("aria-pressed", "true");
  await expect((await revealCard(page, "지수 · 누적 순매수")).locator('.mk-index-summary[data-market="kosdaq"]')).toHaveAttribute("aria-pressed", "true");

  await card(page, "지수 · 누적 순매수").locator('.mk-index-summary[data-market="kosdaq"]').click();
  await expect(page).toHaveURL(/scope=all/);
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "전체" })).toHaveAttribute("aria-pressed", "true");
});

test("지수 종목 수가 없어도 지수·거래대금을 정상으로 보이고 상한·하한과 종목 수 줄은 그리지 않는다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/market-overview/index", { body: indexCardWithoutBreadth("kospi") });
  await page.goto("/market");
  const index = card(page, "지수 · 누적 순매수");
  const kospiTile = index.locator('.mk-index-summary[data-market="kospi"]');
  await expect(kospiTile.getByText("코스피", { exact: true })).toBeVisible();
  await expect(kospiTile.locator('[data-cell="value"]')).toContainText("8.5조");
  await expect(kospiTile.locator('[data-cell="limit"]')).toHaveCount(0);
  await expect(kospiTile.locator('[data-cell="breadth"]')).toHaveCount(0);
  await expect(index.locator(".mk-breadth-bar")).toHaveCount(0);
});

test("기간과 단위는 누적 순매수에서 바꾸고 두 시장의 누적선과 거래대금이 함께 바뀌며 새로고침해도 남는다", async ({ page, scenario }) => {
  await page.goto("/market");
  const flow = await revealCard(page, "누적 순매수");
  const periods = flow.getByRole("group", { name: "기간" });
  const units = flow.getByRole("group", { name: "단위" });
  await expect(periods.getByRole("button", { name: "오늘" })).toHaveAttribute("aria-pressed", "true");
  await expect(units).toHaveCount(0);

  await periods.getByRole("button", { name: "20일", exact: true }).click();
  await expect(units.getByRole("button", { name: "주" })).toBeDisabled();
  await periods.getByRole("button", { name: "60일" }).click();
  await expect(page).toHaveURL(/period=60/);
  for (const market of ["코스피", "코스닥"]) await expect(flow.getByRole("img", { name: `${market} 최근 60일 누적 순매수` })).toBeVisible();
  const turnover = await revealCard(page, "거래대금 추이");
  await expect(turnover.getByRole("list", { name: "일별 거래대금" })).toHaveCount(2);
  for (const market of ["kospi", "kosdaq"]) {
    for (const route of ["flow", "turnover"]) {
      await expect.poll(() => scenario.requests.some((r) => r.url().includes(`/${route}?market=${market}&period=60`))).toBe(true);
    }
  }

  await units.getByRole("button", { name: "주" }).click();
  await expect(page).toHaveURL(/unit=week/);
  await expect(turnover.getByRole("list", { name: "주별 하루 평균 거래대금" })).toHaveCount(2);
  await page.reload();
  await expect((await revealCard(page, "누적 순매수")).getByRole("group", { name: "단위" }).getByRole("button", { name: "주" })).toHaveAttribute("aria-pressed", "true");
});

test("5년을 고르면 주 단위로 바뀌고 일 단위는 막히며 월 단위를 고르면 거래대금도 달마다 묶는다", async ({ page, scenario }) => {
  await page.goto("/market?view=flow&period=60&unit=day");
  const flow = await revealCard(page, "누적 순매수");
  const periods = flow.getByRole("group", { name: "기간" });
  const units = flow.getByRole("group", { name: "단위" });
  await periods.getByRole("button", { name: "5년" }).click();
  await expect(page).toHaveURL(/period=5y/);
  await expect(page).not.toHaveURL(/unit=/);
  await expect(units.getByRole("button", { name: "주" })).toHaveAttribute("aria-pressed", "true");
  await expect(units.getByRole("button", { name: "일" })).toBeDisabled();
  for (const market of ["코스피", "코스닥"]) await expect(flow.getByRole("img", { name: `${market} 최근 5년 누적 순매수` })).toBeVisible();
  await expect.poll(() => scenario.requests.some((r) => /\/api\/bars\?symbol=IDX%3A001&period=D&limit=1000$/.test(r.url()))).toBe(true);

  await units.getByRole("button", { name: "월" }).click();
  await expect(page).toHaveURL(/unit=month/);
  const turnover = await revealCard(page, "거래대금 추이");
  await expect(turnover.getByRole("list", { name: "월별 하루 평균 거래대금" })).toHaveCount(2);
  for (const market of ["kospi", "kosdaq"]) {
    await expect.poll(() => scenario.requests.some((r) => r.url().includes(`/turnover?market=${market}&period=5y`))).toBe(true);
  }
});

test("신용융자 잔고는 시장마다 지수 선과 기간 증감 선을 그리고 마지막 잔고와 증감을 적는다", async ({ page, scenario }) => {
  await page.goto("/market?view=flow&period=120");
  const credit = await revealCard(page, "신용융자 잔고");
  for (const [market, balance] of [["코스피", "19.1조"], ["코스닥", "6.2조"]] as const) {
    const column = credit.getByRole("region", { name: market });
    await expect(column.getByRole("img", { name: `${market} 최근 120일 신용융자 잔고 증감` })).toBeVisible();
    await expect(column.locator('.mk-line[data-line="credit"]')).toHaveAttribute("d", /^M/);
    await expect(column.getByTestId("credit-latest")).toContainText(balance);
    await expect(column.getByTestId("credit-latest")).toContainText("+1,200억");
  }
  for (const market of ["kospi", "kosdaq"] as const) {
    await expect.poll(() => scenario.requests.some((r) => r.url().includes(`/credit?market=${market}&period=120`))).toBe(true);
  }
});

test("누적 순매수는 시장마다 지수 선과 투자자 선을 그리고 범례로 켜고 끈 선이 두 시장에 함께 적용된다", async ({ page }) => {
  await page.goto("/market");
  const flow = await revealCard(page, "누적 순매수");
  for (const market of ["코스피", "코스닥"]) {
    const column = flow.getByRole("region", { name: market });
    await expect(column.getByRole("img", { name: `${market} 오늘 지수` })).toBeVisible();
    await expect(column.locator('.mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
    for (const line of ["foreign", "institution", "individual"]) await expect(column.locator(`.mk-line[data-line="${line}"]`)).toHaveAttribute("d", /^M/);
    await expect(column.locator('.mk-line[data-line="program"]')).toHaveCount(0);
  }
  const kospiLegend = flow.getByRole("region", { name: "코스피" }).getByRole("list", { name: "누적선 범례" });
  const programChip = kospiLegend.getByRole("button", { name: "프로그램" });
  await expect(programChip).toHaveAttribute("aria-pressed", "false");
  await programChip.click();
  await expect(flow.locator('.mk-line[data-line="program"]')).toHaveCount(2);
  await kospiLegend.getByRole("button", { name: "개인" }).click();
  await expect(flow.locator('.mk-line[data-line="individual"]')).toHaveCount(0);
});

test("업종 칸을 누르면 수급이 보이고 장중 테마 전환과 주도 종목 차트 이동이 된다", async ({ page }) => {
  await page.goto("/market");
  const backgroundOf = (target: Locator) => target.evaluate((element) => getComputedStyle(element).backgroundColor);
  const foreignDot = await card(page, "지수 · 누적 순매수").locator('.mk-legend li[data-line="foreign"] .mk-swatch').first().evaluate((element) => getComputedStyle(element).borderTopColor);
  const sectorCard = await revealCard(page, "업종 지도");
  const [sector] = SECTOR_NAMES.kospi;
  await sectorTile(page, sector!).click();
  const detail = sectorCard.getByRole("region", { name: `${sector} 주체별 수급` });
  await expect(detail).toBeVisible();
  await expect(detail.locator('li[data-subject="foreign"]')).toContainText("+1,500억");
  await expect(detail.locator('li[data-subject="individual"]')).toContainText("−700억");
  await expect(detail.locator('li[data-subject="individual"] .mk-panel-bar-val')).not.toHaveAttribute("data-tone");
  expect(await backgroundOf(detail.locator('li[data-subject="foreign"] i'))).toBe(foreignDot);

  await sectorCard.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();
  await expect(sectorCard.locator(".mk-tile").first()).toBeVisible();
  await expect(sectorCard.getByText("HBM·AI반도체")).toBeVisible();
  await expect(sectorCard.getByText("+3.45%")).toBeVisible();
  await sectorCard.getByRole("button", { name: "SK하이닉스" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("등락 종목은 9구간 분포와 KRX·NXT 거래소 비중을 보인다", async ({ page }) => {
  await page.goto("/market");
  const xray = await revealCard(page, "등락 종목");
  await expect(xray.locator(".mk-hist-col")).toHaveCount(9);
  await xray.locator('.mk-hist-col[data-bucket="+0.5~+2%"] button').click();
  await expect(xray.getByTestId("histogram-readout")).toContainText("+0.5~+2%");
  await expect(xray.locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
  await expect(xray.locator('.mk-venue-cell[data-venue="nxt"]')).toContainText("17.9%");
});

test("이동평균선 위 종목은 5·20·60·200일선 비율과 20일선 추이를 그린다", async ({ page }) => {
  await page.goto("/market");
  const maThrust = await revealCard(page, "이동평균선 위 종목");
  for (const ma of ["ma5", "ma20", "ma60", "ma200"]) await expect(maThrust.locator(`[data-ma="${ma}"]`)).toBeVisible();
  await expect(maThrust.locator(".mk-ma-path")).toHaveAttribute("d", /^M/);
});

test("순환 지도는 4분면 SVG 궤적을 그리고 테마·업종 전환과 툴팁을 보인다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealCard(page, "순환 지도");
  await expect(rrg.locator(".mk-rrg-svg")).toBeVisible();
  await expect(rrg.locator(".mk-rrg-bg")).toHaveCount(4);
  for (const [quadrant, label] of [
    ["improving", "강해지는 중"],
    ["leading", "주도"],
    ["lagging", "소외"],
    ["weakening", "힘 빠지는 중"],
  ] as const) {
    await expect(rrg.locator(`.mk-rrg-quad-text[data-quadrant="${quadrant}"]`)).toHaveText(label);
    await expect(rrg.locator(`.mk-rrg-filter-btn[data-quadrant="${quadrant}"]`)).toContainText(label);
  }
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(4);

  await rrg.locator('.mk-rrg-chip[data-code="304"]').click();
  const tip = rrg.getByTestId("rrg-tooltip");
  await expect(tip).toContainText("바이오 신약");
  await expect(tip).toContainText("강해지는 중");
  await expect(tip).not.toContainText("Improving");
  await expect(tip).toContainText("99.50");
  await expect(tip).toContainText("101.30");
  await expect(tip).toContainText("+1.42%");

  await rrg.getByRole("group", { name: "순환 지도 대상" }).getByRole("button", { name: "업종" }).click();
  await expect(rrg.locator('.mk-rrg-series[data-code="013"]')).toBeVisible();
  await expect(tip).toContainText("전기전자");
});

test("주요 공시는 유형별 필터링과 공시 원문 링크, 종목 차트 이동을 지원한다", async ({ page }) => {
  await page.goto("/market");
  const disc = await revealCard(page, "주요 공시");
  await expect(disc.getByTestId("disclosure-total")).toContainText("총 4건");
  await expect(disc.locator(".mk-disc-item")).toHaveCount(4);
  await expect(disc.locator(".mk-disc-day")).toHaveText(["오늘 11.092건", "11.081건", "11.071건"]);
  const source = disc.getByRole("link", { name: "SK하이닉스 공시 원문, 새 탭" });
  await expect(source).toHaveAttribute("href", "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261109000101");
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("rel", "noopener noreferrer");

  const filters = disc.getByRole("group", { name: "공시 유형 필터" });
  await filters.getByRole("button", { name: /수주·계약/ }).click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(1);
  await expect(disc.locator(".mk-disc-item").first()).toContainText("SK하이닉스");
  await expect(disc.locator(".mk-disc-item").first()).toContainText("수주·계약");
  await expect(disc.locator(".mk-disc-day")).toHaveText(["오늘 11.091건"]);

  await filters.getByRole("button", { name: /실적/ }).click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(1);
  await disc.locator('.mk-disc-item[data-code="196170"] button').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 알테오젠/);
});

test("프로 인텔리전스 경로가 503으로 실패해도 기존 시장 종합 칸들은 그대로 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/pro", () => ({ status: 503, body: { error: { code: "not_prepared", message: "프로 지표 자료가 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/market");
  await expect(card(page, "지수 · 누적 순매수").getByText("코스피", { exact: true })).toBeVisible();
  await expect((await revealCard(page, "등락 종목")).locator(".mk-hist-col")).toHaveCount(9);
  for (const title of ["순환 지도", "주요 공시"]) {
    const target = await revealCard(page, title);
    await expect(target.getByRole("alert")).toContainText("프로 지표 자료가 아직 준비되지 않았습니다");
  }
});

test("프로 인텔리전스 한 구역만 실패해도 나머지 프로 카드는 정상 표시된다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as Record<string, unknown>;
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      disclosures: { status: "failed", error: { code: "not_prepared", message: "공시 자료가 비어 있습니다", reason: null, retryAt: null, manualActionRequired: false } },
    },
  });
  await page.goto("/market");
  const disc = await revealCard(page, "주요 공시");
  await expect(disc.getByRole("alert")).toContainText("공시 자료가 비어 있습니다");
  await expect(disc.locator('[data-kind="not-prepared"]')).toBeVisible();
  await expect(disc.getByRole("button", { name: "다시 확인" })).toBeVisible();
  await expect((await revealCard(page, "순환 지도")).locator(".mk-rrg-trail")).toHaveCount(4);
});

test("한 경로가 오류로 답하면 그 칸만 오류이고 나머지 칸은 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/market");
  const failures = (await revealCard(page, "거래대금 추이")).getByRole("alert");
  await expect(failures).toContainText(["잠시 뒤 다시 시도하세요", "잠시 뒤 다시 시도하세요"]);
  await expect(card(page, "거래대금 추이")).not.toContainText(/키움|한투|ka\d{5}/);
  await expect(main(page).getByRole("alert")).toHaveCount(2);
  await expect((await revealCard(page, "지수 · 누적 순매수")).getByText("코스피", { exact: true })).toBeVisible();
  await expect((await revealCard(page, "등락 종목")).locator(".mk-hist-col")).toHaveCount(9);
  await expect((await revealCard(page, "누적 순매수")).getByRole("img", { name: "코스피 오늘 누적 순매수" })).toBeVisible();
  await expect((await revealCard(page, "업종 지도")).locator(".mk-tile").first()).toBeVisible();
  await expect(main(page).getByRole("alert")).toHaveCount(0);
});

test("파생 경로가 503으로 실패해도 기존 시장 종합 칸들은 그대로 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/derived", () => ({ status: 503, body: { error: { code: "not_prepared", message: "파생 표본이 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/market");
  await expect((await revealCard(page, "등락 종목")).getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
  await expect(card(page, "이동평균선 위 종목").getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
  await expect((await revealCard(page, "지수 · 누적 순매수")).getByText("코스피", { exact: true })).toBeVisible();
  await expect((await revealCard(page, "거래대금 추이")).locator(".mk-turnover li").first()).toBeVisible();
  await expect((await revealCard(page, "누적 순매수")).getByRole("img", { name: "코스피 오늘 누적 순매수" })).toBeVisible();
  await expect((await revealCard(page, "업종 지도")).locator(".mk-tile").first()).toBeVisible();
});

test("키움 연결 전이면 요청 없이 연결 안내를 보이고 연결되면 칸을 받는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "키움에 연결하지 않았습니다" };
  await page.goto("/market");
  await expect(main(page).getByText("시세 연결 전입니다")).toBeVisible();
  await expect(card(page, "지수 · 누적 순매수")).toHaveCount(0);
  expect(anyMarketOverviewCall(scenario)).toBe(false);
  scenario.live.link(CONNECTED_KIWOOM);
  await expect(card(page, "지수 · 누적 순매수").getByText("코스피", { exact: true })).toBeVisible();
});


test("범위 전환 중 파생·프로 응답이 대기 중이면 이전 범위 자료를 새 범위 헤더 아래에 띄우지 않는다", async ({ page, scenario }) => {
  await page.goto("/market");
  await expect((await revealCard(page, "등락 종목")).locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
  const disc = await revealCard(page, "주요 공시");
  await expect(disc.getByTestId("disclosure-total")).toContainText("총 4건");
  await expect(disc.getByText("SK하이닉스").first()).toBeVisible();

  const kosdaqDerived = scenario.hold((url) => url.pathname === "/api/market-overview/derived" && url.searchParams.get("scope") === "kosdaq");
  const kosdaqPro = scenario.hold((url) => url.pathname === "/api/market-overview/pro" && url.searchParams.get("scope") === "kosdaq");

  await main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" }).click();
  await revealCard(page, "등락 종목");
  await revealCard(page, "주요 공시");
  await Promise.all([kosdaqDerived.received, kosdaqPro.received]);

  await expect(card(page, "등락 종목").locator(".mk-card-basis")).toContainText("코스닥");
  await expect(card(page, "등락 종목")).not.toContainText("82.1%");
  await expect(card(page, "주요 공시").locator(".mk-card-basis")).toContainText("코스닥");
  await expect(card(page, "주요 공시").getByText("SK하이닉스")).toHaveCount(0);
  await expect(card(page, "주요 공시").getByTestId("disclosure-total")).toHaveCount(0);

  kosdaqDerived.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=kosdaq"), "GET")!);
  kosdaqPro.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=kosdaq"), "GET")!);

  await expect(card(page, "등락 종목").locator(".mk-hist-col")).toHaveCount(9);
  await expect(card(page, "주요 공시").getByTestId("disclosure-total")).toBeVisible();
});

test("한투 단독 원천에서는 장중 테마가 요청 없이 미지원 안내를 보이고 실시간 전환 시 즉시 바뀐다", async ({ page, scenario }) => {
  scenario.live.marketSource = KIS_MARKET_SOURCE;
  await page.goto("/market");

  const sector = await revealCard(page, "업종 지도");
  await sector.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();
  await expect(sector.getByTestId("feed-unavailable")).toBeVisible();
  expect(scenario.requests.some((r) => new URL(r.url()).pathname === "/api/market-overview/themes")).toBe(false);

  scenario.live.source(KIWOOM_MARKET_SOURCE);
  await expect(sector.getByText("HBM·AI반도체")).toBeVisible();

  scenario.live.source(KIS_MARKET_SOURCE);
  await expect(sector.getByTestId("feed-unavailable")).toBeVisible();
});

test("장중 테마 주도 종목 검색 실패는 토스트로 알리고 동시 클릭 경합에서 이전 응답이 차트를 덮어쓰지 않는다", async ({ page, scenario }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  scenario.reply((url) => url.pathname === "/api/symbols" && url.searchParams.get("q") === "SK하이닉스", {
    status: 503,
    body: { error: { code: "internal", message: "종목 검색 실패", reason: null, retryAt: null, manualActionRequired: false } },
  });
  await page.goto("/market");
  const sector = await revealCard(page, "업종 지도");
  await sector.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();
  await sector.getByRole("button", { name: "SK하이닉스" }).click();
  await expect(page.getByRole("status").filter({ hasText: "종목 정보를 찾지 못했습니다" })).toBeVisible();
  await expect(sector.getByRole("button", { name: "SK하이닉스" })).toBeEnabled();
  expect(pageErrors).toEqual([]);

  const firstLookup = scenario.hold((url) => url.pathname === "/api/symbols" && url.searchParams.get("q") === "SK하이닉스");
  await sector.getByRole("button", { name: "SK하이닉스" }).click();
  await firstLookup.received;
  await sector.getByRole("button", { name: "삼성전자" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);

  const settled = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/symbols" && new URL(res.url()).searchParams.get("q") === "SK하이닉스");
  firstLookup.reply({ body: [scenario.market.symbols.find((s) => s.code === "000660")!] });
  await settled;
  await fixedWait(page, 200, "지연된 첫 주도주 검색 응답이 도착한 뒤에도 차트 종목이 유지되는지 확인");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
});

test("이동평균선 위 종목 단일 시점 스파크라인은 보이는 경로와 점 마커를 함께 그린다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!.body as Record<string, unknown>;
  const maThrust = (base.maThrust as { status: "ok"; value: Record<string, unknown> }).value;
  scenario.reply((url) => url.pathname === "/api/market-overview/derived", {
    body: {
      ...base,
      maThrust: { status: "ok", value: { ...maThrust, history20d: [{ date: "2026-11-09", above20Pct: 58.6 }] } },
    },
  });
  await page.goto("/market");
  const maCard = await revealCard(page, "이동평균선 위 종목");
  const dotEl = maCard.locator(".mk-ma-svg circle.mk-ma-dot");
  await expect(dotEl).toHaveCount(1);
  await expect(dotEl).toBeVisible();
  const dotBox = (await dotEl.boundingBox())!;
  expect(dotBox.width).toBeGreaterThan(0);
  expect(dotBox.height).toBeGreaterThan(0);
  const pathEl = maCard.locator(".mk-ma-path");
  const pathBox = (await pathEl.boundingBox())!;
  expect(pathBox.width + pathBox.height).toBeGreaterThan(0);
  const length = await pathEl.evaluate((el) => (el as SVGPathElement).getTotalLength());
  expect(length).toBeGreaterThan(0);
});

test("전체 범위에서 코스피 지수만 503으로 실패해도 코스닥이 살아 있으면 신선도가 실패 상태가 되지 않는다", async ({ page, scenario }) => {
  scenario.on(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
    () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "코스피 지연", reason: null, retryAt: null, manualActionRequired: false } } }),
  );
  await page.goto("/market");
  await expect(card(page, "지수 · 누적 순매수").getByText("코스닥", { exact: true })).toBeVisible();
  const freshness = page.getByLabel("자료 신선도");
  await expect(freshness).not.toHaveAttribute("data-tone", "failed");
  await expect(freshness).not.toContainText("받지 못함");
});

test("주요 공시의 칩 카운트는 실제 필터 가능한 항목 수와 일치하고 전체 매칭 수가 더 크면 함께 안내한다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as Record<string, unknown>;
  const items = Array.from({ length: 30 }, (_, idx) => ({
    code: "005930",
    name: "삼성전자",
    market: "kospi",
    category: "contract",
    reportName: `단일판매·공급계약체결 ${idx + 1}`,
    receiptNo: `20261109${String(idx + 1).padStart(6, "0")}`,
    receiptDate: "20261109",
    filer: "삼성전자",
    remarks: "",
    changeRate: 1.5,
  }));
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      disclosures: {
        status: "ok",
        value: {
          totalMatched: 35,
          counts: { contract: 30, shareholder: 0, earnings: 0, capital: 5 },
          items,
        },
      },
    },
  });
  await page.goto("/market");
  const disc = await revealCard(page, "주요 공시");
  await expect(disc.getByTestId("disclosure-total")).toHaveText("총 35건 중 최근 30건");
  const filters = disc.getByRole("group", { name: "공시 유형 필터" });
  await expect(filters.getByRole("button", { name: /전체/ })).toContainText("30");
  await expect(filters.getByRole("button", { name: /수주·계약/ })).toContainText("30");
  const capitalBtn = filters.getByRole("button", { name: /증자·CB/ });
  await expect(capitalBtn).toContainText("0");
  await filters.getByRole("button", { name: /수주·계약/ }).click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(30);
  await capitalBtn.click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(0);
});


function intradayWithFutures() {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/flow/intraday?market=kospi"), "GET")!.body as {
    context: Record<string, unknown>;
    points: Array<Record<string, unknown>>;
  };
  const dayStart = Math.floor(Date.UTC(2026, 11, 4, 0, 0, 0) / 1000) - 9 * 3600;
  const points: Array<Record<string, unknown>> = [
    { at: dayStart + 525 * 60, individualEok: null, foreignEok: null, institutionEok: null, programEok: null, futuresIndividualEok: -40, futuresForeignEok: 120, futuresInstitutionEok: -80 },
  ];
  for (let idx = 0; idx < 35; idx += 1) {
    const minute = 540 + idx * 10;
    points.push({
      at: dayStart + minute * 60,
      individualEok: -idx * 15,
      foreignEok: idx * 20,
      institutionEok: -idx * 5,
      programEok: idx * 12,
      futuresIndividualEok: -idx * 12,
      futuresForeignEok: 120 + idx * 25,
      futuresInstitutionEok: -idx * 13,
    });
  }
  points.push(
    { at: dayStart + 930 * 60, individualEok: -550, foreignEok: 720, institutionEok: -170, programEok: 450, futuresIndividualEok: -480, futuresForeignEok: 1020, futuresInstitutionEok: -540 },
    { at: dayStart + 970 * 60, individualEok: null, foreignEok: null, institutionEok: null, programEok: null, futuresIndividualEok: -510, futuresForeignEok: 1120, futuresInstitutionEok: -610 },
  );
  return { ...base, day: "2026-12-04", points };
}

test("선물 외국인 선은 코스피의 오늘에만 있고 켜면 가로축이 선물 표본까지 넓어진다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi", { body: intradayWithFutures() });
  await page.goto("/market");
  const flow = await revealCard(page, "누적 순매수");
  const kospi = flow.getByRole("region", { name: "코스피" });
  const futuresLine = flow.locator('.mk-line[data-line="futuresForeign"]');
  const futuresChip = flow.getByRole("button", { name: "선물 외국인" });
  const xaxis = kospi.locator(".mk-lines-xaxis li");
  const topTick = kospi.locator(".mk-lines-flow .mk-lines-yaxis li").first();
  await expect(futuresLine).toHaveCount(1);
  await expect(futuresChip).toHaveCount(1);
  await expect(futuresLine).toHaveAttribute("d", /^M/);
  await expect(xaxis.first()).toHaveText("08:45");
  await expect(xaxis.last()).toHaveText("16:10");
  await expect(topTick).toHaveText("+1,120억");

  const pointer = kospi.getByTestId("flow-pointer");
  await pointer.scrollIntoViewIfNeeded();
  const box = (await pointer.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(pointer.getByRole("tooltip")).toContainText("선물 외국인");

  await futuresChip.click();
  await expect(futuresLine).toHaveCount(0);
  await expect(xaxis.first()).toHaveText("09:00");
  await expect(xaxis.last()).toHaveText("15:30");
  await expect(topTick).toHaveText("+720억");

  await futuresChip.click();
  await flow.getByRole("group", { name: "기간" }).getByRole("button", { name: "20일", exact: true }).click();
  await expect(flow.getByRole("img", { name: "코스피 최근 20일 누적 순매수" })).toBeVisible();
  await expect(futuresLine).toHaveCount(0);
  await expect(futuresChip).toHaveCount(0);
});

test("지수 봉을 받지 못해도 누적선은 그리고 지수 선만 비운다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/bars", { status: 503, body: { error: { code: "kiwoom_unavailable", message: "지연", reason: null, retryAt: null, manualActionRequired: false } } });
  await page.goto("/market");
  const flow = await revealCard(page, "누적 순매수");
  await expect(flow.getByRole("img", { name: "코스피 오늘 누적 순매수" })).toBeVisible();
  await expect(flow.getByText("지수 선을 받지 못했습니다")).toHaveCount(2);
  await expect(flow.locator('.mk-line[data-line="level"]')).toHaveCount(0);
  await expect(flow.getByRole("alert")).toHaveCount(0);
});

test("업종 패널은 30개 전체 목록과 partOf 꼬리표를 보이고 지도에서 partOf를 빼며 줄 클릭으로 바로 전환한다", async ({ page, scenario }) => {
  const sectors = [
    { code: "021", name: "금융", level: 700, changeRate: 1.4, tradeValueEok: 21_000, partOf: null },
    { code: "024", name: "증권", level: 1800, changeRate: 2.2, tradeValueEok: 2_000, partOf: "021" },
    { code: "025", name: "보험", level: 1500, changeRate: 0.9, tradeValueEok: 2_100, partOf: "021" },
    ...Array.from({ length: 27 }, (_, idx) => ({
      code: String(100 + idx).padStart(3, "0"),
      name: `업종${idx + 1}`,
      level: 500 + idx * 10,
      changeRate: Number((3.5 - idx * 0.25).toFixed(2)),
      tradeValueEok: 1_000 + idx * 150,
      partOf: null,
    })),
  ];
  const flows = [
    { code: "001", name: "코스피 종합", wholeMarket: true, individualEok: -1_000, foreignEok: 700, institutionEok: 300 },
    ...sectors.map((item, idx) => ({
      code: item.code,
      name: item.name,
      wholeMarket: false,
      individualEok: -100 + idx * 10,
      foreignEok: 200 - idx * 5,
      institutionEok: -100 - idx * 5,
    })),
  ];
  scenario.reply((url) => url.pathname === "/api/market-overview/sectors", {
    body: {
      context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
      sectors: { status: "ok", value: sectors },
      flows: { status: "ok", value: flows },
    },
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market?scope=kospi");
  const sectorCard = await revealCard(page, "업종 지도");
  const panel = sectorCard.getByTestId("sector-panel");

  await expect(panel).toContainText("업종 30개 · 등락률순");
  await expect(panel.locator(".mk-sector-row")).toHaveCount(30);
  const scrollable = await panel.locator(".mk-sector-list").evaluate((el) => el.scrollHeight > el.clientHeight);
  expect(scrollable).toBe(true);

  await expect(sectorCard.locator('.mk-tile[data-code="021"]')).toHaveCount(1);
  await expect(sectorCard.locator('.mk-tile[data-code="024"]')).toHaveCount(0);
  await expect(sectorCard.locator('.mk-tile[data-code="025"]')).toHaveCount(0);
  await expect(panel.locator('.mk-sector-row[data-code="024"] .mk-sector-part-tag')).toHaveText("금융");
  await expect(panel.locator('.mk-sector-row[data-code="025"] .mk-sector-part-tag')).toHaveText("금융");

  const securitiesRow = panel.locator('.mk-sector-row[data-code="024"]');
  const financeRow = panel.locator('.mk-sector-row[data-code="021"]');
  await securitiesRow.click();
  await expect(securitiesRow).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("region", { name: "증권 주체별 수급" })).toBeVisible();
  await expect(panel.locator(".mk-sector-row")).toHaveCount(30);

  await financeRow.click();
  await expect(financeRow).toHaveAttribute("aria-pressed", "true");
  await expect(securitiesRow).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByRole("region", { name: "금융 주체별 수급" })).toBeVisible();

  await financeRow.click();
  await expect(financeRow).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByRole("region", { name: "금융 주체별 수급" })).toHaveCount(0);
});

test("테마 패널은 40개 전체를 두 줄 목록으로 보이고 주도 종목 단추로 차트를 연다", async ({ page, scenario }) => {
  const fortyThemes = Array.from({ length: 40 }, (_, idx) => ({
    code: String(401 + idx),
    name: `테마목록 ${idx + 1}`,
    stockCount: 12 + (idx % 5),
    changeRate: Number((5.2 - idx * 0.22).toFixed(2)),
    periodReturn: Number((8.0 - idx * 0.3).toFixed(2)),
    rising: 8,
    falling: 3,
    leaders: idx === 0 ? ["SK하이닉스", "삼성전자"] : ["삼성전자"],
  }));
  scenario.reply((url) => url.pathname === "/api/market-overview/themes", {
    body: {
      phase: "regular",
      receivedAt: 1_794_186_000,
      source: "kiwoom",
      themes: { status: "ok", value: fortyThemes },
    },
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  const sectorCard = await revealCard(page, "업종 지도");
  const panel = sectorCard.getByTestId("sector-panel");
  await sectorCard.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();

  await expect(panel).toContainText("테마 40개 · 등락률순");
  await expect(panel.locator(".mk-theme-row")).toHaveCount(40);
  await panel.locator('.mk-theme-row[data-code="401"]').getByRole("button", { name: "SK하이닉스" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});


test("요약은 시장마다 지수 머리 아래 지수 분봉 선과 오늘 누적선을 한 칸에 그리고 기간 단추는 수급 보기에만 있다", async ({ page }) => {
  await page.goto("/market");
  const pulse = card(page, "지수 · 누적 순매수");
  for (const [market, tone] of [["코스피", "up"], ["코스닥", "down"]] as const) {
    const column = pulse.getByRole("region", { name: market, exact: true });
    await expect(column.locator("button.mk-index-summary")).toBeVisible();
    await expect(column.getByRole("img", { name: `${market} 오늘 지수` })).toBeVisible();
    await expect(column.locator('.mk-line[data-line="level"]')).toHaveAttribute("d", /^M/);
    await expect(column.locator('.mk-line[data-line="level"]')).toHaveAttribute("data-tone", tone);
    await expect(column.locator(".mk-lines-base")).toHaveCount(1);
    await expect(column.getByRole("img", { name: `${market} 오늘 누적 순매수` })).toBeVisible();
  }
  await expect(main(page).locator(".mk-spark, .mk-inv-strip")).toHaveCount(0);
  await expect(pulse.getByRole("group", { name: "기간" })).toHaveCount(0);
  await expect(card(page, "업종 지도").locator(".mk-tile").first()).toBeVisible();
  const flow = await revealCard(page, "누적 순매수");
  await expect(flow.getByRole("group", { name: "기간" })).toBeVisible();
  await expect(flow.locator('.mk-line[data-line="level"]').first()).toHaveAttribute("d", /^M/);
  await expect(flow.locator(".mk-lines-base")).toHaveCount(0);
});

test("요약의 업종 패널에서 궤적 보기를 누르면 업종·테마 보기로 넘어가 그 업종을 고정한다", async ({ page }) => {
  await page.goto("/market");
  const [sector] = SECTOR_NAMES.kospi;
  await sectorTile(page, sector!).click();
  await card(page, "업종 지도").getByRole("region", { name: "코스피", exact: true }).getByTestId("sector-panel").getByRole("button", { name: "궤적 보기" }).click();
  await expect(page).toHaveURL(/view=rotation/);
  await expect(page).toHaveURL(/rrg=sectors/);
  await expect(main(page).getByRole("navigation", { name: "보기" }).getByRole("button", { name: "업종·테마", exact: true })).toHaveAttribute("aria-current", "true");
  const rrg = card(page, "순환 지도");
  await expect(rrg.getByTestId("rrg-tooltip")).toContainText(sector!);
  await expect(rrg.locator('.mk-rrg-chip[data-code="013"]')).toHaveAttribute("aria-pressed", "true");
  await expect(rrg).toBeInViewport();
});
