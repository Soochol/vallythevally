import type { Page } from "@playwright/test";
import { densityStep } from "../src/persist/density";
import type { FixtureReply } from "./fixtures/scenario";
import { HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { floatBarSettled, openTheme, themeItem, valueGroup } from "./fixtures/heatmap-view";
import { cell, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const listGroup = (page: Page, name: string) => main(page).getByRole("region", { name: `${name} 목록` });
const row = (page: Page, code: string) => main(page).locator(`.hm-list-row[data-code="${code}"]`);
const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));

test("보기 탭은 리스트·히트맵·주도섹터 순서이고 히트맵이 기본이며 흐름 비교와 테마 편집 버튼은 없다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?source=kiwoom");
  const tabs = main(page).getByRole("tablist", { name: "보기" }).getByRole("tab");
  await expect(tabs).toHaveText(["리스트", "히트맵", "주도섹터"]);
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("tab", { name: "흐름 비교" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "테마 편집" })).toHaveCount(0);
  await expect(main(page).getByRole("tablist", { name: "테마 출처" })).toHaveCount(0);
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(listGroup(page, "지주")).toBeVisible();
});

test("리스트와 히트맵을 오가도 조작 줄의 탭과 단추는 제자리에 있고 보기 설정은 히트맵에서만 열린다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  const view = main(page).getByRole("button", { name: "보기", exact: true });
  const places = () => main(page).locator(".hm-toolbar, .hm-toolbar button").evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    return [box.x, box.y, box.width];
  }));
  await expect(view).toBeEnabled();
  await floatBarSettled(page);
  const onMap = await places();
  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(listGroup(page, "지주")).toBeVisible();
  await expect(view).toBeDisabled();
  expect(await places()).toEqual(onMap);
});

test("리스트 탭은 왼쪽에서 고른 테마의 종목을 오른쪽에 보이고 화살표 키로 테마를 옮긴다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, {
    "005930": { rate: 4.2, traded: 300_000 },
    "000660": { rate: 3.1, traded: 100_000 },
    "028260": { rate: -0.1, traded: 250_000 },
    "086520": { rate: -0.2, traded: 80 },
  });
  await page.goto("/heatmap?view=list");
  await expect(themeItem(page, "반도체").getByRole("button")).toHaveAttribute("aria-current", "true");
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(2);
  await expect(listGroup(page, "지주")).toHaveCount(0);
  await expect(row(page, "005930")).toContainText("삼성전자");
  await expect(row(page, "005930")).toContainText("+4.20%");
  await expect(row(page, "005930").locator(".hm-list-traded")).toHaveText("3,000억");
  await expect(themeItem(page, "반도체")).toContainText("4,000억");

  await themeItem(page, "반도체").getByRole("button").focus();
  await page.keyboard.press("ArrowDown");
  await expect(themeItem(page, "지주").getByRole("button")).toBeFocused();
  await expect(listGroup(page, "지주").locator(".hm-list-row")).toHaveCount(2);
  await expect(row(page, "086520")).toContainText("8,000만");
  await page.keyboard.press("ArrowDown");
  await expect(listGroup(page, "지주")).toBeVisible();

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(listGroup(page, "지주")).toBeVisible();
});

test("리스트 뷰에서 검색·정렬과 실시간 시세 갱신이 동작한다", async ({ page, scenario }) => {
  const rows = table();
  rows["000660"] = { rate: -1, traded: 500_000 };
  seedHeatmapThemes(scenario, rows);
  await page.goto("/heatmap?view=list&order=custom&sort=custom");
  await expect(row(page, "005930")).toBeVisible();
  await pollSaved(() => watched(scenario, "000660")).toBe(true);

  const orderOf = () => listGroup(page, "반도체").locator(".hm-list-row").evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.code));
  await expect.poll(orderOf).toEqual(["005930", "000660"]);

  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "거래대금" }).click();
  await expect(page).toHaveURL(/[?&]sort=traded(&|$)/);
  await expect.poll(orderOf).toEqual(["000660", "005930"]);

  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "이름" }).click();
  await expect(page).toHaveURL(/[?&]sort=name(&|$)/);
  await expect.poll(orderOf).toEqual(["005930", "000660"]);

  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "내 순서" }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/[?&]sort=custom(&|$)/);
  await expect.poll(orderOf).toEqual(["005930", "000660"]);

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...heatmapQuote("000660", { rate: 6.5, traded: 500_000 }, "realtime"), price: 215_000 }] });
  await expect(row(page, "000660")).toContainText("215,000");
  await expect(row(page, "000660")).toContainText("+6.50%");

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await search.fill("삼성전자");
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(1);
  await expect(themeItem(page, "지주")).toHaveCount(0);

  await search.fill("삼성물산");
  await expect(listGroup(page, "지주").locator(".hm-list-row")).toHaveCount(1);

  await search.fill("없는종목XYZ");
  await expect(main(page).getByText("조건에 맞는 종목이 없습니다")).toBeVisible();
  await main(page).getByRole("button", { name: "검색 지우기" }).click();
  await expect(themeItem(page, "지주")).toHaveCount(1);
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(2);

  await row(page, "005930").hover();
  await expect(row(page, "005930").locator(".hm-list-rm")).toHaveCount(0);
  await expect(row(page, "005930").getByRole("button", { name: /빼기/ })).toHaveCount(0);

  await row(page, "005930").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "삼성전자 칸 동작" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "이 테마에서 빼기", exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: /^다른 테마에 추가/ }).hover();
  const themes = page.getByRole("menu", { name: "삼성전자 다른 테마에 추가" });
  await expect(themes).toBeVisible();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: /^관심종목에 넣기/ }).hover();
  await expect(themes).toHaveCount(0);
  await expect(page.getByRole("menu", { name: "삼성전자 관심종목에 넣기" })).toBeVisible();
  await menu.getByRole("menuitem", { name: /^다른 테마에 추가/ }).click();
  await themes.getByRole("menuitem", { name: /^지주/ }).click();
  await expect(themes.getByRole("menuitem", { name: /^지주/ })).toContainText("이미 있음");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("현재가 요청이 끝나기 전에도 행은 보드의 현재가를 보이고 실시간 시세가 오면 그 값으로 바뀐다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  const quotes = scenario.hold("/api/quotes");
  await page.goto("/heatmap?view=list&order=custom&sort=custom");
  await quotes.received;
  const boardPrices = { "005930": "102,000", "000660": "99,000" };
  for (const [code, price] of Object.entries(boardPrices)) await expect(row(page, code).locator(".hm-list-price")).toHaveText(price);
  await expect(row(page, "000660")).toContainText("−1.00%");

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...heatmapQuote("000660", { rate: 6.5, traded: 500_000 }, "realtime"), price: 215_000 }] });
  await expect(row(page, "000660").locator(".hm-list-price")).toHaveText("215,000");
  await expect(row(page, "000660")).toContainText("+6.50%");
});

test("200종목을 넘는 현재가는 먼저 온 청크부터 보이고 실패한 청크만 다시 묻는다", async ({ page, scenario }) => {
  const codes = Array.from({ length: 220 }, (_, i) => String(900_000 + i * 10));
  const rows: HeatmapTable = Object.fromEntries(codes.map((code, i) => [code, { rate: 1, traded: 1_000 + i }]));
  const themes = Array.from({ length: 4 }, (_, t) => ({ id: `bulk-${t}`, name: `묶음${t}`, symbols: codes.slice(t * 55, t * 55 + 55) }));
  seedHeatmapThemes(scenario, rows, { revision: 100, themes });
  const asked: string[][] = [];
  let failSecond: (reply: FixtureReply) => void = () => {};
  const secondChunk = new Promise<FixtureReply>((resolve) => { failSecond = resolve; });
  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter((symbol) => symbol in rows);
    if (symbols.length === 0) return { body: [] };
    asked.push(symbols);
    const shortPages = asked.filter((page) => page.length < 200).length;
    if (symbols.length < 200 && shortPages === 1) return secondChunk;
    return { body: symbols.map((symbol) => ({ ...heatmapQuote(symbol, rows[symbol]!), price: 101_007 })) };
  });
  await page.goto("/heatmap?view=list");
  await expect.poll(() => asked.length).toBe(2);
  const themeOf = (code: string) => themes.find((theme) => theme.symbols.includes(code))!.name;
  const first = asked.find((page) => page.length === 200)!;
  const second = asked.find((page) => page.length === 20)!;
  await openTheme(page, themeOf(first[0]!));
  await expect(row(page, first[0]!).locator(".hm-list-price")).toHaveText("101,007");
  await openTheme(page, themeOf(second[0]!));
  await expect(row(page, second[0]!).locator(".hm-list-price")).toHaveText("101,000");

  failSecond({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "요청이 많습니다", reason: "rate_limited", retryAt: Math.floor(scenario.now / 1000), manualActionRequired: false } } });
  await expect.poll(() => asked.length).toBe(3);
  expect(asked[2]).toEqual(second);
  await expect(row(page, second[0]!).locator(".hm-list-price")).toHaveText("101,007");
});

test("리스트 행을 누르면 마지막 선택 연동 그룹 차트에 종목이 열리고 작업 영역으로 간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  await page.goto("/chart");
  await cell(page, 2).click();
  await page.goto("/heatmap?view=list");
  await expect(page.getByRole("button", { name: /^보낼 연동 그룹/ })).toHaveCount(0);
  await openTheme(page, "지주");
  await row(page, "028260").click();
  await expect(page).toHaveURL(/\/chart$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 삼성물산/);
});

test("시스템 설정에서 목록 밀도를 바꾸면 히트맵 리스트 행 높이와 글자 크기가 바로 따라간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=list&order=custom&sort=custom");
  const target = row(page, "005930");
  await expect(target).toBeVisible();

  const measure = () => target.evaluate((el) => ({
    height: Math.round(el.getBoundingClientRect().height),
    name: parseFloat(getComputedStyle(el.querySelector(".hm-list-name")!).fontSize),
    price: parseFloat(getComputedStyle(el.querySelector(".hm-list-price")!).fontSize),
    rate: parseFloat(getComputedStyle(el.querySelector(".hm-list-rate")!).fontSize),
    traded: parseFloat(getComputedStyle(el.querySelector(".hm-list-traded")!).fontSize),
  }));

  await expect.poll(measure).toEqual({ height: 42, name: 14, price: 14, rate: 14, traded: 12 });

  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: /^화면/ }).click();
  const slider = settings.getByRole("slider", { name: "목록 밀도", exact: true });

  await slider.fill(String(densityStep("normal")));
  await expect.poll(measure).toEqual({ height: 48, name: 14, price: 14, rate: 14, traded: 12 });

  await slider.fill(String(densityStep("spacious")));
  await expect.poll(measure).toEqual({ height: 52, name: 15, price: 15, rate: 15, traded: 13 });
});

test("등락률 순서에서 종목을 넣어 테마 순서가 바뀌어도 보던 테마와 입력 중인 검색어가 남는다", async ({ page, scenario }) => {
  const themes = { revision: 100, themes: [
    { id: "t0", name: "테마0", symbols: ["005930"] },
    { id: "t1", name: "테마1", symbols: ["000660"] },
    { id: "t2", name: "테마2", symbols: ["028260"] },
  ] };
  seedHeatmapThemes(scenario, {
    "005930": { rate: 4, traded: 10_000 },
    "000660": { rate: 3, traded: 10_000 },
    "028260": { rate: 2, traded: 10_000 },
    "000810": { rate: 20, traded: 900_000 },
  }, themes);
  await page.goto("/heatmap?view=list&order=rate");
  const names = main(page).locator(".hm-theme-name");
  await expect(names).toHaveText(["테마0", "테마1", "테마2"]);
  const detail = await openTheme(page, "테마2");
  await detail.getByRole("button", { name: "테마2 종목 추가" }).click();
  const input = detail.getByRole("searchbox", { name: "테마2 종목 검색" });
  await input.fill("삼성화재");
  await detail.getByRole("button", { name: /삼성화재/ }).click();
  await expect(names).toHaveText(["테마2", "테마0", "테마1"]);
  await expect(detail.locator(".hm-list-row")).toHaveCount(2);
  await expect(input).toHaveValue("삼성화재");
  await expect(input).toBeFocused();
});

test("테마를 지우면 다음 테마가 열리고 되돌리면 목록에 돌아온다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=list");
  const detail = await openTheme(page, "반도체");
  await detail.getByRole("button", { name: "반도체 지우기", exact: true }).click();
  await detail.getByRole("button", { name: "반도체 지우기 확인" }).click();
  await expect(themeItem(page, "반도체")).toHaveCount(0);
  await expect(listGroup(page, "지주")).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(themeItem(page, "반도체")).toHaveCount(1);
});

test.describe("휴대폰 리스트 보기", () => {
  test.use(PHONE);

  test("390×844에서 공용 종목 줄·터치 대상 44px·그룹/줄 메뉴·보기 설정 시트와 넘침 없음을 지킨다", async ({ page, scenario }) => {
    seedHeatmapThemes(scenario, table());
    await page.goto("/heatmap?view=list");

    const status = page.getByTestId("phone-heatmap-status");
    await expect(status).toBeVisible();
    expect((await status.boundingBox())!.height).toBeLessThanOrEqual(32);

    const firstRow = main(page).locator('.hm-list-phone-row[data-code="005930"] .phone-stock-row');
    await expect(firstRow).toBeVisible();
    expect((await firstRow.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    await expect(firstRow.locator(".phone-stock-row-sub")).toContainText("3,000억");
    await expect(listGroup(page, "반도체").locator(".hm-phone-group-summary")).toContainText("5,000억");

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await expectInputsReadable(page);

    await listGroup(page, "반도체").getByRole("button", { name: "반도체 메뉴", exact: true }).click();
    const groupMenu = page.getByRole("menu", { name: "반도체 메뉴", exact: true });
    await expect(groupMenu.getByRole("menuitem", { name: "확대", exact: true })).toBeVisible();
    await expect(groupMenu.getByRole("menuitem", { name: "종목 추가", exact: true })).toBeVisible();
    await expect(groupMenu.getByRole("menuitem", { name: "이름 바꾸기", exact: true })).toBeVisible();
    await expect(groupMenu.getByRole("menuitem", { name: "지우기", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await listGroup(page, "반도체").getByRole("button", { name: "삼성전자 메뉴", exact: true }).click();
    const rowMenu = page.getByRole("menu", { name: "삼성전자 칸 동작", exact: true });
    await expect(rowMenu.getByRole("menuitem", { name: "이 테마에서 빼기", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByTestId("phone-heatmap-more").click();
    const settingsSheet = page.getByTestId("phone-heatmap-settings-sheet");
    await expect(settingsSheet).toBeVisible();
    await settingsSheet.getByRole("group", { name: "종목 정렬" }).getByRole("button", { name: "거래대금" }).click();
    await expect(page).toHaveURL(/[?&]sort=traded(&|$)/);
    await settingsSheet.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(settingsSheet).toHaveCount(0);
  });
});

test("리스트 탭은 목록 머리에서 테마 순서와 종목 정렬을 한 번에 바꾸고 보기 단추는 누를 수 없다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=list");
  await expect(main(page).getByRole("button", { name: "보기", exact: true })).toBeDisabled();
  const themeNames = () => main(page).locator(".hm-theme-name").allTextContents();
  await expect.poll(themeNames).toEqual(["지주", "반도체"]);
  await expect(main(page).locator(".hm-theme-side")).toHaveText(["오른 테마 2"]);

  const order = main(page).getByRole("group", { name: "테마 순서", exact: true });
  await order.getByRole("button", { name: "내 순서" }).click();
  await expect.poll(themeNames).toEqual(["반도체", "지주"]);
  await expect(page).toHaveURL(/[?&]order=custom(&|$)/);
  await expect(main(page).locator(".hm-theme-side")).toHaveCount(0);
  await order.getByRole("button", { name: "가중 평균 등락률" }).click();
  await expect.poll(themeNames).toEqual(["지주", "반도체"]);

  const sort = main(page).getByRole("group", { name: "종목 정렬", exact: true });
  await expect(sort.getByRole("button", { name: "등락률" })).toHaveAttribute("aria-pressed", "true");
  await sort.getByRole("button", { name: "이름" }).click();
  await expect(sort.getByRole("button", { name: "이름" })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/[?&]sort=name(&|$)/);

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await expect(main(page).getByRole("button", { name: "보기", exact: true })).toBeEnabled();
});

test("고른 테마의 오른 종목은 가운데 선 오른쪽에, 내린 종목은 왼쪽에 막대로 마주 보고 보합은 그 아래에 놓인다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, {
    "005930": { rate: 8, traded: 300_000 },
    "000660": { rate: 4, traded: 200_000 },
    "028260": { rate: -4, traded: 50_000 },
    "086520": { rate: 0, traded: 10_000 },
  }, { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: ["000660", "086520", "005930", "028260"] }] });
  await page.goto("/heatmap?view=list");
  await expect(main(page).locator(".hm-wing-heads > span")).toHaveText(["내린 종목 1", "오른 종목 2"]);
  const place = (code: string) => row(page, code).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const bar = el.querySelector(".hm-wing-bar")!.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, barLeft: bar.left, barRight: bar.right, bar: bar.width };
  });
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
  const [most, less, fell, still] = [await place("005930"), await place("000660"), await place("028260"), await place("086520")];
  expect(fell.right).toBeLessThanOrEqual(most.left + 1);
  expect(most.barLeft - most.left).toBeLessThan(6);
  expect(fell.right - fell.barRight).toBeLessThan(6);
  expect(most.top).toBe(fell.top);
  expect(less.top).toBeGreaterThan(most.top);
  expect(still.top).toBeGreaterThan(less.top);
  expect(most.bar / less.bar).toBeCloseTo(2, 1);
  expect(less.bar).toBeCloseTo(fell.bar, 0);
});
