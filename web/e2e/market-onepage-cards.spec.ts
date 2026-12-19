import { PHONE } from "./phone";
import { marketOverviewBaseline, SECTOR_NAMES } from "./fixtures/market-data";
import { card, main, revealCard, section } from "./fixtures/market-page";
import { cell, expect, test } from "./harness";

test("등락 종목은 9구간 분포를 보이고 구간을 누르면 개수가 읽히며 KRX·NXT 거래대금 비중을 보인다", async ({ page }) => {
  await page.goto("/market");
  const xray = await revealCard(page, "등락 종목");
  await expect(xray.locator(".mk-hist-col")).toHaveCount(9);
  await xray.locator('.mk-hist-col[data-bucket="+0.5~+2%"] button').click();
  await expect(xray.getByTestId("histogram-readout")).toContainText("+0.5~+2%");
  await expect(xray.locator('.mk-venue-item[data-venue="krx"]')).toContainText("82.1%");
  await expect(xray.locator('.mk-venue-item[data-venue="nxt"]')).toContainText("17.9%");
});

test("이동평균선 위 종목은 5·20·60·200일선 비율을 보이고 20일선 추이를 그린다", async ({ page }) => {
  await page.goto("/market");
  const maThrust = await revealCard(page, "이동평균선 위 종목");
  for (const ma of ["ma5", "ma20", "ma60", "ma200"]) await expect(maThrust.locator(`[data-ma="${ma}"]`)).toBeVisible();
  await expect(maThrust.locator(".mk-ma-path")).toHaveAttribute("d", /^M/);
});

test("순환 지도는 4분면 궤적을 그리고 고른 테마의 읽기 칸에 한글 분면 이름과 값을 보인다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/themes"), "GET")!.body as { themes: { status: "ok"; value: Record<string, unknown>[] } };
  scenario.reply((url) => url.pathname === "/api/market-overview/themes", {
    body: { ...base, themes: { status: "ok", value: [...base.themes.value, { code: "304", name: "바이오 신약", stockCount: 15, changeRate: 1.42, periodReturn: 2.1, rising: 9, falling: 4, leaders: ["알테오젠"] }] } },
  });
  await page.goto("/market");
  const rrg = await revealCard(page, "순환 지도");
  await expect(rrg.locator(".mk-rrg-svg")).toBeVisible();
  await expect(rrg.locator(".mk-rrg-bg")).toHaveCount(4);
  for (const [quadrant, label] of [["improving", "강해지는 중"], ["leading", "주도"], ["lagging", "소외"], ["weakening", "힘 빠지는 중"]] as const) {
    await expect(rrg.locator(`.mk-rrg-quad-text[data-quadrant="${quadrant}"]`)).toHaveText(label);
    await expect(rrg.locator(`.mk-rrg-filter-btn[data-quadrant="${quadrant}"]`)).toContainText(label);
  }
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(4);

  await section(page, "themes").locator('.mk-rank-row[data-code="304"]').click();
  const tip = rrg.getByTestId("rrg-tooltip");
  await expect(tip).toContainText("바이오 신약");
  await expect(tip).toContainText("강해지는 중");
  await expect(tip).not.toContainText("Improving");
  await expect(tip).toContainText("99.50");
  await expect(tip).toContainText("101.30");
  await expect(tip).toContainText("+1.42%");
});

test("순환 지도 대상을 업종으로 바꾸면 업종 계열이 그려지고 업종 순위 표의 업종을 누르면 읽기 칸이 그 업종이 된다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealCard(page, "순환 지도");
  await rrg.getByRole("group", { name: "순환 지도 대상" }).getByRole("button", { name: "업종" }).click();
  await expect(page).toHaveURL(/rrg=sectors/);
  await expect(rrg.locator('.mk-rrg-series[data-code="013"]')).toBeVisible();
  const [sector] = SECTOR_NAMES.kospi;
  await card(page, "업종 순위").getByRole("table", { name: "코스피 업종 순위" }).getByRole("button", { name: sector!, exact: true }).click();
  await expect(rrg.getByTestId("rrg-tooltip")).toContainText(sector!);
  await expect(rrg.locator(".mk-rrg-svg")).toHaveAttribute("data-pinned-code", "013");
});

test("주요 공시는 공시 원문 새 탭 링크를 두고 유형을 거른 뒤 종목을 누르면 차트가 그 종목으로 바뀐다", async ({ page }) => {
  await page.goto("/market");
  const disclosures = section(page, "disclosures");
  const source = disclosures.getByRole("link", { name: "SK하이닉스 공시 원문, 새 탭" });
  await expect(source).toHaveAttribute("href", "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261109000101");
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("rel", "noopener noreferrer");

  await disclosures.getByRole("group", { name: "공시 유형 필터" }).getByRole("button", { name: /^실적/ }).click();
  await disclosures.locator('.mk-disc-item[data-code="196170"] .mk-disc-row').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 알테오젠/);
});

test("다크와 라이트에서 이동평균선 카드와 순환 지도 그림 면의 배경색이 같고 가로 스크롤이 없다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  for (const [theme, mode] of [["editorial-dark", "dark"], ["editorial-light", "light"]] as const) {
    if (theme !== "editorial-dark") {
      await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
      await page.reload();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    const surface = (selector: string) =>
      page.evaluate((target) => [getComputedStyle(document.querySelector(target)!).backgroundColor, document.documentElement.scrollWidth - document.documentElement.clientWidth] as const, selector);
    await expect((await revealCard(page, "이동평균선 위 종목")).locator(".mk-ma-gauge").first()).toBeVisible();
    const [maBackground, maOverflow] = await surface(".mk-ma-gauge");
    await expect((await revealCard(page, "순환 지도")).locator(".mk-rrg-plot-wrap")).toBeVisible();
    const [rrgBackground, rrgOverflow] = await surface(".mk-rrg-plot-wrap");
    expect(rrgBackground, theme).toBe(maBackground);
    expect(Math.max(maOverflow, rrgOverflow), theme).toBeLessThanOrEqual(0);
  }
});

test("390×844에서 카드 오류의 다시 시도 단추 높이가 44px 이상이다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({
    status: 503,
    body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } },
  }));
  await page.setViewportSize(PHONE.viewport);
  await page.goto("/market");
  const retry = (await revealCard(page, "거래대금 추이")).getByRole("button", { name: "다시 시도", exact: true }).first();
  await expect(retry).toBeVisible();
  expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await expect(main(page).getByRole("alert").first()).toBeVisible();
});
