import type { Page } from "@playwright/test";
import type { RankingPage } from "../src/api/generated/RankingPage";
import type { RankingRow } from "../src/api/generated/RankingRow";
import { anyMarketOverviewCall, indexCardWithInvestors, indexCardWithoutBreadth, marketOverviewBaseline, marketOverviewCalls, marketOverviewScopedCalls, RANKING_ROWS, SECTOR_NAMES, serveMarketRankings } from "./fixtures/market-data";
import { KIS_MARKET_SOURCE, KIWOOM_MARKET_SOURCE } from "./fixtures/market-source";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, expect, fixedWait, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
const card = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });
const PER_MARKET_ROUTES = ["sectors", "flow", "flow/intraday", "turnover"] as const;

async function revealCard(page: Page, name: string) {
  const target = card(page, name);
  await target.scrollIntoViewIfNeeded();
  return target;
}

const sectorTile = (page: Page, name: string) =>
  card(page, "업종 지도").getByRole("group", { name: "업종 지도" }).getByRole("button", { name: new RegExp(`^${name}`) });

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
  const xray = card(page, "시장 체력 X-Ray");
  await expect(xray.locator(".mk-hist-col")).toHaveCount(9);
  await xray.locator('.mk-hist-col[data-bucket="+0.5~+2%"] button').click();
  await expect(xray.getByTestId("histogram-readout")).toContainText("+0.5~+2%");
  await expect(xray.locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
  await expect(xray.locator('.mk-venue-cell[data-venue="nxt"]')).toContainText("17.9%");
});

test("지수 기여도와 시장 추세 체력은 파생 지표를 보이고 기여 종목을 누르면 차트로 보낸다", async ({ page }) => {
  await page.goto("/market");
  const attribution = card(page, "지수 기여도");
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

test("핵심 공시 레이더는 유형별 필터링과 공시 종목 차트 이동을 지원한다", async ({ page }) => {
  await page.goto("/market");
  const disc = await revealCard(page, "핵심 공시 레이더");
  await expect(disc.getByTestId("disclosure-total")).toContainText("총 4건");
  await expect(disc.locator(".mk-disc-item")).toHaveCount(4);

  const filters = disc.getByRole("group", { name: "공시 유형 필터" });
  await filters.getByRole("button", { name: /수주·계약/ }).click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(1);
  await expect(disc.locator(".mk-disc-item").first()).toContainText("SK하이닉스");
  await expect(disc.locator(".mk-disc-item").first()).toContainText("2026.11.09");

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
  await expect(card(page, "시장 체력 X-Ray").locator(".mk-hist-col")).toHaveCount(9);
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
  await stocks.getByRole("tab", { name: "VI 발동" }).click();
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
  await expect(card(page, "거래대금 추이").getByRole("alert")).toContainText("잠시 뒤 다시 시도하세요");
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
  await expect(card(page, "시장 체력 X-Ray").getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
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

test("범위 전환 중 파생·VI·프로 응답이 대기 중이면 이전 범위 자료를 새 범위 헤더 아래에 띄우지 않는다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await page.goto("/market");
  await expect(card(page, "시장 체력 X-Ray").locator('.mk-venue-cell[data-venue="krx"]')).toContainText("82.1%");
  await expect(card(page, "지수 기여도")).toContainText("삼성전자");
  await expect((await revealCard(page, "창구·호가 압력")).getByRole("region", { name: "매수 압력 상위" })).toContainText("삼성전자");
  const disc = await revealCard(page, "핵심 공시 레이더");
  await expect(disc.getByTestId("disclosure-total")).toContainText("총 4건");

  const stocks = card(page, "종목");
  await stocks.getByRole("tab", { name: "VI 발동" }).click();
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
  await stocks.getByRole("tab", { name: "VI 발동" }).click();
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
  const maCard = card(page, "시장 추세 체력");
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

test.describe("시장 종합 레이아웃", () => {
  const OVERVIEW_ROUTES = ["sectors", "flow", "flow/intraday", "turnover"] as const;
  const ROWS_OF_A_LONG_RANKING = 14;
  const longRanking = (): RankingRow[] => Array.from({ length: ROWS_OF_A_LONG_RANKING }, (_, index) => ({ ...RANKING_ROWS.kospi.tradeAmount[0]!, rank: index + 1, code: `00${1000 + index}`, name: `종목${index + 1}` }));
  const rankingPage = (scenario: Scenario, rows: RankingRow[]): RankingPage => ({ rows, pages: 1, end: true, limited: false, hidden: 0, fetchedAt: Math.floor(scenario.now / 1000), source: "kiwoom" });
  const heightsOfCards = (page: Page) => page.locator(".mk-grid > [data-card]").evaluateAll((cards) => Object.fromEntries(cards.map((c) => [c.getAttribute("data-card")!, c.getBoundingClientRect().height])));

  async function expectSameCardHeightsBeforeAndAfterLoading(page: Page, scenario: Scenario, rankingRows: number) {
    await page.setViewportSize({ width: 1024, height: 900 });
    const indexKospi = scenario.hold((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi");
    const indexKosdaq = scenario.hold((url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kosdaq");
    const derived = scenario.hold((url) => url.pathname === "/api/market-overview/derived");
    const pro = scenario.hold((url) => url.pathname === "/api/market-overview/pro");
    const overview = OVERVIEW_ROUTES.map((route) => ({ route, held: scenario.hold((url) => url.pathname === `/api/market-overview/${route}`) }));
    const ranking = scenario.hold((url, request) => url.pathname === "/api/rankings" && request.method() === "POST");
    await page.goto("/market");
    await revealCard(page, "누가 사고 파나");
    await revealCard(page, "업종 지도");
    await revealCard(page, "종목");
    await Promise.all([indexKospi.received, indexKosdaq.received, derived.received, pro.received, ...overview.map(({ held }) => held.received), ranking.received]);
    await expect(main(page).getByRole("status").first()).toBeVisible();
    const loading = await heightsOfCards(page);

    indexKospi.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/index?market=kospi"), "GET")!);
    indexKosdaq.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/index?market=kosdaq"), "GET")!);
    derived.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!);
    pro.reply(marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!);
    for (const { route, held } of overview) held.reply(marketOverviewBaseline(new URL(`http://host/api/market-overview/${route}?market=kospi`), "GET")!);
    ranking.reply({ body: rankingPage(scenario, longRanking().slice(0, rankingRows)) });
    const stocks = main(page).getByRole("region", { name: "종목", exact: true });
    await expect(rankingRows === 0 ? stocks.getByText("순위가 비어 있습니다") : stocks.getByRole("button", { name: "종목1", exact: true })).toBeVisible();
    await expect(main(page).getByRole("region", { name: "지수·폭" }).getByText("코스피", { exact: true })).toBeVisible();
    await expect(main(page).getByRole("region", { name: "지수·폭" }).getByText("코스닥", { exact: true })).toBeVisible();
    await expect(main(page).getByRole("region", { name: "업종 지도" }).locator(".mk-tile").first()).toBeVisible();
    await expect(main(page).getByRole("region", { name: "거래대금 추이" }).locator(".mk-turnover li").first()).toBeVisible();
    await expect(main(page).getByRole("region", { name: "누가 사고 파나" }).locator(".mk-line").first()).toBeVisible();
    await expect(main(page).getByRole("region", { name: "시장 체력 X-Ray" }).getByText("KRX 정규장")).toBeVisible();
    await expect(main(page).getByRole("region", { name: "핵심 공시 레이더" }).locator(".mk-disc-item").first()).toBeVisible();
    const loaded = await heightsOfCards(page);

    expect(Object.keys(loaded).sort()).toEqual(Object.keys(loading).sort());
    const drift = Object.fromEntries(Object.keys(loaded).map((c) => [c, `${Math.round(loading[c]!)} → ${Math.round(loaded[c]!)}`]));
    for (const c of Object.keys(loaded)) expect(Math.abs(loaded[c]! - loading[c]!), `순위 ${rankingRows}줄 ${JSON.stringify(drift)}`).toBeLessThanOrEqual(1);
  }

  for (const rankingRows of [ROWS_OF_A_LONG_RANKING, 10, 5, 0]) {
    test(`시장 종합 1024px 카드 높이는 불러오기 전후가 같다 (순위 ${rankingRows}줄)`, async ({ page, scenario }) => {
      await expectSameCardHeightsBeforeAndAfterLoading(page, scenario, rankingRows);
    });
  }

  test("390px 시장 종합 막대는 구역 칩과 시장·기간 메뉴 두 개를 44px 이상으로 두고 지수 2열을 유지한다", async ({ page }) => {
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    const freshness = page.locator(".page-frame-freshness");
    await expect(freshness).toBeVisible();
    expect((await freshness.boundingBox())!.height).toBeLessThanOrEqual(32);

    const nav = main(page).getByRole("navigation", { name: "구역" });
    await expect(nav.getByRole("button")).toHaveCount(5);
    const navHeights = await nav.getByRole("button").evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().height));
    for (const h of navHeights) expect(h).toBeGreaterThanOrEqual(43.5);

    const controls = page.locator(".mk-controls");
    const scopeBtn = controls.getByRole("combobox", { name: "시장 범위", exact: true });
    const periodBtn = controls.getByRole("combobox", { name: "기간", exact: true });
    await expect(scopeBtn).toBeVisible();
    await expect(periodBtn).toBeVisible();
    const [scopeBox, periodBox] = [(await scopeBtn.boundingBox())!, (await periodBtn.boundingBox())!];
    expect(scopeBox.height).toBeGreaterThanOrEqual(43.5);
    expect(periodBox.height).toBeGreaterThanOrEqual(43.5);
    expect(Math.abs(scopeBox.y - periodBox.y)).toBeLessThanOrEqual(1);

    const index = card(page, "지수·폭");
    const kospiBox = (await index.locator('.mk-market-card[data-market="kospi"]').boundingBox())!;
    const kosdaqBox = (await index.locator('.mk-market-card[data-market="kosdaq"]').boundingBox())!;
    expect(Math.abs(kospiBox.y - kosdaqBox.y)).toBeLessThanOrEqual(2);
    expect(kosdaqBox.x).toBeGreaterThanOrEqual(kospiBox.x + kospiBox.width - 1);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await scopeBtn.click();
    await page.getByRole("menu", { name: "시장 범위", exact: true }).getByRole("menuitemradio", { name: "코스닥", exact: true }).click();
    await expect(page).toHaveURL(/scope=kosdaq/);
    await periodBtn.click();
    await page.getByRole("menu", { name: "기간", exact: true }).getByRole("menuitemradio", { name: "60일", exact: true }).click();
    await expect(page).toHaveURL(/period=60/);
  });

  test("구역 내비에 단추가 5개 있고 수급을 누르면 누가 사고 파나 카드가 뷰포트에 들어오고 현재 구역이 된다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const nav = main(page).getByRole("navigation", { name: "구역" });
    await expect(nav.getByRole("button")).toHaveCount(5);
    const flowBtn = nav.getByRole("button", { name: "수급", exact: true });
    await flowBtn.click();
    await expect(card(page, "누가 사고 파나")).toBeInViewport();
    await expect(flowBtn).toHaveAttribute("aria-current", "true");
  });

  test("아래로 스크롤해도 시장 범위 그룹이 뷰포트 안에 남는다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const stocks = card(page, "종목");
    await stocks.scrollIntoViewIfNeeded();
    await expect(stocks).toBeInViewport();
    await expect(main(page).getByRole("group", { name: "시장 범위" })).toBeInViewport();
  });

  test("전체 범위에서 시장별 카드는 코스피 기준 배지를 보이고 코스닥으로 바꾸면 코스닥 배지로 바뀐다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const marketCards = ["누가 사고 파나", "업종 지도", "거래대금 추이"] as const;
    for (const name of marketCards) {
      const basis = card(page, name).locator(".mk-card-basis");
      const badge = basis.locator('.ui-badge[data-tone="warning"]');
      await expect(badge).toHaveText("코스피 기준");
      await expect(basis.locator("[title]")).toHaveAttribute(
        "title",
        "이 자료는 시장별로만 옵니다. 전체 범위에서는 코스피를 보입니다",
      );
    }

    await main(page).getByRole("group", { name: "시장 범위" }).getByRole("button", { name: "코스닥" }).click();
    for (const name of marketCards) {
      const basis = card(page, name).locator(".mk-card-basis");
      await expect(basis).toContainText("코스닥");
      await expect(basis).not.toContainText("코스피 기준");
    }
  });

  test("390×844에서 가로 넘침과 표 스크롤이 없고 업종 패널은 아래로, 종목 표는 3열로 보이며 터치 대상이 44px 이상이다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    await expectNoHorizontalScroll(page);

    const sector = await revealCard(page, "업종 지도");
    await expect(sector.locator(".mk-tile").first()).toBeVisible();
    const mapBox = (await sector.locator(".mk-map").boundingBox())!;
    const panelBox = (await sector.getByTestId("sector-panel").boundingBox())!;
    expect(panelBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height - 1);
    await expectTouchTargets(page, { allow: [".mk-tile"] });
    await expectNoHorizontalScroll(page);

    const stocks = await revealCard(page, "종목");
    await expect(stocks.getByRole("button", { name: "삼성전자" })).toBeVisible();
    await expect(stocks.locator(".mk-table thead th")).toHaveText(["종목", "현재가", "등락률"]);
    const tableOverflow = await stocks.locator(".mk-table-wrap").evaluate((wrap) => wrap.scrollWidth - wrap.clientWidth);
    expect(tableOverflow).toBeLessThanOrEqual(0);
    await expectTouchTargets(page);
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
    const retry = turnover.getByRole("button", { name: "다시 시도", exact: true });
    await expect(retry).toBeVisible();
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await expectTouchTargets(page);
  });

  test("Editorial과 Bento 다크·라이트에서 카드 안쪽 면 배경색이 통일되고 가로 스크롤이 없다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const skins = [
      ["editorial-dark", "editorial", "dark"],
      ["editorial-light", "editorial", "light"],
      ["bento-dark", "bento", "dark"],
      ["bento-light", "bento", "light"],
    ] as const;

    await page.goto("/market");
    for (const [theme, style, mode] of skins) {
      if (theme !== "editorial-dark") {
        await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
        await page.reload();
      }
      await expect(page.locator("html")).toHaveAttribute("data-style", style);
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await expect(card(page, "시장 추세 체력").locator(".mk-ma-gauge").first()).toBeVisible();
      const rrg = await revealCard(page, "로테이션 RRG");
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

  test("시장 종합 종목 표의 더 보기는 남은 종목을 모두 펼치고 접기로 되돌릴 수 있다", async ({ page, scenario }) => {
    scenario.reply((url, request) => url.pathname === "/api/rankings" && request.method() === "POST", { body: rankingPage(scenario, longRanking()) });
    await page.goto("/market");
    const stocks = await revealCard(page, "종목");
    await expect(stocks.locator(".mk-stock-row")).toHaveCount(10);
    await stocks.getByRole("button", { name: `더 보기 (${ROWS_OF_A_LONG_RANKING - 10})` }).click();
    await expect(stocks.locator(".mk-stock-row")).toHaveCount(ROWS_OF_A_LONG_RANKING);
    await expect(stocks.getByRole("button", { name: /^더 보기/ })).toHaveCount(0);
    await stocks.getByRole("button", { name: "접기", exact: true }).click();
    await expect(stocks.locator(".mk-stock-row")).toHaveCount(10);
    await expect(stocks.getByRole("button", { name: `더 보기 (${ROWS_OF_A_LONG_RANKING - 10})` })).toBeVisible();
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
    await expect(detail.locator('[data-subject="foreignEok"]')).toContainText("+1,500억");
  });

  test("업종 패널의 RRG 궤적 보기를 누르면 RRG가 업종 모드로 바뀌고 해당 업종이 고정된다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const sectorCard = await revealCard(page, "업종 지도");
    const [sector] = SECTOR_NAMES.kospi;
    await sectorTile(page, sector!).click();
    const panel = sectorCard.getByTestId("sector-panel");
    await panel.getByRole("button", { name: "RRG 궤적 보기" }).click();

    await expect(page).toHaveURL(/rrg=sectors/);
    const rrg = card(page, "로테이션 RRG");
    await expect(rrg.getByTestId("rrg-tooltip")).toContainText(sector!);
    await expect(rrg.locator('.mk-rrg-chip[data-code="013"]')).toHaveAttribute("aria-pressed", "true");
  });

  test("종목 탭을 바꾸면 URL에 남고 새로고침해도 같은 탭이 열린다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const stocks = await revealCard(page, "종목");
    await stocks.getByRole("tab", { name: "상승", exact: true }).click();
    await expect(page).toHaveURL(/tab=gainers/);

    await page.reload();
    const reloaded = await revealCard(page, "종목");
    await expect(reloaded.getByRole("tab", { name: "상승", exact: true })).toHaveAttribute("aria-selected", "true");
  });

  test("첫 화면에서는 화면 밖 구역 API를 호출하지 않고 스크롤해 들어오면 요청한다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    await expect(card(page, "지수·폭").getByText("코스피", { exact: true })).toBeVisible();
    await fixedWait(page, 300, "초기 화면에서 화면 밖 구역 API가 호출되지 않는지 확인");

    const countPath = (pathname: string) =>
      scenario.requests.filter((req) => new URL(req.url()).pathname === pathname).length;

    expect(countPath("/api/market-overview/pro")).toBe(0);
    expect(countPath("/api/market-overview/streaks")).toBe(0);
    expect(countPath("/api/market-overview/vi")).toBe(0);

    const disc = await revealCard(page, "핵심 공시 레이더");
    await expect(disc.locator(".mk-disc-item").first()).toBeVisible();
    expect(countPath("/api/market-overview/pro")).toBe(1);
  });

  test("종목 카드 기본 탭에서는 연속 매매를 호출하지 않고 외국인 연속 탭을 열 때 요청한다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const stocks = await revealCard(page, "종목");
    await expect(stocks.getByRole("button", { name: "삼성전자" })).toBeVisible();
    await fixedWait(page, 250, "거래대금 기본 탭에서 연속 매매 API가 호출되지 않는지 확인");
    expect(marketOverviewCalls(scenario, "streaks", "kospi")).toBe(0);

    await stocks.getByRole("tab", { name: "외국인 연속" }).click();
    await expect(stocks.getByRole("region", { name: "순매수 연속" })).toContainText("삼성물산");
    expect(marketOverviewCalls(scenario, "streaks", "kospi")).toBe(1);
  });

  test("5축 체력 점수 항목은 키보드 포커스로 강조되고 포커스가 떠나면 풀린다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const index = card(page, "지수·폭");
    const axis = index.locator('.mk-radar-scores li[data-axis="breadth"]');
    await expect(axis).toBeVisible();
    await axis.focus();
    await expect(axis).toHaveAttribute("data-active", "true");
    await axis.evaluate((node) => (node as HTMLElement).blur());
    await expect(axis).toHaveAttribute("data-active", "false");
  });

  test("직전 영업일 스냅샷 폴백 응답은 5개 지표 카드에 MM/DD 마감 기준 배지를 보이고 실시간에는 숨긴다", async ({ page, scenario }) => {
    const derivedBase = marketOverviewBaseline(new URL("http://host/api/market-overview/derived?scope=all"), "GET")!.body as {
      venueShare: { status: "ok"; value: Record<string, unknown> };
      attribution: { status: "ok"; value: Record<string, unknown> };
    };
    const proBase = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as {
      sessionDna: { status: "ok"; value: Record<string, unknown> };
      brokerBook: { status: "ok"; value: Record<string, unknown> };
    };
    const intradayBase = marketOverviewBaseline(new URL("http://host/api/market-overview/flow/intraday?market=kospi"), "GET")!.body as Record<string, unknown>;

    scenario.reply((url) => url.pathname === "/api/market-overview/derived", {
      body: {
        ...derivedBase,
        phase: "closed",
        venueShare: { status: "ok", value: { ...derivedBase.venueShare.value, snapshotDay: "2026-11-06" } },
        attribution: { status: "ok", value: { ...derivedBase.attribution.value, snapshotDay: "2026-11-06" } },
      },
    });
    scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
      body: {
        ...proBase,
        phase: "closed",
        sessionDna: { status: "ok", value: { ...proBase.sessionDna.value, day: "2026-11-06", activeWindow: null, snapshotDay: "2026-11-06" } },
        brokerBook: { status: "ok", value: { ...proBase.brokerBook.value, snapshotDay: "2026-11-06" } },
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

    const xray = card(page, "시장 체력 X-Ray");
    const xrayBadge = xray.getByRole("region", { name: "거래소 거래대금 비중" }).getByTestId("snapshot-fallback-badge");
    await expect(xrayBadge).toBeVisible();
    await expect(xrayBadge.locator(".ui-badge")).toHaveText("11/06 마감 기준");
    await expect(xrayBadge.locator(".ui-badge")).toHaveAttribute("data-tone", "warning");

    const attribution = card(page, "지수 기여도");
    await expect(attribution.getByTestId("snapshot-fallback-badge").locator(".ui-badge")).toHaveText("11/06 마감 기준");

    const flow = await revealCard(page, "누가 사고 파나");
    await expect(flow.getByRole("img", { name: "장중 누적선" })).toBeVisible();
    await expect(flow.getByRole("region", { name: "오늘 누적선" }).getByTestId("snapshot-fallback-badge").locator(".ui-badge")).toHaveText("11/06 마감 기준");

    const dna = await revealCard(page, "장중 세션 DNA");
    await expect(dna.getByTestId("snapshot-fallback-badge").locator(".ui-badge")).toHaveText("11/06 마감 기준");
    await expect(dna.getByText("진행 중")).toHaveCount(0);

    const book = await revealCard(page, "창구·호가 압력");
    await expect(book.getByTestId("snapshot-fallback-badge").locator(".ui-badge")).toHaveText("11/06 마감 기준");

    scenario.reply((url) => url.pathname === "/api/market-overview/derived", { body: derivedBase });
    scenario.reply((url) => url.pathname === "/api/market-overview/pro", { body: proBase });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: intradayBase });

    await page.reload();
    await expect(card(page, "시장 체력 X-Ray").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
    await expect(card(page, "지수 기여도").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
    await revealCard(page, "누가 사고 파나");
    await expect(card(page, "누가 사고 파나").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
    await revealCard(page, "장중 세션 DNA");
    await expect(card(page, "장중 세션 DNA").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
    await revealCard(page, "창구·호가 압력");
    await expect(card(page, "창구·호가 압력").getByTestId("snapshot-fallback-badge")).toHaveCount(0);
  });

  test("지수 카드 하단에 외국인·기관·개인 순매수가 축약 표기·정확한 억 원 툴팁·방향색으로 보인다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/market");
    const index = card(page, "지수·폭");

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
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="foreign"] .mk-inv-val')).toHaveAttribute("data-tone", "down");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="institution"] .mk-inv-val')).toHaveText("0억");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="institution"] .mk-inv-val')).toHaveAttribute("data-tone", "flat");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="individual"] .mk-inv-val')).toHaveText("+640억");
    await expect(kosdaqStrip.locator('.mk-inv-cell[data-subject="individual"] .mk-inv-val')).toHaveAttribute("data-tone", "up");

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
    const index = card(page, "지수·폭");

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

  test("장전(08:00~09:00)에는 지수·X-Ray·기여도·거래대금에 NXT 장전 집계를 보이고 5축 진단과 수급은 개시 안내로 구분한다", async ({ page, scenario }) => {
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
    const index = card(page, "지수·폭");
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

    const diagnosis = index.getByTestId("market-diagnosis");
    await expect(diagnosis).toHaveAttribute("data-mode", "premarket");
    await expect(diagnosis).toContainText("08:00부터 NXT 거래대금·등락 종목 수·분포·순위를 갱신합니다");
    await expect(diagnosis.locator(".mk-radar-svg")).toHaveCount(0);

    const xray = card(page, "시장 체력 X-Ray");
    await xray.scrollIntoViewIfNeeded();
    await expect(xray.locator(".mk-card-basis")).toContainText("NXT 장전");
    await expect(xray).toContainText("NXT 대상 601종목");

    const attribution = card(page, "지수 기여도");
    await attribution.scrollIntoViewIfNeeded();
    await expect(attribution.locator(".mk-card-basis")).toContainText("NXT 장전");
    await expect(attribution.locator(".mk-card-basis")).not.toContainText("지수 +0.00pt");

    const turnover = card(page, "거래대금 추이");
    await turnover.scrollIntoViewIfNeeded();
    await expect(turnover.locator(".mk-card-basis")).toContainText("NXT 장전");
    await expect(turnover.locator('li[data-today="true"]')).toHaveAttribute("aria-label", /NXT 장전/);

    const flow = card(page, "누가 사고 파나");
    await flow.scrollIntoViewIfNeeded();
    await expect(flow.locator('[role="alert"]')).toHaveCount(0);
    await expect(flow).toContainText("직전 거래일 확정 기준 · 당일 투자자 수급은 09:00 개시 후 집계합니다");
    await expect(flow).toContainText("투자자·프로그램 장중 누적선은 09:00 개시 후 집계합니다");

    scenario.reply(
      (url) => url.pathname === "/api/market-overview/derived",
      {
        body: {
          scope: "all",
          phase: "preMarket",
          receivedAt: 1_794_180_600,
          histogram: { status: "ok", value: [] },
          venueShare: { status: "ok", value: { krxTradeValueEok: 70_000, nxtTradeValueEok: 20_000, krxRatioPct: 77.8, nxtRatioPct: 22.2, snapshotDay: "2026-11-06" } },
          attribution: {
            status: "ok",
            value: {
              market: "kospi",
              indexChangePoints: 22.34,
              basis: "nxtPreMarket",
              snapshotDay: "2026-11-06",
              topPositive: [{ code: "005930", name: "삼성전자", market: "kospi", changeRate: 2.4, points: 11.42, capDeltaEok: 82_000 }],
              topNegative: [],
              topTwoConcentrationPct: 64.5,
            },
          },
          maThrust: { status: "ok", value: { asOf: "2026-11-06", totalStocks: 601, above5Pct: 60.0, above20Pct: 55.0, above60Pct: 50.0, above200Pct: 45.0, history20d: [] } },
        },
      },
    );
    await page.reload();
    await attribution.scrollIntoViewIfNeeded();
    await expect(attribution.locator(".mk-card-basis")).toContainText("11/06 마감 기준");
    await expect(attribution.locator(".mk-card-basis")).toContainText("지수 +22.34pt");
    await expect(attribution.locator(".mk-card-basis")).not.toContainText("NXT 장전");
  });

  test("모바일 390px 2열 지수 카드의 수급 스트립은 가로 넘침 없이 3행으로 접힌다", async ({ page }) => {
    await page.setViewportSize(PHONE.viewport);
    await page.goto("/market");
    const index = card(page, "지수·폭");
    const kospiStrip = index.locator('.mk-market-card[data-market="kospi"] [data-cell="investors"]');
    await expect(kospiStrip.locator('[data-subject="foreign"] .mk-inv-val')).toHaveText("+1.2조");
    await expect(kospiStrip.locator('[data-subject="individual"] .mk-inv-val')).toHaveText("−1.6조");
    const firstBox = (await kospiStrip.locator(".mk-inv-cell").nth(0).boundingBox())!;
    const secondBox = (await kospiStrip.locator(".mk-inv-cell").nth(1).boundingBox())!;
    expect(secondBox.y).toBeGreaterThan(firstBox.y);
    await expectNoHorizontalScroll(page);
  });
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
    { at: dayStart + 945 * 60, individualEok: null, foreignEok: null, institutionEok: null, programEok: null, futuresIndividualEok: -510, futuresForeignEok: 1120, futuresInstitutionEok: -610 },
  );
  return { ...base, points };
}

test.describe("지수선물 수급 (FlowCard 안 B)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("코스피에서 선물 콤팩트 구역·원장 배지·동조 칩·단위 전환·선물 겹치기와 툴팁이 동작한다", async ({ page, scenario }) => {
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", { body: flowWithFutures("kospi") });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: intradayWithFutures() });

    await page.goto("/market");
    const flow = await revealCard(page, "누가 사고 파나");
    const futSection = flow.getByTestId("futures-section");
    await expect(futSection).toBeVisible();
    await expect(futSection).toContainText("원장 3/20일");
    await expect(futSection.getByTestId("futures-sync")).toHaveAttribute("data-state", "sync");
    await expect(futSection.getByTestId("futures-sync")).toContainText("동조");
    await expect(futSection.getByRole("list", { name: "선물 주체별 순매수 막대" }).locator("li")).toHaveCount(3);
    await expect(futSection.locator('li[data-subject="foreign"] .mk-bar-value')).toHaveText("+1,300억");

    const unitGroup = futSection.getByRole("group", { name: "선물 단위" });
    const overlayGroup = flow.getByRole("group", { name: "선물 겹치기" });
    await unitGroup.getByRole("button", { name: "계약" }).click();
    await expect(futSection.locator('li[data-subject="foreign"] .mk-bar-value')).toHaveText("+1,220계약");
    await expect(overlayGroup.getByRole("button", { name: "선물 겹치기" })).toBeDisabled();

    await unitGroup.getByRole("button", { name: "억원" }).click();
    await expect(overlayGroup.getByRole("button", { name: "선물 겹치기" })).toBeEnabled();
    await expect(flow.locator(".mk-lines-xaxis li").first()).toHaveText("09:00");
    await expect(flow.locator(".mk-lines-xaxis li").last()).toHaveText("15:30");

    await overlayGroup.getByRole("button", { name: "선물 겹치기" }).click();
    await expect(flow.locator('.mk-line[data-subject="futuresForeign"]')).toHaveAttribute("d", /^M/);
    await expect(flow.locator(".mk-lines-ext")).toHaveCount(2);
    await expect(flow.locator(".mk-lines-xaxis li").first()).toHaveText("08:45");
    await expect(flow.locator(".mk-lines-xaxis li").last()).toHaveText("15:45");
    await expect(flow.getByRole("list", { name: "누적선 범례" })).toContainText("선물 외국인");

    const pointer = flow.getByTestId("flow-pointer");
    await pointer.scrollIntoViewIfNeeded();
    const box = (await pointer.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(pointer.getByRole("tooltip")).toContainText("선물 외국인");
  });

  test("한투 미연결 응답에서는 오류 상자 없이 선물 구역을 접고 머리 배지만 보인다", async ({ page, scenario }) => {
    const base = marketOverviewBaseline(new URL("http://host/api/market-overview/flow?market=kospi&period=20"), "GET")!.body as Record<string, unknown>;
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", {
      body: {
        ...base,
        futures: {
          status: "failed",
          error: {
            code: "bad_request",
            message: "지수선물 수급은 한투 연결과 일별 원장이 준비돼야 볼 수 있습니다",
            reason: "unsupported_by_source",
            retryAt: null,
            manualActionRequired: false,
          },
        },
      },
    });

    await page.goto("/market");
    const flow = await revealCard(page, "누가 사고 파나");
    await expect(flow.locator(".mk-card-basis")).toContainText("지수선물: 한투 연결 시");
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
        await page.clock.runFor(50);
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
