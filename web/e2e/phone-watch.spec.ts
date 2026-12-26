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

async function dispatchPointerDrag(locator: Locator, dx: number, dy: number, steps = 4): Promise<void> {
  await locator.evaluate((el, { deltaX, deltaY, stepCount }) => {
    const rect = el.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", button: 0, buttons: 1, clientX: startX, clientY: startY }));
    for (let i = 1; i <= stepCount; i++) {
      const ratio = i / stepCount;
      el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", button: 0, buttons: 1, clientX: startX + deltaX * ratio, clientY: startY + deltaY * ratio }));
    }
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", button: 0, buttons: 0, clientX: startX + deltaX, clientY: startY + deltaY }));
  }, { deltaX: dx, deltaY: dy, stepCount: steps });
}

async function openWatchTab(page: Page): Promise<Locator> {
  await page.goto("/?screen=watch");
  const section = page.locator("section[aria-label='관심종목']");
  await expect(section).toBeVisible();
  return section;
}

test("관심종목 네 보기(목록·표·지도·편집), 수평 캔들, 보기 설정(밀도·열)과 등락 그림·첫 줄의 자리를 지킨다", async ({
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
  const firstRow = watch.locator('li[data-code="005930"]');
  await expect(firstRow).toContainText("삼성전자");
  await expect(watch.locator("svg.phone-spark")).toHaveCount(0);
  await expect(firstRow.locator("svg.phone-hcandle")).toHaveCount(1);

  const firstRowBox = (await firstRow.locator(".phone-stock-row").boundingBox())!;
  const pulse = watch.getByTestId("phone-watch-pulse");
  await expect(pulse).toContainText(/종목/);
  expect((await pulse.boundingBox())!.y).toBeLessThanOrEqual(100);
  expect(firstRowBox.y).toBeLessThanOrEqual(PHONE.viewport.height / 2);
  expect(Math.round((await firstRow.boundingBox())!.height)).toBe(52);

  const viewButton = page.getByTestId("phone-watch-view-btn");
  await viewButton.click();
  const viewMenu = page.getByRole("menu", { name: "보기와 편집" });
  await expect(viewMenu.getByRole("menuitemradio")).toHaveText(["목록", "표", "지도"]);
  await expect(viewMenu.getByRole("menuitem")).toHaveText(["목록 편집"]);
  await viewButton.click();
  await expect(viewMenu).toHaveCount(0);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectTextSizes(page);

  await page.getByRole("button", { name: "보기 설정", exact: true }).click();
  const settingsSheet = page.getByTestId("phone-watch-settings-sheet");
  await expect(settingsSheet).toBeVisible();
  const densityGroup = settingsSheet.getByRole("radiogroup", { name: "줄 높이" });
  await densityGroup.getByRole("radio", { name: "여유", exact: true }).click();
  await expect.poll(async () => Math.round((await firstRow.boundingBox())!.height)).toBe(60);
  await densityGroup.getByRole("radio", { name: "촘촘", exact: true }).click();
  await expect.poll(async () => Math.round((await firstRow.boundingBox())!.height)).toBe(44);
  await densityGroup.getByRole("radio", { name: "보통", exact: true }).click();
  await expect.poll(async () => Math.round((await firstRow.boundingBox())!.height)).toBe(52);

  const columnSwitch = settingsSheet.getByRole("switch").first();
  const beforeChecked = await columnSwitch.getAttribute("aria-checked");
  await columnSwitch.click();
  await expect(columnSwitch).toHaveAttribute("aria-checked", beforeChecked === "true" ? "false" : "true");
  await columnSwitch.click();
  await settingsSheet.getByRole("button", { name: "보기 설정 닫기", exact: true }).click();
  await expect(settingsSheet).toHaveCount(0);

  await openPhoneWatchView(page, "표");
  const table = watch.getByRole("table", { name: "관심종목 시세 표" });
  await expect(table).toBeVisible();
  const stickyPos = await table.locator("thead th").first().evaluate((el) => getComputedStyle(el).position);
  expect(stickyPos).toBe("sticky");
  await table.getByRole("button", { name: "등락률", exact: true }).click();
  await expect(table.locator("thead th[data-col='changeRate']")).toHaveAttribute("aria-sort", "descending");
  await expect(table.locator("tbody tr").first()).toContainText("삼성전자");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await openPhoneWatchView(page, "지도");
  const mapCanvas = watch.getByRole("img", { name: "관심종목 지도" });
  await expect(mapCanvas).toBeVisible();
  await expect(mapCanvas).toHaveAttribute("data-tile-count", "3");
  await expectNoHorizontalScroll(page);

  const mapBox = (await mapCanvas.boundingBox())!;
  await page.mouse.click(mapBox.x + 20, mapBox.y + 20);
  await expect(page).toHaveURL(/screen=stock&code=/);
});

test("다른 화면에 다녀오면 표·지도 탭을 복원하고 편집 탭은 목록으로 돌아온다", async ({
  page,
  scenario,
}) => {
  seedWatchlist(scenario, ["005930", "000660", "035420"]);
  const watch = await openWatchTab(page);
  const viewButton = page.getByTestId("phone-watch-view-btn");

  await openPhoneWatchView(page, "표");
  await expect(viewButton).toHaveAccessibleName("보기: 표");
  await openPhonePlace(page, "오늘");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await openPhonePlace(page, "관심종목");
  await expect(viewButton).toHaveAccessibleName("보기: 표");
  await expect(watch.getByRole("table", { name: "관심종목 시세 표" })).toBeVisible();

  await openPhoneWatchView(page, "지도");
  await expect(viewButton).toHaveAccessibleName("보기: 지도");
  await openPhonePlace(page, "오늘");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await openPhonePlace(page, "관심종목");
  await expect(viewButton).toHaveAccessibleName("보기: 지도");
  await expect(watch.getByRole("img", { name: "관심종목 지도" })).toBeVisible();

  await openPhoneWatchView(page, "목록 편집");
  await expect(page.getByRole("button", { name: "편집 끝내기", exact: true })).toBeVisible();
  await openPhonePlace(page, "오늘");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await openPhonePlace(page, "관심종목");
  await expect(viewButton).toHaveAccessibleName("보기: 목록");
  await expect(page.getByRole("button", { name: "편집 끝내기", exact: true })).toHaveCount(0);
});

test("메모 줄 평균 등락률(접기·선 없음), 왼쪽 밀기 빼기, 행 탭 종목 허브 이동이 동작한다", async ({ page, scenario }) => {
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
  await expect(semiMemo.locator("xpath=..")).toContainText("1.50%");
  await expect(watch.locator(".watch-memo-fold, .watch-memo-line")).toHaveCount(0);
  await expect(watch.getByRole("button", { name: /(접기|펴기)/ })).toHaveCount(0);

  const naverRow = watch.locator('li[data-code="035420"]');
  await dispatchPointerDrag(naverRow.locator("[data-swipe-surface]"), -72, 2);
  await naverRow.getByRole("button", { name: "NAVER 빼기", exact: true }).click();
  await expect(naverRow).toHaveCount(0);

  const samsungRow = watch.locator('li[data-code="005930"]');
  await expect(samsungRow).toBeVisible();
  await samsungRow.locator("[data-main]").click();
  await expect(page).toHaveURL(/screen=stock&code=005930/);
});

test("종목 줄을 길게 누르면 종목을 열지 않고 메뉴가 떠 위에 메모를 넣는다", async ({ page, scenario }) => {
  seedWatchlist(scenario, ["005930", "000660"], [{ id: "g", name: "", symbols: ["005930", "000660"] }]);
  const watch = await openWatchTab(page);
  const main = watch.locator('li[data-code="000660"] [data-main]');
  await expect(main).toContainText("SK하이닉스");
  const box = (await main.boundingBox())!;
  const touch = { pointerId: 1, pointerType: "touch", button: 0, clientX: box.x + 80, clientY: box.y + box.height / 2, bubbles: true };
  await main.dispatchEvent("pointerdown", touch);
  await expect(watch.locator('li[data-code="000660"]')).toHaveAttribute("data-dragging", "true");
  await main.dispatchEvent("pointerup", touch);
  await main.dispatchEvent("click", { clientX: touch.clientX, clientY: touch.clientY });
  const rowMenu = page.getByRole("menu", { name: "SK하이닉스 행 동작" });
  await expect(rowMenu).toBeVisible();
  await expect(page).not.toHaveURL(/screen=stock/);

  await rowMenu.getByRole("menuitem", { name: "위에 빈칸/메모 추가" }).click();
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
  await expect(watch.locator("li[data-code]").first()).toBeVisible();

  const initialDomCount = await watch.locator("li[data-code]").count();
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
    el.scrollTop = 52 * 100;
  });
  await expect
    .poll(async () => watch.locator("li[data-code]").first().getAttribute("data-code"))
    .not.toBe(codes[0]);

  const scrolledDomCount = await watch.locator("li[data-code]").count();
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
  await expect(watch.locator('li[data-code="005930"]')).toBeVisible();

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
  await expect(watch.locator('li[data-code="005930"]')).toBeVisible();
  await expect(watch.locator('li[data-code="000660"]')).toBeVisible();
  await expect(watch.locator('li[data-code="086520"]')).toHaveCount(0);

  await phoneView(page, "2차전지").click();
  await expect(phoneView(page, "2차전지")).toHaveAttribute("aria-selected", "true");
  await expect(watch.locator('li[data-code="086520"]')).toBeVisible();
  await expect(watch.locator('li[data-code="035420"]')).toBeVisible();
  await expect(watch.locator('li[data-code="005930"]')).toHaveCount(0);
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
  await expect(watch.locator('li[data-code="005930"]')).toContainText("삼성전자");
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
  await expect(watch.locator('li[data-code="005930"]')).toBeVisible();

  for (const { width, theme } of AC10_COMBOS) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
    }, theme);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  }
});
