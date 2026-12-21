import type { RankingPage } from "../src/api/generated/RankingPage";
import type { RankingRequest } from "../src/api/generated/RankingRequest";
import type { RankingRow } from "../src/api/generated/RankingRow";
import { isRankingRequest, serveRankings, UNLISTED_CODE } from "./fixtures/ranking-data";
import { expect, test } from "./harness";
import {
  emulateSafeArea,
  expectNoHorizontalScroll,
  expectSafeAreaRespected,
  expectTextSizes,
  expectTouchTargets,
  openPhoneMenuItem,
  PHONE,
  PHONE_LANDSCAPE,
} from "./phone";

test.use(PHONE);

const AC10_COMBOS = [
  { width: 360, theme: "dark" },
  { width: 360, theme: "light" },
  { width: 390, theme: "dark" },
  { width: 390, theme: "light" },
] as const;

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

function programRows(direction: "netBuy" | "netSell"): RankingRow[] {
  const sign = direction === "netSell" ? -1 : 1;
  return [
    {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 1.66,
      figures: {
        kind: "netAmounts",
        net: sign * 18_000_000_000,
        buy: 42_000_000_000,
        sell: 24_000_000_000,
      },
    },
    {
      rank: 2,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 78_300,
      changeRate: 0.51,
      figures: {
        kind: "netAmounts",
        net: -sign * 3_000_000_000,
        buy: 19_000_000_000,
        sell: 22_000_000_000,
      },
    },
  ];
}

test("☰ 메뉴 시장 묶음에 순위가 있고 첫 종목 줄이 y 60px 이하에서 시작하며 safe-area와 터치 대상을 지킨다", async ({
  page,
  scenario,
}) => {
  serveRankings(scenario);

  await page.goto("/?screen=home");
  await page.getByTestId("phone-menu-button").click();
  const menuSheet = page.getByTestId("phone-menu-sheet");
  await expect(menuSheet).toBeVisible();
  const marketGroup = menuSheet.getByRole("region", { name: "시장", exact: true });
  const rankItem = marketGroup.getByRole("button", { name: "순위", exact: true });
  await expect(rankItem).toBeVisible();
  await rankItem.click();

  await expect(page).toHaveURL(/screen=rank/);
  const pane = page.locator("[data-phone-pane='rank']");
  await expect(pane).toBeVisible();
  await expect(page.getByTestId("phone-header-title")).toHaveText("순위");

  const firstRow = pane.locator(".phone-stock-row").first();
  await expect(firstRow).toBeVisible();
  const firstRowBox = (await firstRow.boundingBox())!;
  expect(firstRowBox.y).toBeLessThanOrEqual(60);

  const bottomBar = pane.getByRole("tablist", { name: "순위 하단 메뉴" });
  await expect(bottomBar).toBeVisible();
  const tabLabels = await bottomBar.getByRole("tab").evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? "").trim()),
  );
  expect(tabLabels).toEqual(["거래대금", "상승", "하락", "고래", "프로그램"]);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectTextSizes(page);

  await emulateSafeArea(page);
  await expectSafeAreaRespected(page, pane);
});

test("탐색 화면은 존재하지 않고 ?screen=explore와 ?tab=explore가 모두 순위 화면을 연다", async ({
  page,
  scenario,
}) => {
  serveRankings(scenario);

  for (const url of ["/?screen=explore", "/?tab=explore"] as const) {
    await page.goto(url);
    await expect(page.locator("[data-phone-pane='rank']")).toBeVisible();
    await expect(page.locator("[data-phone-pane='explore']")).toHaveCount(0);
    await expect(page.getByTestId("phone-header-title")).toHaveText("순위");
    await expect(page.locator("[data-phone-pane='rank'] .phone-stock-row").first()).toBeVisible();
  }
});

test("순위 하단 5탭 전환마다 보조 줄 지표가 바뀌고 시장·방향 필터와 not_prepared·고래가 동작한다", async ({
  page,
  scenario,
}) => {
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
    const rows: RankingRow[] =
      asked.ranking.kind === "gainers"
        ? gainersRows()
        : asked.ranking.kind === "program"
          ? programRows(asked.ranking.direction)
          : [
              {
                rank: 1,
                code: "000660",
                name: "한화에어로스페이스긴종목명",
                listed: true,
                price: 412_000,
                changeRate: 3.12,
                figures: {
                  kind: "tradeAmount",
                  tradeAmount: 980_000_000_000,
                  volume: 2_340_000,
                  placesGained: 2,
                },
              },
              {
                rank: 2,
                code: "005930",
                name: "삼성전자",
                listed: true,
                price: 78_300,
                changeRate: 0.51,
                figures: {
                  kind: "tradeAmount",
                  tradeAmount: 152_000_000_000,
                  volume: 19_400_000,
                  placesGained: 0,
                },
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

  await page.goto("/?screen=rank");
  const pane = page.locator("[data-phone-pane='rank']");
  const firstRow = pane.locator(".phone-stock-row").first();
  await expect(firstRow).toBeVisible();
  await expect(firstRow.locator(".phone-stock-row-sub")).toContainText("9,800억");
  await expectNoHorizontalScroll(page);

  const filterTrigger = page.getByTestId("rank-filter-trigger");
  await expect(filterTrigger).toContainText("전체 시장");
  await filterTrigger.click();
  await page.getByRole("menu", { name: "순위 조건" }).getByRole("menuitemradio", { name: "코스피", exact: true }).click();
  await expect(filterTrigger).toContainText("코스피");

  const bottomBar = pane.getByRole("tablist", { name: "순위 하단 메뉴" });

  await bottomBar.getByRole("tab", { name: "상승", exact: true }).click();
  await expect(pane.locator(".phone-stock-row").first().locator(".phone-stock-row-sub")).toContainText("전일대비");
  await expectNoHorizontalScroll(page);

  await bottomBar.getByRole("tab", { name: "프로그램", exact: true }).click();
  await expect(filterTrigger).toContainText("코스피 · 순매수");
  await expect(pane.locator(".phone-stock-row").first().locator(".phone-stock-row-sub")).toContainText("순매수");
  await filterTrigger.click();
  await page.getByRole("menu", { name: "순위 조건" }).getByRole("menuitemradio", { name: "순매도", exact: true }).click();
  await expect(filterTrigger).toContainText("코스피 · 순매도");
  await expect(pane.locator(".phone-stock-row").first().locator(".phone-stock-row-sub")).toContainText("순매도");
  await expectNoHorizontalScroll(page);

  await bottomBar.getByRole("tab", { name: "하락", exact: true }).click();
  await expect(pane).toContainText("미리 만든 조건만 볼 수 있습니다");

  expect(scenario.live.messages.some((m) => m.type === "subscribe_whales")).toBe(false);
  await bottomBar.getByRole("tab", { name: "고래", exact: true }).click();
  await expect(filterTrigger).toHaveCount(0);
  await expect.poll(() => scenario.live.messages.some((m) => m.type === "subscribe_whales")).toBe(true);
  scenario.live.emit({
    type: "whale_snapshot",
    events: [
      {
        id: 1,
        at: Math.floor(scenario.now / 1000) - 5,
        symbol: "005930",
        side: "buy",
        price: 78_300,
        quantity: 3_000,
        amountWon: 234_900_000,
      },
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
  await expect(pane.locator(".phone-stock-row").first()).toContainText("삼성전자");
  await expect(pane.locator(".phone-stock-row").first().locator(".phone-stock-row-sub")).toContainText("순매수");

  const text = await pane.innerText();
  expect(text).not.toMatch(/키움|한투|한국투자|점검|장애/);
  expect(requests.map((r) => r.ranking.kind)).toEqual([
    "tradeAmount",
    "tradeAmount",
    "gainers",
    "program",
    "program",
    "losers",
  ]);
  const lastProgram = requests[4]!.ranking;
  expect(lastProgram.kind === "program" ? lastProgram.direction : null).toBe("netSell");
});

test("순위 시세 구독 수가 24 이하로 제한되고 화면을 떠나면 0으로 끊긴다", async ({ page, scenario }) => {
  serveRankings(scenario);

  await page.goto("/?screen=rank");
  const screen = page.locator("[data-phone-screen='rank']");
  await expect(screen.locator(".phone-stock-row")).toHaveCount(24);

  const renderedCount = Number(await screen.getAttribute("data-rank-rendered-rows"));
  const leaseCount = Number(await screen.getAttribute("data-rank-quote-leases"));
  expect(renderedCount).toBe(24);
  expect(leaseCount).toBeLessThanOrEqual(renderedCount);
  expect(leaseCount).toBeLessThanOrEqual(24);

  await expect
    .poll(() => {
      const watchFrames = scenario.live.messages.filter((m) => m.type === "watch");
      return watchFrames[watchFrames.length - 1]?.symbols.length ?? 0;
    })
    .toBe(24);

  await openPhoneMenuItem(page, "홈");
  await expect(page).toHaveURL(/screen=home/);

  await expect
    .poll(() => {
      const watchFrames = scenario.live.messages.filter((m) => m.type === "watch");
      return watchFrames[watchFrames.length - 1]?.symbols.length ?? -1;
    })
    .toBe(0);
});

test("순위 줄을 누르면 종목 화면이 열리고 상장 밖 종목은 토스트로 알린다", async ({ page, scenario }) => {
  serveRankings(scenario, {
    rows: () => [
      {
        rank: 1,
        code: "005930",
        name: "삼성전자",
        listed: true,
        price: 78_300,
        changeRate: 1.5,
        figures: { kind: "tradeAmount", tradeAmount: 980_000_000_000, volume: 10_000_000, placesGained: 1 },
      },
      {
        rank: 2,
        code: UNLISTED_CODE,
        name: "상장 밖 종목",
        listed: false,
        price: 10_000,
        changeRate: 0.5,
        figures: { kind: "tradeAmount", tradeAmount: 100_000_000_000, volume: 1_000_000, placesGained: 0 },
      },
    ],
  });

  await page.goto("/?screen=rank");
  const pane = page.locator("[data-phone-pane='rank']");
  await expect(pane.locator(".phone-stock-row")).toHaveCount(2);

  await pane.locator(`[data-rank-symbol='${UNLISTED_CODE}']`).click();
  await expect(page.getByText("차트로 열 수 없는 종목입니다")).toBeVisible();
  await expect(page).toHaveURL(/screen=rank/);

  await pane.locator("[data-rank-symbol='005930']").click();
  await expect(page).toHaveURL(/screen=stock/);
  await expect(page).toHaveURL(/code=005930/);
});

test("순위 화면은 360·390 폭과 다크·화이트 4조합에서 가로 넘침이 없고 터치 대상 44px 이상이다", async ({
  page,
  scenario,
}) => {
  serveRankings(scenario);
  await page.goto("/?screen=rank");
  await expect(page.locator("[data-phone-pane='rank'] .phone-stock-row").first()).toBeVisible();

  for (const { width, theme } of AC10_COMBOS) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
    }, theme);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  }
});

test.describe("가로 844x390", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 화면에서도 순위 화면이 가로 넘침 없이 보인다", async ({ page, scenario }) => {
    serveRankings(scenario);
    await page.goto("/?screen=rank");
    const pane = page.locator("[data-phone-pane='rank']");
    await expect(pane).toBeVisible();
    await expect(pane.locator(".phone-stock-row").first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});
