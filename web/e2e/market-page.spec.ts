import type { Locator } from "@playwright/test";
import { anyMarketOverviewCall, indexCardWithoutBreadth, marketOverviewBaseline, marketOverviewCalls, marketOverviewScopedCalls, SECTOR_NAMES, serveMarketRankings } from "./fixtures/market-data";
import { card, main, revealCard, sectorTile } from "./fixtures/market-page";
import { KIS_MARKET_SOURCE, KIWOOM_MARKET_SOURCE } from "./fixtures/market-source";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, expect, fixedWait, test } from "./harness";

const PER_MARKET_ROUTES = ["sectors", "flow", "flow/intraday", "turnover"] as const;

async function openViTab(stocks: Locator) {
  await stocks.getByRole("button", { name: "더 보기", exact: true }).click();
  await stocks.page().getByRole("menuitemradio", { name: "VI 발동" }).click();
  await expect(stocks.getByRole("tab", { name: "VI 발동", selected: true })).toBeVisible();
}

test("첫 화면은 코스피·코스닥을 동시에 보이고 카드를 눌러 범위를 좁히고 다시 누르면 전체로 돌아간다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await page.goto("/market");
  const index = card(page, "지수·폭");
  await expect(index.getByText("코스피", { exact: true })).toBeVisible();
  await expect(index.getByText("코스닥", { exact: true })).toBeVisible();
  await expect(index.getByTestId("market-diagnosis")).toContainText("디커플링 · 코스피 쏠림");
  await expect(index.getByRole("img", { name: /시장 체력 5축 요약/ })).toBeVisible();
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "전체" })).toHaveAttribute("aria-pressed", "true");
  for (const route of PER_MARKET_ROUTES) expect(marketOverviewCalls(scenario, route, "kosdaq")).toBe(0);
  expect(marketOverviewCalls(scenario, "streaks", "kosdaq")).toBe(0);

  const kosdaqTile = index.locator('.mk-market-card[data-market="kosdaq"]');
  await kosdaqTile.click();
  await expect(page).toHaveURL(/scope=kosdaq/);
  await expect(kosdaqTile).toHaveAttribute("aria-pressed", "true");
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" })).toHaveAttribute("aria-pressed", "true");
  await revealCard(page, "누가 사고 파나");
  await revealCard(page, "업종 지도");
  await expect(sectorTile(page, SECTOR_NAMES.kosdaq[0]!)).toBeVisible();
  const stocks = await revealCard(page, "종목");
  await expect(stocks.getByRole("button", { name: "에코프로" })).toBeVisible();
  for (const route of PER_MARKET_ROUTES) await expect.poll(() => marketOverviewCalls(scenario, route, "kosdaq")).toBeGreaterThan(0);
  await expect.poll(() => marketOverviewScopedCalls(scenario, "derived", "kosdaq")).toBeGreaterThan(0);

  await page.reload();
  await expect(page).toHaveURL(/scope=kosdaq/);
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" })).toHaveAttribute("aria-pressed", "true");
  await expect(card(page, "지수·폭").locator('.mk-market-card[data-market="kosdaq"]')).toHaveAttribute("aria-pressed", "true");

  await card(page, "지수·폭").locator('.mk-market-card[data-market="kosdaq"]').click();
  await expect(page).toHaveURL(/scope=all/);
  await expect(main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "전체" })).toHaveAttribute("aria-pressed", "true");
});

test("지수 종목 수가 없어도 지수·거래대금·진단 점수를 정상으로 보이고 상한·하한과 종목 수 줄은 그리지 않는다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/market-overview/index", { body: indexCardWithoutBreadth("kospi") });
  await page.goto("/market");
  const index = card(page, "지수·폭");
  const kospiTile = index.locator('.mk-market-card[data-market="kospi"]');
  await expect(kospiTile.getByText("코스피", { exact: true })).toBeVisible();
  await expect(kospiTile.locator('[data-cell="value"]')).toContainText("8.5조");
  await expect(kospiTile.locator('[data-cell="limit"]')).toHaveCount(0);
  await expect(kospiTile.locator('[data-cell="breadth"]')).toHaveCount(0);
  await expect(index.locator(".mk-breadth-bar")).toHaveCount(0);
  await expect(index.getByTestId("market-diagnosis")).toContainText("체력");
  await expect(index.getByTestId("market-diagnosis")).not.toContainText("상승 비중");
});

test("기간을 바꾸면 기간 인자가 달린 칸만 그 기간으로 다시 받는다", async ({ page, scenario }) => {
  await page.goto("/market");
  await page.getByRole("group", { name: "기간" }).getByRole("button", { name: "60일" }).click();
  await expect(page).toHaveURL(/period=60/);
  await revealCard(page, "누가 사고 파나");
  await expect.poll(() => scenario.requests.some((r) => /flow\?market=kospi&period=60/.test(r.url()))).toBe(true);
  await revealCard(page, "거래대금 추이");
  await expect.poll(() => scenario.requests.some((r) => /turnover\?market=kospi&period=60/.test(r.url()))).toBe(true);
});

test("누가 사고 파나 칸에 네 주체의 막대와 누적선이 있다", async ({ page }) => {
  await page.goto("/market");
  const flow = await revealCard(page, "누가 사고 파나");
  const bars = flow.getByRole("list", { name: "주체별 순매수 막대" });
  for (const subject of ["individual", "foreign", "institution", "program"]) {
    await expect(bars.locator(`[data-subject="${subject}"]`)).toBeVisible();
    await expect(flow.locator(`.mk-line[data-subject="${subject}"]`)).toHaveAttribute("d", /^M/);
  }
  await expect(bars.locator('[data-subject="individual"]')).toHaveAttribute("data-eok", "0");
  await expect(bars.locator('[data-subject="foreign"]')).toHaveAttribute("data-eok", "400");
  await expect(bars.locator('[data-subject="program"]')).toHaveAttribute("data-eok", "130");
  await expect(flow.getByRole("img", { name: "장중 누적선" })).toBeVisible();
});

test("업종 칸을 누르면 수급이 보이고 장중 테마 전환과 주도 종목 차트 이동이 된다", async ({ page }) => {
  await page.goto("/market");
  const sectorCard = await revealCard(page, "업종 지도");
  const [sector] = SECTOR_NAMES.kospi;
  await sectorTile(page, sector!).click();
  const detail = sectorCard.getByRole("region", { name: `${sector} 주체별 수급` });
  await expect(detail).toBeVisible();
  await expect(detail.locator('[data-subject="foreignEok"]')).toContainText("+1,500억");
  await expect(detail.locator('[data-subject="individualEok"]')).toContainText("−700억");

  await sectorCard.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();
  await expect(sectorCard.locator(".mk-tile").first()).toBeVisible();
  await expect(sectorCard.getByText("HBM·AI반도체")).toBeVisible();
  await expect(sectorCard.getByText("+3.45%")).toBeVisible();
  await sectorCard.getByRole("button", { name: "SK하이닉스" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("시장 체력 X-Ray는 9구간 분포와 KRX·NXT 거래소 비중을 보인다", async ({ page }) => {
  await page.goto("/market");
  const xray = await revealCard(page, "시장 체력 X-Ray");
  await expect(xray.locator(".mk-hist-col")).toHaveCount(9);
  await xray.locator('.mk-hist-col[data-bucket="+0.5~+2%"] button').click();
  await expect(xray.getByTestId("histogram-readout")).toContainText("+0.5~+2%");
  await expect(xray.locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
  await expect(xray.locator('.mk-venue-cell[data-venue="nxt"]')).toContainText("17.9%");
});

test("지수 기여도와 시장 추세 체력은 파생 지표를 보이고 기여 종목을 누르면 차트로 보낸다", async ({ page }) => {
  await page.goto("/market");
  const attribution = await revealCard(page, "지수 기여도");
  await expect(attribution.getByTestId("attribution-concentration")).toContainText("64.5%");
  await expect(attribution.getByRole("region", { name: "상승 기여 상위" })).toContainText("삼성전자");
  await expect(attribution.getByRole("region", { name: "하락 기여 상위" })).toContainText("LG화학");

  const maThrust = card(page, "시장 추세 체력");
  for (const ma of ["ma5", "ma20", "ma60", "ma200"]) await expect(maThrust.locator(`[data-ma="${ma}"]`)).toBeVisible();
  await expect(maThrust.locator(".mk-ma-path")).toHaveAttribute("d", /^M/);

  await attribution.locator('.mk-attr-item[data-code="000660"] button').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("로테이션 RRG는 4분면 SVG 궤적을 그리고 테마·업종 전환과 툴팁을 보인다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealCard(page, "로테이션 RRG");
  await expect(rrg.locator(".mk-rrg-svg")).toBeVisible();
  await expect(rrg.locator(".mk-rrg-bg")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(4);

  await rrg.locator('.mk-rrg-chip[data-code="304"]').click();
  const tip = rrg.getByTestId("rrg-tooltip");
  await expect(tip).toContainText("바이오 신약");
  await expect(tip).toContainText("개선 (Improving)");
  await expect(tip).toContainText("99.50");
  await expect(tip).toContainText("101.30");
  await expect(tip).toContainText("+1.42%");

  await rrg.getByRole("group", { name: "RRG 대상" }).getByRole("button", { name: "업종" }).click();
  await expect(rrg.locator('.mk-rrg-series[data-code="013"]')).toBeVisible();
  await expect(tip).toContainText("전기전자");
});

test("장중 세션 DNA는 6구간 타임라인과 진행 중 구간 강조를 보인다", async ({ page }) => {
  await page.goto("/market");
  const dna = await revealCard(page, "장중 세션 DNA");
  await expect(dna.locator(".mk-dna-window")).toHaveCount(6);
  for (const label of ["NXT 프리", "장초반", "본장", "마감", "NXT 전반", "NXT 후반"]) {
    await expect(dna.getByText(label, { exact: true })).toBeVisible();
  }
  const active = dna.locator('.mk-dna-window[data-window="krxMid"]');
  await expect(active).toHaveAttribute("data-active", "true");
  await expect(active.getByText("진행 중")).toBeVisible();
  await expect(active).toHaveCSS("box-shadow", "none");
  const barTops = await dna.locator(".mk-dna-window .mk-dna-bars:first-of-type").evaluateAll((lists) => lists.slice(0, 3).map((list) => Math.round(list.getBoundingClientRect().top)));
  expect(new Set(barTops).size).toBe(1);
});

test("창구·호가 압력 카드는 매수 압력 막대와 상위 종목 차트 이동을 지원한다", async ({ page }) => {
  await page.goto("/market");
  const book = await revealCard(page, "창구·호가 압력");
  await expect(book.getByTestId("broker-pressure-bar")).toContainText("61.4%");
  await expect(book.getByRole("region", { name: "매수 압력 상위" })).toContainText("삼성전자");
  await expect(book.getByRole("region", { name: "매도 압력 상위" })).toContainText("LG화학");
  await expect(book.getByRole("region", { name: "외국인 순매수" })).toContainText("SK하이닉스");
  await expect(book.getByRole("region", { name: "프로그램 순매수" })).toContainText("삼성전자");

  await book.getByRole("region", { name: "외국인 순매수" }).locator('[data-code="028260"] button').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성물산/);
});

test("핵심 공시 레이더는 유형별 필터링과 공시 원문 링크, 종목 차트 이동을 지원한다", async ({ page }) => {
  await page.goto("/market");
  const disc = await revealCard(page, "핵심 공시 레이더");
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
  serveMarketRankings(scenario);
  scenario.on((url) => url.pathname === "/api/market-overview/pro", () => ({ status: 503, body: { error: { code: "not_prepared", message: "프로 지표 자료가 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/market");
  await expect(card(page, "지수·폭").getByText("코스피", { exact: true })).toBeVisible();
  await expect((await revealCard(page, "시장 체력 X-Ray")).locator(".mk-hist-col")).toHaveCount(9);
  await expect(card(page, "지수 기여도").getByRole("region", { name: "상승 기여 상위" })).toContainText("삼성전자");
  for (const title of ["장중 세션 DNA", "창구·호가 압력", "로테이션 RRG", "핵심 공시 레이더"]) {
    const target = await revealCard(page, title);
    await expect(target.getByRole("alert")).toContainText("프로 지표 자료가 아직 준비되지 않았습니다");
  }
  await expect(card(page, "종목").getByRole("button", { name: "삼성전자" })).toBeVisible();
});

test("프로 인텔리전스 한 구역만 실패해도 나머지 프로 카드는 정상 표시된다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as Record<string, unknown>;
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      brokerBook: { status: "failed", error: { code: "not_prepared", message: "호가 압력 자료가 비어 있습니다", reason: null, retryAt: null, manualActionRequired: false } },
    },
  });
  await page.goto("/market");
  const book = await revealCard(page, "창구·호가 압력");
  await expect(book.getByRole("alert")).toContainText("호가 압력 자료가 비어 있습니다");
  await expect(book.locator('[data-kind="not-prepared"]')).toBeVisible();
  await expect(book.getByRole("button", { name: "다시 확인" })).toBeVisible();
  await expect(card(page, "장중 세션 DNA").locator(".mk-dna-window")).toHaveCount(6);
  await expect((await revealCard(page, "로테이션 RRG")).locator(".mk-rrg-trail")).toHaveCount(4);
  await expect((await revealCard(page, "핵심 공시 레이더")).locator(".mk-disc-item")).toHaveCount(4);
});

test("종목 탭 행과 VI 발동 탭 행을 누르면 연동 색 차트에 그 종목이 열린다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await page.goto("/market");
  const stocks = await revealCard(page, "종목");
  await openViTab(stocks);
  await expect(stocks.getByText("상승 VI").first()).toBeVisible();
  await expect(stocks.getByText("10:15:32")).toBeVisible();
  await expect(stocks.getByText("정적", { exact: true })).toBeVisible();
  await stocks.getByRole("button", { name: "에코프로" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 에코프로/);
});

test("연속 탭은 순매수·순매도 연속 종목을 보이고 행을 누르면 차트로 보낸다", async ({ page }) => {
  await page.goto("/market");
  const stocks = await revealCard(page, "종목");
  await stocks.getByRole("tab", { name: "외국인 연속" }).click();
  await expect(stocks.getByRole("region", { name: "순매수 연속" })).toContainText("삼성물산");
  await expect(stocks.getByRole("region", { name: "순매도 연속" })).toContainText("LG화학");
  await stocks.getByRole("tab", { name: "기관 연속" }).click();
  await expect(stocks.getByRole("region", { name: "순매수 연속" })).toContainText("SK하이닉스");
});

test("한 경로가 오류로 답하면 그 칸만 오류이고 나머지 칸은 보인다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/market");
  await expect((await revealCard(page, "거래대금 추이")).getByRole("alert")).toContainText("잠시 뒤 다시 시도하세요");
  await expect(card(page, "거래대금 추이").getByRole("alert")).not.toContainText(/키움|한투|ka\d{5}/);
  await expect(card(page, "지수·폭").getByText("코스피", { exact: true })).toBeVisible();
  await expect(card(page, "시장 체력 X-Ray").locator(".mk-hist-col")).toHaveCount(9);
  await expect((await revealCard(page, "누가 사고 파나")).locator('[data-subject="foreign"]').first()).toBeVisible();
  await expect((await revealCard(page, "업종 지도")).locator(".mk-tile").first()).toBeVisible();
  await expect((await revealCard(page, "종목")).getByRole("button", { name: "삼성전자" })).toBeVisible();
  await expect(main(page).getByRole("alert")).toHaveCount(1);
});

test("파생 경로가 503으로 실패해도 기존 시장 종합 칸들은 그대로 보인다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  scenario.on((url) => url.pathname === "/api/market-overview/derived", () => ({ status: 503, body: { error: { code: "not_prepared", message: "파생 표본이 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/market");
  await expect((await revealCard(page, "시장 체력 X-Ray")).getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
  await expect(card(page, "지수 기여도").getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
  await expect(card(page, "시장 추세 체력").getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
  await expect(card(page, "지수·폭").getByText("코스피", { exact: true })).toBeVisible();
  await expect(card(page, "거래대금 추이").locator(".mk-turnover li").first()).toBeVisible();
  await expect((await revealCard(page, "누가 사고 파나")).getByRole("img", { name: "장중 누적선" })).toBeVisible();
  await expect((await revealCard(page, "업종 지도")).locator(".mk-tile").first()).toBeVisible();
  await expect((await revealCard(page, "종목")).getByRole("button", { name: "삼성전자" })).toBeVisible();
});

test("키움 연결 전이면 요청 없이 연결 안내를 보이고 연결되면 칸을 받는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "키움에 연결하지 않았습니다" };
  await page.goto("/market");
  await expect(main(page).getByText("시세 연결 전입니다")).toBeVisible();
  await expect(card(page, "지수·폭")).toHaveCount(0);
  expect(anyMarketOverviewCall(scenario)).toBe(false);
  scenario.live.link(CONNECTED_KIWOOM);
  await expect(card(page, "지수·폭").getByText("코스피", { exact: true })).toBeVisible();
});


test("범위 전환 중 파생·VI·프로 응답이 대기 중이면 이전 범위 자료를 새 범위 헤더 아래에 띄우지 않는다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await page.goto("/market");
  await expect((await revealCard(page, "시장 체력 X-Ray")).locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
  await expect(card(page, "지수 기여도")).toContainText("삼성전자");
  await expect((await revealCard(page, "창구·호가 압력")).getByRole("region", { name: "매수 압력 상위" })).toContainText("삼성전자");
  const disc = await revealCard(page, "핵심 공시 레이더");
  await expect(disc.getByTestId("disclosure-total")).toContainText("총 4건");

  const stocks = card(page, "종목");
  await openViTab(stocks);
  await expect(stocks.getByRole("button", { name: "SK하이닉스" })).toBeVisible();

  const kosdaqDerived = scenario.hold((url) => url.pathname === "/api/market-overview/derived" && url.searchParams.get("scope") === "kosdaq");
  const kosdaqVi = scenario.hold((url) => url.pathname === "/api/market-overview/vi" && url.searchParams.get("scope") === "kosdaq");
  const kosdaqPro = scenario.hold((url) => url.pathname === "/api/market-overview/pro" && url.searchParams.get("scope") === "kosdaq");

  await main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" }).click();
  await revealCard(page, "시장 체력 X-Ray");
  await revealCard(page, "창구·호가 압력");
  await revealCard(page, "종목");
  await Promise.all([kosdaqDerived.received, kosdaqVi.received, kosdaqPro.received]);

  await expect(card(page, "시장 체력 X-Ray").locator(".mk-card-basis")).toContainText("코스닥");
  await expect(card(page, "시장 체력 X-Ray")).not.toContainText("82.1%");
  await expect(card(page, "지수 기여도").locator(".mk-card-basis")).toHaveCount(0);
  await expect(card(page, "지수 기여도")).not.toContainText("삼성전자");
  await expect(stocks.locator('tr[data-code="000660"]')).toHaveCount(0);
  await expect(card(page, "창구·호가 압력").locator(".mk-card-basis")).toContainText("코스닥");
  await expect(card(page, "창구·호가 압력")).not.toContainText("삼성전자");
  await expect(card(page, "핵심 공시 레이더").locator(".mk-card-basis")).toContainText("코스닥");
  await expect(card(page, "핵심 공시 레이더").getByText("SK하이닉스")).toHaveCount(0);
  await expect(card(page, "핵심 공시 레이더").getByTestId("disclosure-total")).toHaveCount(0);

  kosdaqDerived.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=kosdaq"), "GET")!);
  kosdaqVi.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/vi?scope=kosdaq"), "GET")!);
  kosdaqPro.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=kosdaq"), "GET")!);

  await expect(card(page, "지수 기여도")).toContainText("알테오젠");
  await expect(stocks.getByRole("button", { name: "에코프로" })).toBeVisible();
  await expect(card(page, "창구·호가 압력").getByRole("region", { name: "매수 압력 상위" })).toContainText("알테오젠");
});

test("한투 단독 원천에서는 VI 발동과 장중 테마가 요청 없이 미지원 안내를 보이고 실시간 전환 시 즉시 바뀐다", async ({ page, scenario }) => {
  scenario.live.marketSource = KIS_MARKET_SOURCE;
  serveMarketRankings(scenario);
  await page.goto("/market");

  const stocks = await revealCard(page, "종목");
  await openViTab(stocks);
  await expect(stocks.getByTestId("feed-unavailable")).toBeVisible();
  expect(scenario.requests.some((r) => new URL(r.url()).pathname === "/api/market-overview/vi")).toBe(false);

  const sector = await revealCard(page, "업종 지도");
  await sector.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();
  await expect(sector.getByTestId("feed-unavailable")).toBeVisible();
  expect(scenario.requests.some((r) => new URL(r.url()).pathname === "/api/market-overview/themes")).toBe(false);

  scenario.live.source(KIWOOM_MARKET_SOURCE);
  await expect(sector.getByText("HBM·AI반도체")).toBeVisible();
  await revealCard(page, "종목");
  await expect(stocks.getByRole("button", { name: "SK하이닉스" })).toBeVisible();

  scenario.live.source(KIS_MARKET_SOURCE);
  await expect(stocks.getByTestId("feed-unavailable")).toBeVisible();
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

test("시장 추세 체력 단일 시점 스파크라인은 보이는 경로와 점 마커를 함께 그린다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!.body as Record<string, unknown>;
  const maThrust = (base.maThrust as { status: "ok"; value: Record<string, unknown> }).value;
  scenario.reply((url) => url.pathname === "/api/market-overview/derived", {
    body: {
      ...base,
      maThrust: { status: "ok", value: { ...maThrust, history20d: [{ date: "2026-11-09", above20Pct: 58.6 }] } },
    },
  });
  await page.goto("/market");
  const maCard = await revealCard(page, "시장 추세 체력");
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
  await expect(card(page, "지수·폭").getByText("코스닥", { exact: true })).toBeVisible();
  const freshness = page.getByLabel("자료 신선도");
  await expect(freshness).not.toHaveAttribute("data-tone", "failed");
  await expect(freshness).not.toContainText("받지 못함");
});

test("창구·호가 압력의 총 매수·매도 잔량이 모두 0이면 양쪽 압력이 0.0%로 표시된다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as Record<string, unknown>;
  const baseBook = (base.brokerBook as { value: Record<string, unknown> }).value;
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      brokerBook: {
        status: "ok",
        value: {
          ...baseBook,
          totalBidRemaining: 0,
          totalAskRemaining: 0,
          buyPressurePct: 0,
          topBuyPressure: [],
          topSellPressure: [],
        },
      },
    },
  });
  await page.goto("/market");
  const book = await revealCard(page, "창구·호가 압력");
  const bar = book.getByTestId("broker-pressure-bar");
  await expect(bar).toContainText("매수 압력 0.0%");
  await expect(bar).toContainText("매도 압력 0.0%");
  await expect(bar).not.toContainText("100.0%");
  await expect(bar.locator('.mk-book-bar i[data-side="up"]')).toHaveAttribute("style", /width:\s*0%/);
  await expect(bar.locator('.mk-book-bar i[data-side="down"]')).toHaveAttribute("style", /width:\s*0%/);
});

test("핵심 공시 레이더의 칩 카운트는 실제 필터 가능한 항목 수와 일치하고 전체 매칭 수가 더 크면 함께 안내한다", async ({ page, scenario }) => {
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
  const disc = await revealCard(page, "핵심 공시 레이더");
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


function flowWithFutures(market: "kospi" | "kosdaq") {
  const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/flow?market=${market}&period=20`), "GET")!.body as Record<string, unknown>;
  return {
    ...base,
    futures: {
      status: "ok",
      value: {
        index: "kospi200",
        coverageDays: 3,
        days: [
          { date: "2026-12-02", individualEok: -400, foreignEok: 900, institutionEok: -500, individualContracts: -380, foreignContracts: 840, institutionContracts: -460 },
          { date: "2026-12-03", individualEok: 100, foreignEok: -250, institutionEok: 150, individualContracts: 95, foreignContracts: -230, institutionContracts: 135 },
          { date: "2026-12-04", individualEok: -200, foreignEok: 650, institutionEok: -450, individualContracts: -185, foreignContracts: 610, institutionContracts: -425 },
        ],
      },
    },
  };
}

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
  return { ...base, points };
}

test.describe("지수선물 수급 (FlowCard 안 B)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("코스피에서 선물 콤팩트 구역·원장 배지·동조 칩·단위 전환·누적선 범례 칩과 툴팁이 동작한다", async ({ page, scenario }) => {
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", { body: flowWithFutures("kospi") });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: intradayWithFutures() });

    await page.goto("/market");
    const flow = await revealCard(page, "누가 사고 파나");
    const futSection = flow.getByTestId("futures-section");
    await expect(futSection).toBeVisible();
    await expect(futSection).toContainText("지수선물 원장 3/20일");
    await expect(futSection.getByTestId("futures-sync")).toHaveAttribute("data-state", "sync");
    await expect(futSection.getByTestId("futures-sync")).toContainText("동조");
    await expect(futSection.getByRole("list", { name: "선물 주체별 순매수 막대" }).locator("li")).toHaveCount(3);
    await expect(futSection.locator('li[data-subject="foreign"] .mk-bar-value')).toHaveText("+1,300억");

    const legend = flow.getByRole("list", { name: "누적선 범례" });
    const futuresChip = legend.getByRole("button", { name: "선물 외국인" });
    const xaxis = flow.locator(".mk-lines-xaxis li");
    const futuresLine = flow.locator('.mk-line[data-subject="futuresForeign"]');
    await expect(flow.getByRole("group", { name: "선물 겹치기" })).toHaveCount(0);
    await expect(legend.getByRole("button")).toHaveCount(7);
    await expect(futuresChip).toHaveAttribute("aria-pressed", "true");
    for (const [name, subject] of [["선물 기관", "futuresInstitution"], ["선물 개인", "futuresIndividual"]] as const) {
      const chip = legend.getByRole("button", { name });
      const line = flow.locator(`.mk-line[data-subject="${subject}"]`);
      await expect(chip).toHaveAttribute("aria-pressed", "false");
      await expect(line).toHaveCount(0);
      await chip.click();
      await expect(line).toHaveAttribute("d", /^M/);
      await expect(flow.locator(`.mk-lines-ends li[data-subject="${subject}"]`)).toContainText(name);
      await chip.click();
      await expect(line).toHaveCount(0);
    }
    await expect(futuresLine).toHaveAttribute("d", /^M/);
    await expect(flow.locator(".mk-lines-ext")).toHaveCount(2);
    await expect(xaxis.first()).toHaveText("08:45");
    await expect(xaxis.last()).toHaveText("16:10");
    const futuresEnd = flow.locator('.mk-lines-ends li[data-subject="futuresForeign"]');
    await expect
      .poll(async () => {
        const [label, column] = await Promise.all([futuresEnd.boundingBox(), flow.locator(".mk-lines-ends").boundingBox()]);
        return label!.x + label!.width - (column!.x + column!.width);
      })
      .toBeLessThanOrEqual(0);

    await futSection.getByRole("group", { name: "선물 단위" }).getByRole("button", { name: "계약" }).click();
    await expect(futSection.locator('li[data-subject="foreign"] .mk-bar-value')).toHaveText("+1,220계약");
    await expect(futuresChip).toBeEnabled();
    await expect(futuresLine).toHaveCount(1);

    await futuresChip.click();
    await expect(futuresChip).toHaveAttribute("aria-pressed", "false");
    await expect(futuresLine).toHaveCount(0);
    await expect(flow.locator(".mk-lines-ext")).toHaveCount(0);
    await expect(xaxis.first()).toHaveText("09:00");
    await expect(xaxis.last()).toHaveText("15:30");
    await expect(flow.getByRole("list", { name: "선 끝 값" }).locator("li")).toHaveCount(4);

    const topTick = flow.locator(".mk-lines-yaxis li").first();
    await expect(topTick).toHaveText("+720억");
    await legend.getByRole("button", { name: "외국인", exact: true }).click();
    await expect(flow.locator('.mk-line[data-subject="foreign"]')).toHaveCount(0);
    await expect(topTick).toHaveText("+450억");

    await futuresChip.click();
    await expect(futuresLine).toHaveAttribute("d", /^M/);
    await expect(topTick).toHaveText("+1,120억");

    const pointer = flow.getByTestId("flow-pointer");
    await pointer.scrollIntoViewIfNeeded();
    const box = (await pointer.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(pointer.getByRole("tooltip")).toContainText("선물 외국인");
  });

  test("선물 기간 자료가 없는 응답에서는 오류 상자 없이 기간 구역만 접고 오늘 선물 선은 그린다", async ({ page, scenario }) => {
    const base = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=20"), "GET")!.body as Record<string, unknown>;
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", {
      body: {
        ...base,
        futures: {
          status: "failed",
          error: {
            code: "bad_request",
            message: "지수선물 자료를 준비 중입니다",
            reason: "unsupported_by_source",
            retryAt: null,
            manualActionRequired: false,
          },
        },
      },
    });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: intradayWithFutures() });

    await page.goto("/market");
    const flow = await revealCard(page, "누가 사고 파나");
    await expect(flow.locator('.mk-line[data-subject="futuresForeign"]')).toHaveAttribute("d", /^M/);
    await expect(flow.locator(".mk-card-basis")).toContainText("지수선물 자료 준비 중");
    await expect(flow.locator(".mk-card-basis")).not.toContainText("한투");
    await expect(flow.getByTestId("futures-section")).toHaveCount(0);
    await expect(flow.getByRole("alert")).toHaveCount(0);
  });

  test("코스닥에서는 선물 구역을 접고 코스피로 보기 단추로 코스피 범위로 전환한다", async ({ page, scenario }) => {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kosdaq",
      { body: flowWithFutures("kosdaq") },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow" && url.searchParams.get("market") === "kospi",
      { body: flowWithFutures("kospi") },
    );
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/flow/intraday" && url.searchParams.get("market") === "kospi",
      { body: intradayWithFutures() },
    );

    await page.goto("/market?scope=kosdaq");
    const flow = await revealCard(page, "누가 사고 파나");
    await expect(flow.getByTestId("futures-section")).toHaveCount(0);
    const note = flow.getByTestId("futures-kosdaq-note");
    await expect(note).toContainText("지수선물은 코스피200 기준입니다");
    await note.getByRole("button", { name: "코스피로 보기" }).click();
    await expect(page).toHaveURL(/scope=kospi/);
    await expect(flow.getByTestId("futures-section")).toBeVisible();
  });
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
  await page.goto("/market");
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
  await panel.getByRole("group", { name: "업종 보기" }).getByRole("button", { name: "장중 테마" }).click();

  await expect(panel).toContainText("테마 40개 · 등락률순");
  await expect(panel.locator(".mk-theme-row")).toHaveCount(40);
  await panel.locator('.mk-theme-row[data-code="401"]').getByRole("button", { name: "SK하이닉스" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

