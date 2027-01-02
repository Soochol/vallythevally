import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { expect, pollSaved, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTextSizes, expectTouchTargets, PHONE, openPhonePlace, openPhoneWatchView, phoneView } from "./phone";

test.use(PHONE);

const AC10_COMBOS = [
  { width: 360, theme: "dark" },
  { width: 360, theme: "light" },
  { width: 390, theme: "dark" },
  { width: 390, theme: "light" },
] as const;

function makeQuote(symbol: string, price: number, changeRate: number, tradedMillionWon = 5_000): Quote {
  const change = Math.round((price * changeRate) / 100);
  const open = Math.max(100, price - Math.round(change / 2));
  const high = Math.max(price, open) + Math.max(100, Math.round(price * 0.008));
  const low = Math.max(100, Math.min(price, open) - Math.max(100, Math.round(price * 0.006)));
  return {
    symbol,
    price,
    change,
    changeRate,
    open,
    high,
    low,
    volume: 120_000,
    tradedMillionWon,
    t: 1_794_186_000,
    source: "realtime",
    venue: "combined",
  };
}

function seedWatchlist(scenario: Scenario, symbols: string[], groups: WatchGroup[] = []) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols, groups } : list)),
  });
}

function stubSyntheticSymbols(scenario: Scenario, codes: readonly string[]) {
  const codeSet = new Set(codes);
  scenario.on(
    (url) => url.pathname.startsWith("/api/symbols/") && codeSet.has(url.pathname.split("/").pop() ?? ""),
    (request) => {
      const code = new URL(request.url()).pathname.split("/").pop()!;
      return { body: { code, name: `종목${code}`, kind: "common", market: "kospi", nxtEnabled: false } };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      return {
        body: requested.map((code, index) => makeQuote(code, 20_000 + index * 100, ((index % 7) - 3) * 0.8, 3_000 + index * 100)),
      };
    },
  );
}

async function openWatchTab(page: Page): Promise<Locator> {
  await page.goto("/?screen=watch");
  const section = page.locator("section[aria-label='관심종목']");
  await expect(section).toBeVisible();
  return section;
}

test("관심종목 표 하나에 개수 한 줄·종목·현재가·등락률·거래대금이 먼저 보이고 열 머리로 정렬한다", async ({
  page,
  scenario,
}) => {
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({
      body: [
        makeQuote("005930", 72_000, 1.85, 12_000),
        makeQuote("000660", 214_500, -1.25, 18_000),
        makeQuote("035420", 198_000, 0.45, 7_500),
      ],
    }),
  );

  const watch = await openWatchTab(page);
  const table = watch.getByRole("table", { name: "관심종목 시세 표" });
  const firstRow = watch.locator('tr[data-code="005930"]');
  await expect(firstRow).toContainText("삼성전자");
  await expect(watch.getByTestId("phone-rate-tally")).toHaveText("3종목 오름 2 내림 1 보합 0");
  await expect(watch.locator("svg.phone-spark, [data-horizontal-candle], .symbol-mark")).toHaveCount(0);
  await expect(table.getByRole("columnheader")).toHaveText(["종목", "현재가", "등락률", "거래대금", "고래", "프로그램", "거래량"]);
  await expect(table.locator("th[data-col='tradedValue']")).toBeInViewport({ ratio: 1 });
  expect(Math.round((await firstRow.boundingBox())!.height)).toBe(44);

  await table.getByRole("button", { name: "등락률", exact: true }).click();
  await expect(table.locator("thead th[data-col='changeRate']")).toHaveAttribute("aria-sort", "descending");
  await expect(table.locator("tbody tr").first()).toContainText("삼성전자");
  await table.getByRole("button", { name: "등락률", exact: true }).click();
  await expect(table.locator("tbody tr").first()).toContainText("SK하이닉스");

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectTextSizes(page);

  await firstRow.locator("td[data-col='price']").click();
  await expect(page).toHaveURL(/screen=stock&code=005930/);
});

test("담은 종목이 구독 상한과 60을 넘어도 개수는 모두를 세고 값이 없는 종목은 따로 적는다", async ({ page, scenario }) => {
  const codes = Array.from({ length: 100 }, (_, i) => String(920_000 + i));
  stubSyntheticSymbols(scenario, codes);
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      return { body: requested.filter((code) => code !== codes[99]).map((code) => makeQuote(code, 10_000, Number(code) % 2 === 0 ? 1 : -1)) };
    },
  );
  seedWatchlist(scenario, codes);

  const watch = await openWatchTab(page);
  await expect(watch.getByTestId("phone-rate-tally")).toHaveText("100종목 오름 50 내림 49 보합 0 값 없음 1");
});

for (const saved of ["table", "map"]) {
  test(`저장된 예전 보기 ${saved}와 그 주소로 들어와도 표가 열린다`, async ({ page, scenario }) => {
    await page.addInitScript((tab) => {
      localStorage.setItem("vally.phone.state", JSON.stringify({ watchTab: tab }));
    }, saved);
    seedWatchlist(scenario, ["005930"]);
    await page.goto(`/?screen=watch&section=${saved}`);
    const watch = page.locator("section[aria-label='관심종목']");
    await expect(watch).toHaveAttribute("data-watch-view", "list");
    await expect(watch.getByRole("table", { name: "관심종목 시세 표" })).toContainText("삼성전자");
  });
}

test("다른 화면에 다녀오면 편집은 표로 돌아온다", async ({ page, scenario }) => {
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  const watch = await openWatchTab(page);

  await openPhoneWatchView(page, "목록 편집");
  await expect(page.getByRole("button", { name: "편집 끝내기", exact: true })).toBeVisible();
  await openPhonePlace(page, "오늘");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await openPhonePlace(page, "관심종목");
  await expect(watch).toHaveAttribute("data-watch-view", "list");
  await expect(page.getByRole("button", { name: "편집 끝내기", exact: true })).toHaveCount(0);
});

test("메모 줄 평균 등락률(접기·선 없음), 행 탭 종목 허브 이동이 동작한다", async ({ page, scenario }) => {
  seedWatchlist(
    scenario,
    ["005930", "000660", "035420"],
    [
      { id: "g-semi", name: "반도체", symbols: ["005930", "000660"] },
      { id: "g-net", name: "플랫폼", symbols: ["035420"] },
    ],
  );
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({
      body: [
        makeQuote("005930", 72_000, 2.0, 10_000),
        makeQuote("000660", 210_000, 1.0, 9_000),
        makeQuote("035420", 190_000, -1.5, 5_000),
      ],
    }),
  );

  const watch = await openWatchTab(page);
  const semiMemo = watch.getByRole("button", { name: "메모 반도체", exact: true });
  await expect(semiMemo).toBeVisible();
  await expect(semiMemo.locator("xpath=..")).toContainText("+1.50%");
  await expect(watch.locator(".watch-memo-fold, .watch-memo-line")).toHaveCount(0);
  await expect(watch.getByRole("button", { name: /(접기|펴기)/ })).toHaveCount(0);

  const samsungRow = watch.locator('tr[data-code="005930"]');
  await expect(samsungRow).toBeVisible();
  await samsungRow.locator("[data-main]").click();
  await expect(page).toHaveURL(/screen=stock&code=005930/);
});

test("종목 줄을 길게 누르면 종목을 열지 않고 메뉴가 떠 위에 메모를 넣는다", async ({ page, scenario }) => {
  seedWatchlist(scenario, ["005930", "000660"], [{ id: "g", name: "", symbols: ["005930", "000660"] }]);
  const watch = await openWatchTab(page);
  const main = watch.locator('tr[data-code="000660"] [data-main]');
  await expect(main).toContainText("SK하이닉스");
  const box = (await main.boundingBox())!;
  const touch = { pointerId: 1, pointerType: "touch", button: 0, clientX: box.x + 80, clientY: box.y + box.height / 2, bubbles: true };
  await main.dispatchEvent("pointerdown", touch);
  await expect(watch.locator('tr[data-code="000660"]')).toHaveAttribute("data-dragging", "true");
  await main.dispatchEvent("pointerup", touch);
  await main.dispatchEvent("click", { clientX: touch.clientX, clientY: touch.clientY });
  const rowMenu = page.getByRole("menu", { name: "SK하이닉스 행 동작" });
  await expect(rowMenu).toBeVisible();
  await expect(page).not.toHaveURL(/screen=stock/);

  await rowMenu.getByRole("menuitem", { name: "위에 메모 추가" }).click();
  const input = page.getByRole("textbox", { name: "메모 글자" });
  await input.fill("관찰");
  await input.press("Enter");
  await expect(watch.getByRole("button", { name: "메모 관찰", exact: true })).toBeVisible();
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.groups.map((group) => [group.name, group.symbols])).toEqual([["", ["005930"]], ["관찰", ["000660"]]]);
});

test("200종목 목록에서 DOM 행 30 이하와 보이는 줄 시세 구독 24 이하를 지키고 탭 이탈 시 0으로 끊는다", async ({ page, scenario }) => {
  const codes = Array.from({ length: 200 }, (_, i) => String(910_000 + i));
  stubSyntheticSymbols(scenario, codes);
  seedWatchlist(scenario, codes);

  const watch = await openWatchTab(page);
  await expect(watch.locator("tr[data-code]").first()).toBeVisible();

  const initialDomCount = await watch.locator("tr[data-code]").count();
  expect(initialDomCount).toBeGreaterThan(0);
  expect(initialDomCount).toBeLessThanOrEqual(30);
  const totalDomNodes = await page.evaluate(() => document.body.querySelectorAll("*").length);
  expect(totalDomNodes).toBeLessThanOrEqual(1500);

  const latestWatch = () =>
    scenario.live.messages.filter((message) => message.type === "watch").at(-1)?.symbols ?? null;

  await pollSaved(() => latestWatch()?.length ?? 0).toBeGreaterThan(0);
  const initialLeased = latestWatch()!;
  expect(initialLeased.length).toBeLessThanOrEqual(24);
  expect(initialLeased.length).toBeLessThanOrEqual(initialDomCount);

  await watch.locator(".phone-watch-scroll").evaluate((el) => {
    el.scrollTop = 44 * 100;
  });
  await expect
    .poll(async () => watch.locator("tr[data-code]").first().getAttribute("data-code"))
    .not.toBe(codes[0]);

  const scrolledDomCount = await watch.locator("tr[data-code]").count();
  expect(scrolledDomCount).toBeGreaterThan(0);
  expect(scrolledDomCount).toBeLessThanOrEqual(30);

  await pollSaved(() => latestWatch()?.includes(codes[100]!) ?? false).toBe(true);
  const scrolledLeased = latestWatch()!;
  expect(scrolledLeased.length).toBeLessThanOrEqual(24);
  expect(scrolledLeased.length).toBeLessThanOrEqual(scrolledDomCount);

  test.info().annotations.push({
    type: "perf-metrics",
    description: JSON.stringify({
      initialDomCount,
      initialLeasedCount: initialLeased.length,
      scrolledDomCount,
      scrolledLeasedCount: scrolledLeased.length,
      totalDomNodes,
    }),
  });

  await openPhonePlace(page, "오늘");
  await pollSaved(() => latestWatch()).toEqual([]);

  await openPhonePlace(page, "관심종목");
  await pollSaved(() => latestWatch()?.length ?? 0).toBeGreaterThan(0);
  expect(latestWatch()!.length).toBeLessThanOrEqual(24);
});

test("화면이 숨겨진 뒤 5초가 지나면 관심종목 시세 구독이 0이 되고 복귀하면 다시 잡는다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  const watch = await openWatchTab(page);
  await expect(watch.locator('tr[data-code="005930"]')).toBeVisible();

  const latestWatch = () =>
    scenario.live.messages.filter((message) => message.type === "watch").at(-1)?.symbols ?? null;

  await pollSaved(() => latestWatch()?.length ?? 0).toBe(3);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(5_100);
  await pollSaved(() => latestWatch()).toEqual([]);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pollSaved(() => latestWatch()?.length ?? 0).toBe(3);
});

test("휴대폰 관심종목 이름 줄의 목록 이름을 누르면 해당 목록 종목만 보인다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "semi", name: "반도체", symbols: ["005930", "000660"], groups: [{ id: "g1", name: "", symbols: ["005930", "000660"] }] },
      { id: "battery", name: "2차전지", symbols: ["086520", "035420"], groups: [{ id: "g2", name: "", symbols: ["086520", "035420"] }] },
    ],
  });

  const watch = await openWatchTab(page);
  await expect(phoneView(page, "반도체")).toHaveAttribute("aria-selected", "true");
  await expect(watch.locator('tr[data-code="005930"]')).toBeVisible();
  await expect(watch.locator('tr[data-code="000660"]')).toBeVisible();
  await expect(watch.locator('tr[data-code="086520"]')).toHaveCount(0);

  await phoneView(page, "2차전지").click();
  await expect(phoneView(page, "2차전지")).toHaveAttribute("aria-selected", "true");
  await expect(watch.locator('tr[data-code="086520"]')).toBeVisible();
  await expect(watch.locator('tr[data-code="035420"]')).toBeVisible();
  await expect(watch.locator('tr[data-code="005930"]')).toHaveCount(0);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("목록이 많으면 이름 줄이 가로로 밀리고 고른 이름이 보이게 온다", async ({ page, scenario }) => {
  const names = ["반도체", "2차전지", "바이오와 헬스케어", "조선과 방위산업", "인터넷과 게임", "자동차 부품"];
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: names.map((name, index) => ({
      id: `list-${index}`,
      name,
      symbols: ["005930"],
      groups: [{ id: `group-${index}`, name: "", symbols: ["005930"] }],
    })),
  });

  await openWatchTab(page);
  const row = page.getByTestId("phone-view-row");
  await expect(row.getByRole("tab")).toHaveText(names);
  expect(await row.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);

  await phoneView(page, "자동차 부품").click();
  await expect(phoneView(page, "자동차 부품")).toHaveAttribute("aria-selected", "true");
  await expect(phoneView(page, "자동차 부품")).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);
});

test("휴대폰 관심종목 행 메뉴에서 다른 목록으로 옮기기·복사 피커를 연다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "semi", name: "반도체", symbols: ["005930", "000660"], groups: [{ id: "g1", name: "", symbols: ["005930", "000660"] }] },
      { id: "battery", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "", symbols: ["086520"] }] },
    ],
  });

  const watch = await openWatchTab(page);
  await expect(watch.locator('tr[data-code="005930"]')).toContainText("삼성전자");
  await openPhoneWatchView(page, "목록 편집");
  await watch.getByRole("button", { name: "삼성전자 행 동작" }).click();
  const rowMenu = page.getByRole("menu", { name: "삼성전자 행 동작" });
  await expect(rowMenu.getByRole("menuitem", { name: /^다른 목록으로 옮기기/ })).toBeVisible();
  await expect(rowMenu.getByRole("menuitem", { name: /^다른 목록에 복사/ })).toBeVisible();
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await mkdir(path.resolve("../target/ux-screens"), { recursive: true });
    await page.screenshot({ path: path.resolve("../target/ux-screens/2229-phone-row-menu.png") });
  }

  await rowMenu.getByRole("menuitem", { name: /^다른 목록으로 옮기기/ }).click();
  const moveMenu = page.getByRole("menu", { name: "삼성전자 다른 목록으로 옮기기" });
  await expect(moveMenu).toContainText("삼성전자 · 옮길 곳");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await page.screenshot({ path: path.resolve("../target/ux-screens/2229-phone-move-picker.png") });
  }

  await moveMenu.getByRole("menuitem", { name: /^2차전지/ }).click();
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => l.symbols)).toEqual([["000660"], ["086520", "005930"]]);
});

test("관심종목 화면은 360·390 폭과 다크·화이트 4조합에서 가로 넘침이 없고 터치 대상 44px 이상이다", async ({
  page,
  scenario,
}) => {
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({
      body: [
        makeQuote("005930", 72_000, 1.85, 12_000),
        makeQuote("000660", 214_500, -1.25, 18_000),
        makeQuote("035420", 198_000, 0.45, 7_500),
      ],
    }),
  );

  const watch = await openWatchTab(page);
  await expect(watch.locator('tr[data-code="005930"]')).toBeVisible();

  for (const { width, theme } of AC10_COMBOS) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
    }, theme);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  }
});
