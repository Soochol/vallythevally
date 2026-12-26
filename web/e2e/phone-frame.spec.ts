import type { CDPSession, Page } from "@playwright/test";
import { serveBacktest } from "./fixtures/backtest-data";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { serveRankings } from "./fixtures/ranking-data";
import { RequestsFixture } from "./fixtures/requests";
import { expect, fixedWait, pollSaved, type Scenario, test } from "./harness";
import {
  emulateSafeArea,
  expectNoHorizontalScroll,
  expectSafeAreaRespected,
  expectTouchTargets,
  openPhonePlace,
  PHONE,
  PHONE_TAB_LABELS,
  phoneChoice,
  phoneTab,
  type PhoneTabLabel,
  phoneView,
} from "./phone";

interface Screen {
  readonly address: string;
  readonly tab: PhoneTabLabel;
  readonly view?: string;
  readonly choice?: readonly ["수급 보기", string];
  readonly pane: string;
}

const MARKET_SCREENS: readonly Screen[] = [
  { address: "/?screen=home", tab: "시장", view: "오늘", pane: "home" },
  { address: "/heatmap", tab: "시장", view: "히트맵", pane: "page-heatmap" },
  { address: "/market?view=flow", tab: "시장", view: "수급", pane: "flow" },
  { address: "/market?view=rotation", tab: "시장", view: "업종", pane: "page-market" },
  { address: "/market?view=breadth", tab: "시장", view: "등락", pane: "page-market" },
  { address: "/etf", tab: "시장", view: "ETF", pane: "page-etf" },
];

const LOOKUP_SCREENS: readonly Screen[] = [
  { address: "/?screen=watch", tab: "관심", pane: "watch" },
  { address: "/?screen=find", tab: "찾기", view: "종목 찾기", pane: "find" },
  { address: "/?screen=find&section=screener", tab: "찾기", view: "스크리너", pane: "find" },
  { address: "/?screen=rank", tab: "순위", view: "거래대금", pane: "rank" },
  { address: "/?screen=me", tab: "내 것", pane: "me" },
  { address: "/?screen=me&section=settings", tab: "내 것", pane: "me" },
];

const MINE_SCREENS: readonly Screen[] = [
  { address: "/journal", tab: "내 것", pane: "page-journal" },
  { address: "/backtest", tab: "내 것", pane: "page-backtest" },
  { address: "/?screen=chat", tab: "내 것", pane: "chat" },
  { address: "/board", tab: "내 것", pane: "page-board" },
  { address: "/requests", tab: "내 것", pane: "page-requests" },
  { address: "/ops", tab: "내 것", pane: "page-ops" },
];

const TAB_PANE: Readonly<Record<PhoneTabLabel, RegExp>> = {
  시장: /^(home|page-heatmap|flow|page-market|page-etf)$/,
  관심: /^watch$/,
  찾기: /^find$/,
  순위: /^rank$/,
  "내 것": /^me$/,
};

function seed(scenario: Scenario): void {
  serveRankings(scenario);
  serveBacktest(scenario);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  new RequestsFixture(scenario);
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "035420"] } : list)),
  });
}

async function expectPlace(page: Page, screen: Screen): Promise<void> {
  await expect(page.locator(`[data-phone-pane='${screen.pane}']`)).toBeVisible();
  await expect(page.getByTestId("phone-tab-bar").getByRole("button")).toHaveText([...PHONE_TAB_LABELS]);
  await expect(page.getByTestId("phone-tab-bar").locator("[aria-current='page']")).toHaveText([screen.tab]);
  if (screen.view !== undefined) await expect(phoneView(page, screen.view)).toHaveAttribute("aria-selected", "true");
  if (screen.choice !== undefined) {
    const [group, item] = screen.choice;
    await expect(phoneChoice(page, group).getByRole("radio", { name: item, exact: true })).toHaveAttribute("aria-checked", "true");
  }
  await expect(page.getByRole("button", { name: "메뉴", exact: true })).toHaveCount(0);
}

test.use(PHONE);

for (const [name, screens] of [["시장 여섯 보기", MARKET_SCREENS], ["관심·찾기·순위·내 것", LOOKUP_SCREENS], ["내 것의 하위 화면", MINE_SCREENS]] as const) {
  test(`${name}에는 ☰가 없고 하단 다섯 칸이 같은 순서로 있으며 한 번 눌러 그 칸으로 간다`, async ({ page, scenario }) => {
    seed(scenario);
    for (const [index, screen] of screens.entries()) {
      await page.goto(screen.address);
      await expectPlace(page, screen);
      const others = PHONE_TAB_LABELS.filter((label) => label !== screen.tab);
      const next = others[index % others.length]!;
      await phoneTab(page, next).click();
      await expect(phoneTab(page, next)).toHaveAttribute("aria-current", "page");
      await expect.poll(() => page.locator("[data-phone-pane]:visible").first().getAttribute("data-phone-pane")).toMatch(TAB_PANE[next]);
    }
  });
}

test("종목 화면과 로그인 전 첫 화면에는 하단 다섯 칸과 이름 줄이 없다", async ({ page, scenario }) => {
  for (const address of ["/?screen=stock&code=005930", "/?screen=chart&code=005930", "/?symbol=005930", "/chart"]) {
    await page.goto(address);
    await expect(page.locator("[data-phone-pane='stock']")).toBeVisible();
    await expect(page.getByRole("tablist", { name: "종목 하단 메뉴" })).toBeVisible();
    await expect(page.getByTestId("phone-tab-bar")).toBeHidden();
    await expect(page.getByTestId("phone-view-row")).toBeHidden();
  }
  scenario.publicMode.enable(null);
  await page.goto("/");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(page.getByTestId("phone-tab-bar")).toHaveCount(0);
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);
});

const OLD_ADDRESSES: readonly (readonly [string, readonly Screen[]])[] = [
  [
    "시장 주소",
    [
      { address: "/", tab: "시장", view: "오늘", pane: "home" },
      { address: "/?tab=home", tab: "시장", view: "오늘", pane: "home" },
      { address: "/market?section=flow", tab: "시장", view: "수급", pane: "flow" },
      { address: "/market?section=rotation", tab: "시장", view: "업종", pane: "page-market" },
      { address: "/market?view=disclosures", tab: "시장", view: "등락", pane: "page-market" },
      { address: "/heatmap?view=list", tab: "시장", view: "히트맵", pane: "page-heatmap" },
      { address: "/etf?code=444200", tab: "시장", view: "ETF", pane: "page-etf" },
    ],
  ],
  [
    "옛 수급 주소",
    [
      { address: "/?screen=flow", tab: "시장", view: "수급", choice: ["수급 보기", "고래"], pane: "flow" },
      { address: "/?screen=flow&section=whale", tab: "시장", view: "수급", choice: ["수급 보기", "고래"], pane: "flow" },
      { address: "/?screen=flow&section=program", tab: "시장", view: "수급", choice: ["수급 보기", "프로그램"], pane: "flow" },
      { address: "/?screen=flow&section=investors", tab: "시장", view: "수급", choice: ["수급 보기", "투자자"], pane: "flow" },
    ],
  ],
  [
    "관심·순위 주소",
    [
      { address: "/?tab=watch", tab: "관심", pane: "watch" },
      { address: "/?screen=watch&section=table", tab: "관심", pane: "watch" },
      { address: "/?screen=explore", tab: "순위", view: "거래대금", pane: "rank" },
      { address: "/?tab=explore", tab: "순위", view: "거래대금", pane: "rank" },
      { address: "/?screen=explore&section=gainers", tab: "순위", view: "상승", pane: "rank" },
      { address: "/?screen=rank&section=whale", tab: "순위", view: "고래", pane: "rank" },
    ],
  ],
  ["내 것 주소", [...MINE_SCREENS, { address: "/journal/analytics", tab: "내 것", pane: "page-journal" }]],
];

for (const [name, screens] of OLD_ADDRESSES) {
  test(`${name}는 대응하는 새 자리로 열린다`, async ({ page, scenario }) => {
    seed(scenario);
    for (const screen of screens) {
      await page.goto(screen.address);
      await expectPlace(page, screen);
    }
  });
}

interface Finger {
  move(x: number, y: number): Promise<void>;
  lift(): Promise<void>;
}

async function touch(page: Page, x: number, y: number): Promise<Finger> {
  const session: CDPSession = await page.context().newCDPSession(page);
  let from = { x, y };
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  return {
    async move(toX, toY) {
      const steps = 8;
      for (let step = 1; step <= steps; step += 1) {
        await session.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: from.x + ((toX - from.x) * step) / steps, y: from.y + ((toY - from.y) * step) / steps }],
        });
      }
      from = { x: toX, y: toY };
    },
    async lift() {
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    },
  };
}

async function swipe(page: Page, from: readonly [number, number], to: readonly [number, number]): Promise<void> {
  const finger = await touch(page, ...from);
  await finger.move(...to);
  await finger.lift();
}

const pagerPage = (page: Page, tab: "market" | "rank", view: string) =>
  page.locator(`[data-phone-tab-pane='${tab}'] .phone-pager-page[data-phone-view='${view}']`);

const offsetOf = (element: Element) => new DOMMatrix(getComputedStyle(element).transform).m41;
const colorOf = (element: Element) => getComputedStyle(element).color;

test("순위 본문은 손가락을 따라 움직이고 이름 줄 표시가 함께 가며 조금만 끌면 제자리로 돌아온다", async ({ page, scenario }) => {
  serveRankings(scenario);
  await page.goto("/?screen=rank&section=tradeAmount");
  const current = pagerPage(page, "rank", "tradeAmount");
  const next = pagerPage(page, "rank", "gainers");
  await expect(current.locator(".phone-rank-row").first()).toBeVisible();
  const following = phoneView(page, "상승");
  const resting = await following.evaluate(colorOf);
  expect(await phoneView(page, "거래대금").evaluate(colorOf)).not.toBe(resting);

  const finger = await touch(page, 320, 420);
  await finger.move(260, 420);
  await expect.poll(() => current.evaluate(offsetOf)).toBeLessThan(-40);
  await expect(next).toBeVisible();
  expect((await next.boundingBox())!.x).toBeLessThan(PHONE.viewport.width);
  await expect.poll(() => following.evaluate(colorOf)).not.toBe(resting);
  await fixedWait(page, 150, "손가락을 멈춘 뒤 떼어야 속도가 아니라 끈 거리로 판정한다");
  await finger.lift();

  await expect.poll(() => current.evaluate(offsetOf)).toBe(0);
  await expect(next).toBeHidden();
  await expect(page).toHaveURL(/section=tradeAmount/);
  await expect.poll(() => following.evaluate(colorOf)).toBe(resting);

  await swipe(page, [340, 420], [60, 424]);
  await expect(page).toHaveURL(/section=gainers/);
  await expect(phoneView(page, "상승")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => next.evaluate(offsetOf)).toBe(0);
  await expect(current).toBeHidden();

  await swipe(page, [60, 420], [340, 416]);
  await expect(page).toHaveURL(/section=tradeAmount/);
});

test("관심 본문을 옆으로 밀어도 목록은 바뀌지 않는다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: ["반도체", "2차전지"].map((name, index) => ({
      id: `list-${index}`,
      name,
      symbols: ["005930"],
      groups: [{ id: `group-${index}`, name: "", symbols: ["005930"] }],
    })),
  });
  await page.goto("/?screen=watch");
  await expect(page.locator("li[data-code='005930']")).toBeVisible();

  await swipe(page, [340, 600], [40, 604]);
  await swipe(page, [40, 600], [340, 604]);
  await fixedWait(page, 300, "넘김 전환 260ms가 지나도 목록이 그대로인지 본다");
  await expect(phoneView(page, "반도체")).toHaveAttribute("aria-selected", "true");
});

test("세로로 먼저 움직인 손가락과 첫 보기의 바깥쪽 밀기는 보기를 넘기지 않는다", async ({ page, scenario }) => {
  serveRankings(scenario);
  await page.goto("/?screen=rank&section=tradeAmount");
  const current = pagerPage(page, "rank", "tradeAmount");
  await expect(current.locator(".phone-rank-row").first()).toBeVisible();

  const vertical = await touch(page, 300, 600);
  await vertical.move(280, 420);
  await vertical.move(60, 400);
  expect(await current.evaluate(offsetOf)).toBe(0);
  await vertical.lift();
  await expect(page).toHaveURL(/section=tradeAmount/);

  const edge = await touch(page, 60, 420);
  await edge.move(340, 420);
  await expect.poll(() => current.evaluate(offsetOf)).toBeGreaterThan(0);
  expect(await current.evaluate(offsetOf)).toBeLessThan(120);
  await edge.lift();
  await expect.poll(() => current.evaluate(offsetOf)).toBe(0);
  await expect(page).toHaveURL(/section=tradeAmount/);
});

async function expectNotPaging(
  page: Page,
  current: ReturnType<typeof pagerPage>,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> {
  const finger = await touch(page, ...from);
  await finger.move(...to);
  expect(await current.evaluate(offsetOf)).toBe(0);
  await finger.lift();
}

test("옆으로 스크롤하는 칸 고르기와 그래프 위에서 민 손가락은 보기를 넘기지 않는다", async ({ page }) => {
  await page.goto("/market?view=flow");
  const flow = pagerPage(page, "market", "flow");
  const plot = flow.locator(".mk-lines-pointer").first();
  await expect(plot).toBeVisible();
  const plotBox = (await plot.boundingBox())!;
  const plotY = plotBox.y + plotBox.height / 2;
  await expectNotPaging(page, flow, [plotBox.x + plotBox.width - 10, plotY], [plotBox.x + 10, plotY]);

  const pills = flow.locator(".phone-mk-pills").first();
  await pills.scrollIntoViewIfNeeded();
  const pillsBox = (await pills.boundingBox())!;
  const pillsY = pillsBox.y + pillsBox.height / 2;
  expect(await pills.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await expectNotPaging(page, flow, [pillsBox.x + pillsBox.width - 10, pillsY], [pillsBox.x + 20, pillsY]);
  await expect.poll(() => pills.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await expect(page).toHaveURL(/view=flow/);
  await expect(phoneView(page, "수급")).toHaveAttribute("aria-selected", "true");

  const chooser = phoneChoice(page, "수급 보기");
  await chooser.scrollIntoViewIfNeeded();
  const chooserBox = (await chooser.boundingBox())!;
  const chooserY = chooserBox.y + chooserBox.height / 2;
  await swipe(page, [chooserBox.x + chooserBox.width - 10, chooserY], [chooserBox.x + 10, chooserY]);
  await expect(page).toHaveURL(/view=rotation/);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`동작 줄이기 ${reducedMotion === "reduce" ? "설정에서는 움직임 없이 바로 바뀐다" : "설정이 없으면 260ms로 미끄러진다"}`, async ({ page, scenario }) => {
    serveRankings(scenario);
    await page.emulateMedia({ reducedMotion });
    await page.addInitScript(() => {
      const durations: unknown[] = [];
      Object.assign(window, { pagerDurations: durations });
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        if (this.classList.contains("phone-pager-page")) durations.push(typeof options === "number" ? options : options?.duration);
        return animate.call(this, keyframes, options);
      };
    });
    await page.goto("/?screen=rank&section=tradeAmount");
    await expect(pagerPage(page, "rank", "tradeAmount").locator(".phone-rank-row").first()).toBeVisible();

    await swipe(page, [340, 420], [60, 420]);
    await expect(page).toHaveURL(/section=gainers/);
    await expect(pagerPage(page, "rank", "tradeAmount")).toBeHidden();

    const durations = await page.evaluate(() => (window as unknown as { pagerDurations: number[] }).pagerDurations);
    expect(durations).toEqual(reducedMotion === "reduce" ? [] : [260, 260]);
  });
}

function activeWhaleSubs(scenario: Scenario): number {
  return scenario.live.messages.reduce((count, message) => {
    if (message.type === "subscribe_whales") return count + 1;
    if (message.type === "unsubscribe_whales") return Math.max(0, count - 1);
    return count;
  }, 0);
}

test("보이지 않는 보기와 다른 칸은 고래 실시간 구독을 끊는다", async ({ page, scenario }) => {
  serveRankings(scenario);
  await page.goto("/?screen=rank&section=whale");
  await pollSaved(() => activeWhaleSubs(scenario)).toBe(1);

  await phoneView(page, "프로그램").click();
  await pollSaved(() => activeWhaleSubs(scenario)).toBe(0);
  await phoneView(page, "고래").click();
  await pollSaved(() => activeWhaleSubs(scenario)).toBe(1);
  await phoneTab(page, "관심").click();
  await pollSaved(() => activeWhaleSubs(scenario)).toBe(0);

  await openPhonePlace(page, "수급");
  await phoneChoice(page, "수급 보기").getByRole("radio", { name: "고래", exact: true }).click();
  await pollSaved(() => activeWhaleSubs(scenario)).toBe(1);
  await phoneView(page, "업종").click();
  await pollSaved(() => activeWhaleSubs(scenario)).toBe(0);
});

test("방문한 시장·순위 보기는 다른 칸으로 가면 주기 조회를 멈춘다", async ({ page, scenario }) => {
  serveRankings(scenario);
  await page.clock.install({ time: scenario.now });
  const polled: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/rankings") || pathname.startsWith("/api/market-overview")) polled.push(pathname);
  });

  await page.goto("/?screen=rank&section=tradeAmount");
  await expect(page.locator(".phone-rank-row").first()).toBeVisible();
  const whileRanking = polled.length;
  await page.clock.fastForward("03:00");
  await expect.poll(() => polled.length).toBeGreaterThan(whileRanking);

  await openPhonePlace(page, "업종");
  await expect(page.getByTestId("phone-market-rotation")).toBeVisible();
  await phoneTab(page, "관심").click();
  await expect(page.locator("section[aria-label='관심종목']")).toBeVisible();
  await fixedWait(page, 500, "자리를 뜨기 전에 낸 요청이 모두 나갈 틈");
  const afterLeaving = polled.length;
  await page.clock.fastForward("05:00");
  await fixedWait(page, 500, "가짜 시계가 깨운 타이머가 있다면 요청을 낼 틈");
  expect(polled.slice(afterLeaving)).toEqual([]);
});

const WIDTHS = [360, 390] as const;
const THEMES = ["dark", "light"] as const;

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    for (const [name, screens] of [["시장", MARKET_SCREENS], ["관심·찾기·순위·내 것", LOOKUP_SCREENS]] as const) {
      test(`${width}px ${theme} ${name} 화면은 가로로 넘치지 않고 누르는 자리가 44px 이상이다`, async ({ page, scenario }) => {
        seed(scenario);
        await page.setViewportSize({ width, height: 844 });
        for (const screen of screens) {
          await page.goto(screen.address);
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          await expectPlace(page, screen);
          await expectNoHorizontalScroll(page);
          await expectTouchTargets(page, { allow: [".hm-tile", ".phone-mk-hist-btn"] });
        }
      });
    }
  }
}

test("머리·이름 줄·하단 다섯 칸과 찾기의 입력 자리는 안전 영역에 가려지지 않는다", async ({ page, scenario }) => {
  seed(scenario);
  for (const screen of [MARKET_SCREENS[0]!, LOOKUP_SCREENS[1]!, LOOKUP_SCREENS[3]!, LOOKUP_SCREENS[4]!]) {
    await page.goto(screen.address);
    await emulateSafeArea(page);
    await expectPlace(page, screen);
    await expectSafeAreaRespected(page, page.getByTestId("phone-site-header"));
    await expectSafeAreaRespected(page, page.getByTestId("phone-tab-bar"));
    if (screen.view !== undefined) await expectSafeAreaRespected(page, page.getByTestId("phone-view-row"));
    if (screen.pane === "find") await expectSafeAreaRespected(page, page.getByRole("combobox", { name: "종목 검색" }));
  }
});
