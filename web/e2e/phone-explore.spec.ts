import type { RankingPage } from "../src/api/generated/RankingPage";
import type { RankingRequest } from "../src/api/generated/RankingRequest";
import type { RankingRow } from "../src/api/generated/RankingRow";
import type { Screen } from "../src/api/generated/Screen";
import { isRankingRequest, serveRankings } from "./fixtures/ranking-data";
import { expect, test } from "./harness";
import {
  emulateSafeArea,
  expectNoHorizontalScroll,
  expectSafeAreaRespected,
  expectTextSizes,
  expectTouchTargets,
  PHONE,
  PHONE_LANDSCAPE,
} from "./phone";

test.use(PHONE);

function gainersRows(): RankingRow[] {
  return [
    {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 4.12,
      figures: { kind: "movers", priceChange: 8_500, volume: 3_420_000 },
    },
    {
      rank: 2,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 78_300,
      changeRate: 2.35,
      figures: { kind: "movers", priceChange: 1_800, volume: 12_500_000 },
    },
  ];
}

function programRows(): RankingRow[] {
  return [
    {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 1.66,
      figures: { kind: "netAmounts", net: 18_000_000_000, buy: 42_000_000_000, sell: 24_000_000_000 },
    },
    {
      rank: 2,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 78_300,
      changeRate: 0.51,
      figures: { kind: "netAmounts", net: -3_000_000_000, buy: 19_000_000_000, sell: 22_000_000_000 },
    },
  ];
}

test("탐색 탭 8칸 바로가기, 탐색 탭 두 번 검색, 미구현 칸 준비 중입니다, 터치 대상과 safe-area를 지킨다", async ({ page, scenario }) => {
  serveRankings(scenario);
  const screens: Screen[] = [
    { id: "scr-1", name: "신고가 돌파", markets: [], exclude: [], conditions: [] },
    { id: "scr-2", name: "거래대금 급증", markets: [], exclude: [], conditions: [] },
  ];
  const current = scenario.documents.screens();
  scenario.documents.saveScreens({ revision: current.revision + 1, screens });

  await page.goto("/?tab=explore");
  await emulateSafeArea(page);

  const pane = page.locator("[data-phone-pane='explore']");
  await expect(pane).toBeVisible();
  await expect(pane.getByRole("group", { name: "탐색 바로가기" }).getByRole("button")).toHaveCount(8);

  await expect(pane.locator("#phone-explore-ranking tbody tr")).toHaveCount(6);
  await expect(pane.getByTestId("explore-ranking-age")).toContainText("10초마다");
  await expect(pane.getByRole("region", { name: "내 조건식" })).toContainText("신고가 돌파");
  await expect(pane.getByRole("region", { name: "내 조건식" })).toContainText("거래대금 급증");

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectSafeAreaRespected(page, pane);
  await expectTextSizes(page);

  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  await tabs.locator("[data-phone-tab='explore']").click();
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);

  await pane.getByRole("button", { name: "종목 · 조건식 · 기능 찾기" }).click();
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  await page.keyboard.press("Escape");

  for (const label of ["장전", "테마", "유사 패턴"]) {
    await pane.getByRole("button", { name: label, exact: true }).click();
    await expect(pane.getByTestId("explore-pending-notice")).toContainText("준비 중입니다");
  }

  await pane.getByRole("button", { name: "수급", exact: true }).click();
  await expect(page).toHaveURL(/screen=flow/);

  await page.goBack();
  await expect(pane).toBeVisible();
  await pane.getByRole("button", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap$/);

  await page.goBack();
  await expect(pane).toBeVisible();
  await pane.getByRole("button", { name: "ETF", exact: true }).click();
  await expect(page).toHaveURL(/\/etf$/);

  await page.goBack();
  await expect(pane).toBeVisible();
  await pane.getByRole("button", { name: "스크리너", exact: true }).click();
  await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
  await expect(pane).toHaveAttribute("data-phone-live", "false");
});

test("순위 조각 전환, 표 가로 스크롤과 첫 열 고정, 공개 모드 not_prepared를 확인한다", async ({ page, scenario }) => {
  const requests: RankingRequest[] = [];
  scenario.on(isRankingRequest, (request) => {
    const asked: RankingRequest = request.postDataJSON();
    requests.push(asked);
    if (asked.ranking.kind === "losers") {
      return {
        status: 400,
        body: { error: { code: "not_prepared", message: "공개 모드에서 준비되지 않은 조건입니다" } },
      };
    }
    const rows: RankingRow[] = asked.ranking.kind === "gainers"
      ? gainersRows()
      : asked.ranking.kind === "program"
        ? programRows()
        : [
            {
              rank: 1,
              code: "000660",
              name: "한화에어로스페이스긴종목명",
              listed: true,
              price: 412_000,
              changeRate: 3.12,
              figures: { kind: "tradeAmount", tradeAmount: 980_000_000_000, volume: 2_340_000, placesGained: 2 },
            },
            {
              rank: 2,
              code: "005930",
              name: "삼성전자",
              listed: true,
              price: 78_300,
              changeRate: 0.51,
              figures: { kind: "tradeAmount", tradeAmount: 152_000_000_000, volume: 19_400_000, placesGained: 0 },
            },
          ];
    const body: RankingPage = {
      rows,
      pages: 1,
      end: true,
      limited: false,
      hidden: 0,
      fetchedAt: Math.floor(scenario.now / 1000) - 12,
      source: "kiwoom",
    };
    return { body };
  });

  await page.goto("/?tab=explore");
  const ranking = page.locator("#phone-explore-ranking");
  await expect(ranking.locator("tbody tr")).toHaveCount(2);

  await expect(ranking.locator("thead th")).toHaveCount(5);

  const stickyCheck = await ranking.evaluate((root) => {
    const wrap = root.querySelector<HTMLElement>(".phone-table-wrap");
    const firstCell = root.querySelector<HTMLElement>("tbody tr th:first-child");
    const lastCell = root.querySelector<HTMLElement>("tbody tr td:last-child");
    if (!wrap || !firstCell || !lastCell) {
      throw new Error("ranking table elements missing");
    }
    const beforeFirstLeft = firstCell.getBoundingClientRect().left;
    const beforeLastLeft = lastCell.getBoundingClientRect().left;
    const maxScroll = wrap.scrollWidth - wrap.clientWidth;
    wrap.scrollLeft = Math.max(80, maxScroll);
    const afterFirstLeft = firstCell.getBoundingClientRect().left;
    const afterLastLeft = lastCell.getBoundingClientRect().left;
    return {
      overflows: wrap.scrollWidth > wrap.clientWidth,
      firstDelta: Math.abs(afterFirstLeft - beforeFirstLeft),
      lastMoved: beforeLastLeft - afterLastLeft,
      firstWidth: Math.round(firstCell.getBoundingClientRect().width),
    };
  });

  expect(stickyCheck.overflows).toBe(true);
  expect(stickyCheck.firstDelta).toBeLessThanOrEqual(1);
  expect(stickyCheck.lastMoved).toBeGreaterThan(20);
  expect(stickyCheck.firstWidth).toBeLessThanOrEqual(150);

  const sliceGroup = ranking.getByRole("radiogroup", { name: "순위 종류" });
  await sliceGroup.getByRole("radio", { name: "상승", exact: true }).click();
  await expect(ranking.locator("thead th")).toHaveCount(5);
  await expect(ranking).toContainText("전일대비");

  await sliceGroup.getByRole("radio", { name: "프로그램", exact: true }).click();
  await expect(ranking.locator("thead th")).toHaveCount(6);
  await expect(ranking).toContainText("순매수");
  await expect(ranking).toContainText("매수");
  await expect(ranking).toContainText("매도");

  await sliceGroup.getByRole("radio", { name: "하락", exact: true }).click();
  await expect(ranking).toContainText("미리 만든 조건만 볼 수 있습니다");

  expect(scenario.live.messages.some((m) => m.type === "subscribe_whales")).toBe(false);
  await sliceGroup.getByRole("radio", { name: "고래", exact: true }).click();
  await expect.poll(() => scenario.live.messages.some((m) => m.type === "subscribe_whales")).toBe(true);
  scenario.live.emit({
    type: "whale_snapshot",
    events: [
      { id: 1, at: Math.floor(scenario.now / 1000) - 5, symbol: "005930", side: "buy", price: 78_300, quantity: 3_000, amountWon: 234_900_000 },
    ],
    summaries: [
      {
        symbol: "005930",
        buyCount: 2,
        sellCount: 0,
        buyWon: 420_000_000,
        sellWon: 0,
        netWon: 420_000_000,
        maxBuyWon: 234_900_000,
        maxSellWon: 0,
        lastPrice: 78_300,
        lastAt: Math.floor(scenario.now / 1000) - 5,
        tiers: [],
      },
    ],
    watchedCount: 1,
  });
  await expect(ranking).toContainText("고래 순매수");
  await expect(ranking).toContainText("삼성전자");

  const text = await page.locator("[data-phone-pane='explore']").innerText();
  expect(text).not.toMatch(/키움|한투|한국투자|점검|장애/);
  expect(requests.map((r) => r.ranking.kind)).toEqual(["tradeAmount", "gainers", "program", "losers"]);
});

test("순위 미리보기 시세 구독 수가 보이는 줄 수를 넘지 않고 탭을 떠나면 0으로 끊긴다", async ({ page, scenario }) => {
  serveRankings(scenario);

  await page.goto("/?tab=explore");
  const ranking = page.locator("#phone-explore-ranking");
  await expect(ranking.locator("tbody tr")).toHaveCount(6);

  const renderedCount = Number(await ranking.getAttribute("data-explore-rendered-rows"));
  const leaseCount = Number(await ranking.getAttribute("data-explore-quote-leases"));
  expect(renderedCount).toBe(6);
  expect(leaseCount).toBeLessThanOrEqual(renderedCount);
  expect(leaseCount).toBeLessThanOrEqual(24);

  await expect.poll(() => {
    const watchFrames = scenario.live.messages.filter((m) => m.type === "watch");
    return watchFrames[watchFrames.length - 1]?.symbols.length ?? 0;
  }).toBe(6);

  await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='home']").click();
  await expect(page).toHaveURL(/tab=home/);

  await expect.poll(() => {
    const watchFrames = scenario.live.messages.filter((m) => m.type === "watch");
    return watchFrames[watchFrames.length - 1]?.symbols.length ?? -1;
  }).toBe(0);
});

test("순위 줄을 누르면 종목 허브가 열리고 내 조건식 줄을 누르면 스크리너가 열린다", async ({ page, scenario }) => {
  serveRankings(scenario);
  const current = scenario.documents.screens();
  scenario.documents.saveScreens({
    revision: current.revision + 1,
    screens: [
      { id: "scr-first", name: "첫째 식", markets: [], exclude: [], conditions: [] },
      { id: "scr-second", name: "둘째 식", markets: [], exclude: [], conditions: [] },
    ],
  });

  await page.goto("/?tab=explore");
  const ranking = page.locator("#phone-explore-ranking");
  await expect(ranking.locator("tbody tr")).toHaveCount(6);

  await ranking.locator("tbody tr").first().getByRole("button").click();
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page).toHaveURL(/code=005930/);

  await page.goto("/?tab=explore");
  const myScreens = page.getByRole("region", { name: "내 조건식" });
  await myScreens.getByRole("button", { name: "둘째 식" }).click();
  const screener = page.locator("aside[aria-label='스크리너']");
  await expect(screener).toBeVisible();
  await expect(screener.getByRole("button", { name: "조건식: 둘째 식" })).toBeVisible();
});

test.describe("가로 844x390", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 화면에서도 탐색 탭이 가로 넘침 없이 보인다", async ({ page, scenario }) => {
    serveRankings(scenario);
    await page.goto("/?tab=explore");
    const pane = page.locator("[data-phone-pane='explore']");
    await expect(pane).toBeVisible();
    await expect(pane.locator("#phone-explore-ranking tbody tr")).toHaveCount(6);
    await expectNoHorizontalScroll(page);
  });
});
