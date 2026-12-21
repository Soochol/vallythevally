import type { Page } from "@playwright/test";
import { densityStep } from "../src/persist/density";
import type { FixtureReply } from "./fixtures/scenario";
import { HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { cell, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const VALUE_BUTTON: Record<string, string> = { "테마 순서": "정렬", "종목 정렬": "정렬", 배치: "배치", "칸 크기": "칸 크기", "색 범위": "색 범위" };
async function valueGroup(page: Page, name: string) {
  const button = VALUE_BUTTON[name]!;
  const dialog = page.getByRole("dialog", { name: button, exact: true });
  if (!(await dialog.isVisible())) await main(page).getByRole("button", { name: new RegExp(`^${button}`) }).click();
  return dialog.getByRole("group", { name });
}
const listGroup = (page: Page, name: string) => main(page).getByRole("region", { name: `${name} 목록` });
const row = (page: Page, code: string) => main(page).locator(`.hm-list-row[data-code="${code}"]`);
const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));

test("보기 탭은 리스트·히트맵 순서이고 히트맵이 기본이며 흐름 비교와 테마 편집 버튼은 없다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?source=kiwoom");
  const tabs = main(page).getByRole("tablist", { name: "보기" }).getByRole("tab");
  await expect(tabs).toHaveText(["리스트", "히트맵"]);
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("tab", { name: "흐름 비교" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "테마 편집" })).toHaveCount(0);
  await expect(main(page).getByRole("tablist", { name: "테마 출처" })).toHaveCount(0);
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(listGroup(page, "반도체")).toBeVisible();
});

test("리스트 탭은 미니 일봉 캔들 없이 24px 행과 등락 강도 헤더를 보이고 히트맵 전환이 유지된다", async ({ page, scenario }) => {
  const rows: HeatmapTable = {
    "005930": { rate: 4.2, traded: 300_000 },
    "000660": { rate: 3.1, traded: 200_000 },
    "028260": { rate: -0.1, traded: 250_000 },
    "086520": { rate: -0.2, traded: 80 },
  };
  seedHeatmapThemes(scenario, rows);
  await page.goto("/heatmap?view=list");
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(2);
  await expect(listGroup(page, "지주").locator(".hm-list-row")).toHaveCount(2);
  await expect(row(page, "005930")).toContainText("삼성전자");
  await expect(row(page, "005930")).toContainText("+4.20%");
  await expect(row(page, "005930")).toContainText("3,000억");
  await expect(row(page, "086520")).toContainText("8,000만");
  await expect(main(page).locator(".hm-candle-svg")).toHaveCount(0);
  const rowBox = (await row(page, "005930").boundingBox())!;
  expect(rowBox.height).toBeLessThanOrEqual(25);

  await expect(listGroup(page, "반도체").locator(".hm-list-head")).toHaveAttribute("data-side", "up");
  await expect(listGroup(page, "반도체").locator(".hm-list-head")).toHaveAttribute("data-level", "3");
  await expect(listGroup(page, "지주").locator(".hm-list-head")).toHaveAttribute("data-level", "0");

  const chipsHead = listGroup(page, "반도체").locator(".hm-list-head");
  expect((await chipsHead.boundingBox())!.height).toBeLessThanOrEqual(22);
  const headBackground = (name: string) => listGroup(page, name).locator(".hm-list-head").evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--surface)";
    el.parentElement!.appendChild(probe);
    const surfaceBg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { backgroundColor: getComputedStyle(el).backgroundColor, surfaceBg };
  });
  const strongHead = await headBackground("반도체");
  expect(strongHead.backgroundColor).not.toBe(strongHead.surfaceBg);
  const calmHead = await headBackground("지주");
  expect(calmHead.backgroundColor).toBe(calmHead.surfaceBg);
  await expect(listGroup(page, "반도체").locator(".hm-list-rate[data-level]").first()).toHaveAttribute("data-level", "3");
  expect(await row(page, "005930").locator(".hm-list-share").evaluate((el) => el.style.width)).toBe("100%");
  expect(await row(page, "000660").locator(".hm-list-share").evaluate((el) => el.style.width)).toBe("67%");

  const headStyle = await chipsHead.evaluate((el) => {
    const s = getComputedStyle(el);
    const title = getComputedStyle(el.querySelector("h2")!);
    return {
      borderTopWidth: s.borderTopWidth,
      boxShadow: s.boxShadow,
      titleFontSize: title.fontSize,
      titleFontWeight: title.fontWeight,
    };
  });
  expect(headStyle.borderTopWidth).toBe("0px");
  expect(headStyle.boxShadow).toBe("none");
  expect(headStyle.titleFontSize).toBe("13px");
  expect(headStyle.titleFontWeight).toBe("500");

  const groupPaddingTop = await listGroup(page, "반도체").evaluate((el) => getComputedStyle(el).paddingTop);
  expect(groupPaddingTop).toBe("0px");

  const barRequests = scenario.requests
    .map((req) => new URL(req.url()))
    .filter((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D" && url.searchParams.get("limit") === "15");
  expect(barRequests).toHaveLength(0);

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await expect(page).not.toHaveURL(/[?&]view=/);
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  const atlasHead = main(page).locator(".hm-atlas-head").first();
  await expect(atlasHead).toBeVisible();
  expect((await atlasHead.boundingBox())!.height).toBeCloseTo(20, 1);
  await page.reload();
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
});

test("리스트 뷰에서 검색·정렬·접기 펼치기와 실시간 시세 갱신이 동작한다", async ({ page, scenario }) => {
  const rows = table();
  rows["000660"] = { rate: -1, traded: 500_000 };
  seedHeatmapThemes(scenario, rows);
  await page.goto("/heatmap?view=list");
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
  await expect(page).not.toHaveURL(/[?&]sort=/);
  await expect.poll(orderOf).toEqual(["005930", "000660"]);

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...heatmapQuote("000660", { rate: 6.5, traded: 500_000 }, "realtime"), price: 215_000 }] });
  await expect(row(page, "000660")).toContainText("215,000");
  await expect(row(page, "000660")).toContainText("+6.50%");

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await search.fill("삼성전자");
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(1);
  await expect(listGroup(page, "지주")).toHaveCount(0);

  await search.fill("없는종목XYZ");
  await expect(main(page).getByText("조건에 맞는 종목이 없습니다")).toBeVisible();
  await main(page).getByRole("button", { name: "검색 지우기" }).click();
  await expect(listGroup(page, "지주").locator(".hm-list-row")).toHaveCount(2);

  await listGroup(page, "반도체").locator(".hm-list-title").click();
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(0);
  await listGroup(page, "반도체").locator(".hm-list-title").click();
  await expect(listGroup(page, "반도체").locator(".hm-list-row")).toHaveCount(2);

  await row(page, "005930").hover();
  await expect(row(page, "005930").locator(".hm-list-rm")).toHaveCount(0);
  await expect(row(page, "005930").getByRole("button", { name: /빼기/ })).toHaveCount(0);

  await row(page, "005930").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "삼성전자 칸 동작" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "이 테마에서 빼기", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("리스트 탭을 아래로 스크롤해도 상단 요약·테마 칩·보기 툴바 전체가 뷰포트 상단에 그대로 고정된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const codes = Array.from({ length: 64 }, (_, i) => String(800_000 + i));
  const rows: HeatmapTable = Object.fromEntries(codes.map((code, i) => [code, { rate: ((i % 9) - 4) * 1.1, traded: 10_000 + i * 500 }]));
  const themes = {
    revision: 100,
    themes: Array.from({ length: 8 }, (_, t) => ({
      id: `sticky-t-${t}`,
      name: `테마${t + 1}`,
      symbols: codes.slice(t * 8, t * 8 + 8),
    })),
  };
  seedHeatmapThemes(scenario, rows, themes);
  await page.goto("/heatmap?view=list");
  await expect(main(page).locator(".hm-list-row")).toHaveCount(64);

  const overview = main(page).getByRole("region", { name: "히트맵 요약" });
  const chips = main(page).getByRole("list", { name: "테마 빠른 이동" });
  const toolbar = main(page).locator(".hm-toolbar");
  await expect(overview).toBeVisible();
  await expect(chips).toBeVisible();
  await expect(toolbar).toBeVisible();

  const stageTop = await main(page).evaluate((stage) => stage.getBoundingClientRect().top + stage.clientTop);
  const frameBarHeight = await main(page).locator(".page-frame-bar").evaluate((el) => el.getBoundingClientRect().height);

  const measureHeader = async () => ({
    overviewTop: await overview.evaluate((el) => el.getBoundingClientRect().top),
    chipsTop: await chips.evaluate((el) => el.getBoundingClientRect().top),
    toolbarTop: await toolbar.evaluate((el) => el.getBoundingClientRect().top),
  });
  const before = await measureHeader();

  const midScrolled = await main(page).evaluate((stage, targetTop) => {
    stage.scrollTop = targetTop;
    return { scrollTop: stage.scrollTop };
  }, Math.ceil(frameBarHeight) + 60);
  expect(midScrolled.scrollTop).toBeGreaterThan(frameBarHeight);
  const mid = await measureHeader();

  const scrolled = await main(page).evaluate((stage) => {
    stage.scrollTop = stage.scrollHeight;
    return { scrollTop: stage.scrollTop, scrollHeight: stage.scrollHeight, clientHeight: stage.clientHeight };
  });
  expect(scrolled.scrollHeight).toBeGreaterThan(scrolled.clientHeight);
  expect(scrolled.scrollTop).toBeGreaterThan(100);
  expect(scrolled.scrollTop - midScrolled.scrollTop).toBeGreaterThan(50);

  const after = await measureHeader();
  expect(Math.abs(after.overviewTop - stageTop)).toBeLessThanOrEqual(1);
  expect(Math.abs((before.overviewTop - after.overviewTop) - frameBarHeight)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.overviewTop - mid.overviewTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.chipsTop - mid.chipsTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.toolbarTop - mid.toolbarTop)).toBeLessThanOrEqual(1);
  expect(Math.abs((after.chipsTop - after.overviewTop) - (before.chipsTop - before.overviewTop))).toBeLessThanOrEqual(1);
  expect(Math.abs((after.toolbarTop - after.overviewTop) - (before.toolbarTop - before.overviewTop))).toBeLessThanOrEqual(1);

  await expect(overview).toBeVisible();
  await expect(chips).toBeVisible();
  await expect(main(page).getByRole("tab", { name: "리스트" })).toBeVisible();
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toBeVisible();

  const covered = await main(page).locator(".hm-sticky-head").evaluate((head) => {
    const r = head.getBoundingClientRect();
    const xs = [r.left + r.width * 0.2, r.left + r.width * 0.5, r.left + r.width * 0.8];
    const ys = [r.top + 4, r.top + r.height / 2, r.bottom - 4];
    return xs.flatMap((x) => ys.map((y) => document.elementFromPoint(x, y))).every((hit) => hit !== null && head.contains(hit));
  });
  expect(covered).toBe(true);
});

test("현재가 요청이 끝나기 전에도 행은 보드의 현재가를 보이고 실시간 시세가 오면 그 값으로 바뀐다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  const quotes = scenario.hold("/api/quotes");
  await page.goto("/heatmap?view=list");
  await quotes.received;
  const boardPrices = { "005930": "102,000", "000660": "99,000", "028260": "105,000", "086520": "96,000" };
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
  const first = asked.find((page) => page.length === 200)!;
  const second = asked.find((page) => page.length === 20)!;
  await expect(row(page, first[0]!).locator(".hm-list-price")).toHaveText("101,007");
  await row(page, second[0]!).scrollIntoViewIfNeeded();
  await expect(row(page, second[0]!).locator(".hm-list-price")).toHaveText("101,000");

  failSecond({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "요청이 많습니다", reason: "rate_limited", retryAt: Math.floor(scenario.now / 1000), manualActionRequired: false } } });
  await expect.poll(() => asked.length).toBe(3);
  expect(asked[2]).toEqual(second);
  await expect(row(page, second[0]!).locator(".hm-list-price")).toHaveText("101,007");
});

test("리스트 행을 누르면 마지막 선택 연동 색 차트에 종목이 열리고 작업 영역으로 간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  await page.goto("/");
  await cell(page, 2).click();
  await page.goto("/heatmap?view=list");
  await expect(page.getByRole("button", { name: /^보낼 연동 색/ })).toHaveCount(0);
  await row(page, "028260").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 삼성물산/);
});

test("색 범위를 ±15로 바꾸면 리스트 테마 머리의 등락 강도 단계가 낮아지고 머리에 요약이 보인다", async ({ page, scenario }) => {
  const rows: HeatmapTable = {
    "005930": { rate: 2.0, traded: 300_000 },
    "000660": { rate: 2.0, traded: 200_000 },
    "028260": { rate: -2.0, traded: 250_000 },
    "086520": { rate: -2.0, traded: 150_000 },
  };
  seedHeatmapThemes(scenario, rows);
  await page.goto("/heatmap?view=list");
  const chipsHead = listGroup(page, "반도체").locator(".hm-list-head");
  await expect(chipsHead).toHaveAttribute("data-side", "up");
  await expect(chipsHead).toHaveAttribute("data-level", "2");
  await expect(chipsHead.locator(".hm-list-head-traded")).toHaveText("5,000억");
  await expect(chipsHead.locator(".hm-list-head-meta")).toHaveText("▲2▼0");

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await (await valueGroup(page, "색 범위")).getByRole("button", { name: "±15%" }).click();
  await expect(page).toHaveURL(/[?&]range=15(&|$)/);
  await page.keyboard.press("Escape");
  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(chipsHead).toHaveAttribute("data-level", "1");
});

test("시스템 설정에서 목록 밀도를 바꾸면 히트맵 리스트 행 높이와 글자 크기가 바로 따라간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=list");
  const target = row(page, "005930");
  await expect(target).toBeVisible();

  const measure = () => target.evaluate((el) => ({
    height: Math.round(el.getBoundingClientRect().height),
    name: parseFloat(getComputedStyle(el.querySelector(".hm-list-name")!).fontSize),
    price: parseFloat(getComputedStyle(el.querySelector(".hm-list-price")!).fontSize),
    rate: parseFloat(getComputedStyle(el.querySelector(".hm-list-rate")!).fontSize),
    traded: parseFloat(getComputedStyle(el.querySelector(".hm-list-traded")!).fontSize),
  }));

  await expect.poll(measure).toEqual({ height: 22, name: 13, price: 13, rate: 13, traded: 11 });

  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: /^화면/ }).click();
  const slider = settings.getByRole("slider", { name: "목록 밀도", exact: true });

  await slider.fill(String(densityStep("normal")));
  await expect.poll(measure).toEqual({ height: 24, name: 13, price: 13, rate: 13, traded: 11 });

  await slider.fill(String(densityStep("spacious")));
  await expect.poll(measure).toEqual({ height: 28, name: 14, price: 14, rate: 14, traded: 12 });
});

test("리스트는 CSS 다단 없이 폭에 맞춘 열에 그룹을 순서대로 나누고 좁아지면 2줄 압축 한 열이 된다", async ({ page, scenario }) => {
  const codes = ["005930", "000660", "028260", "086520", "010140", "009540", "042660"];
  const rows: HeatmapTable = Object.fromEntries(codes.map((code, i) => [code, { rate: i - 3, traded: (i + 1) * 10_000 }]));
  const themes = { revision: 100, themes: codes.map((_, i) => ({ id: `t${i}`, name: `테마${i}`, symbols: codes.slice(0, i + 1) })) };
  seedHeatmapThemes(scenario, rows, themes);
  await page.goto("/heatmap?view=list");
  const groups = main(page).locator(".hm-list-groups");
  await expect(groups).toHaveAttribute("data-layout", "chip");
  const shape = () => groups.evaluate((el) => ({
    width: el.getBoundingClientRect().width,
    columnCount: getComputedStyle(el).columnCount,
    columns: [...el.querySelectorAll(":scope > .hm-list-col")].map((col) => [...col.querySelectorAll(":scope > .hm-list-group")].map((group) => group.getAttribute("data-group"))),
    rowContain: getComputedStyle(el.querySelector(".hm-list-row")!).contain,
  }));
  const wide = await shape();
  expect(wide.columnCount).toBe("auto");
  expect(wide.rowContain).toBe("layout style");
  expect(wide.columns).toHaveLength(Math.floor(wide.width / 320));
  expect(wide.columns.flat()).toEqual(themes.themes.map((theme) => theme.id));
  expect(wide.columns.every((column) => column.length > 0)).toBe(true);

  await page.setViewportSize({ width: 900, height: 900 });
  await expect.poll(async () => (await shape()).columns.length).toBe(2);
  expect((await shape()).columns.flat()).toEqual(themes.themes.map((theme) => theme.id));

  await page.setViewportSize({ width: 600, height: 900 });
  await expect(groups).toHaveAttribute("data-layout", "stacked");
  await expect.poll(async () => (await shape()).columns.length).toBe(1);
  const stacked = listGroup(page, "테마4").locator('.hm-list-row[data-code="010140"]');
  await expect(stacked).toHaveAttribute("data-variant", "stacked");
  await expect(stacked.locator(".hm-list-meta")).toHaveText("010140 · 500억");
  await expect(listGroup(page, "테마6").locator(".hm-list-head-sub")).toContainText("7종목");
});

test("다른 테마를 접거나 종목 추가가 열린 동안 종목을 넣거나 검색해도 그룹이 열을 옮기지 않아 입력 중인 검색어가 남고 닫으면 다시 나눈다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const themes = { revision: 100, themes: [
    { id: "t0", name: "테마0", symbols: ["005930"] },
    { id: "t1", name: "테마1", symbols: ["000660"] },
    { id: "t2", name: "테마2", symbols: ["028260"] },
    { id: "t3", name: "테마3", symbols: ["086520", "010140", "009540"] },
  ] };
  seedHeatmapThemes(scenario, { ...table(), "010140": { rate: 1, traded: 1_000 }, "009540": { rate: 2, traded: 2_000 }, "042660": { rate: 3, traded: 3_000 } }, themes);
  await page.goto("/heatmap?view=list");
  const columnsOf = () => main(page).locator(".hm-list-groups").evaluate((el) => [...el.querySelectorAll(":scope > .hm-list-col")].map((col) => [...col.querySelectorAll(":scope > .hm-list-group")].map((group) => group.getAttribute("data-group"))));
  await expect.poll(columnsOf).toEqual([["t0", "t1"], ["t2", "t3"]]);

  await listGroup(page, "테마3").locator(".hm-list-head").hover();
  await listGroup(page, "테마3").getByRole("button", { name: "테마3 종목 추가" }).click();
  const input = listGroup(page, "테마3").getByRole("searchbox", { name: "테마3 종목 검색" });
  await input.fill("삼성화재");
  await input.evaluate((el) => el.setAttribute("data-probe", ""));
  await listGroup(page, "테마0").locator(".hm-list-title").click();
  await expect(listGroup(page, "테마0").locator(".hm-list-row")).toHaveCount(0);
  expect(await columnsOf()).toEqual([["t0", "t1"], ["t2", "t3"]]);
  await expect(input).toHaveValue("삼성화재");
  await expect(input).toHaveAttribute("data-probe", "");

  await listGroup(page, "테마3").getByRole("button", { name: /삼성화재/ }).click();
  await expect(listGroup(page, "테마3").locator(".hm-list-row")).toHaveCount(4);
  expect(await columnsOf()).toEqual([["t0", "t1"], ["t2", "t3"]]);
  await expect(input).toHaveValue("삼성화재");
  await expect(input).toHaveAttribute("data-probe", "");

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await search.fill("테마3");
  await expect.poll(columnsOf).toEqual([[], ["t3"]]);
  await search.fill("");
  await expect.poll(columnsOf).toEqual([["t0", "t1"], ["t2", "t3"]]);
  await expect(input).toHaveValue("삼성화재");
  await expect(input).toHaveAttribute("data-probe", "");

  await listGroup(page, "테마3").getByRole("button", { name: "종목 추가 닫기" }).click();
  await expect.poll(columnsOf).toEqual([["t0", "t1", "t2"], ["t3"]]);
});

test("등락률 순서에서 종목을 넣어 테마 순서가 바뀌어도 종목 추가가 열린 동안 그룹은 제 열에 남고 닫으면 새 순서로 다시 나눈다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const themes = { revision: 100, themes: [
    { id: "t0", name: "테마0", symbols: ["005930"] },
    { id: "t1", name: "테마1", symbols: ["000660"] },
    { id: "t2", name: "테마2", symbols: ["028260"] },
    { id: "t3", name: "테마3", symbols: ["086520"] },
  ] };
  seedHeatmapThemes(scenario, {
    "005930": { rate: 4, traded: 10_000 },
    "000660": { rate: 3, traded: 10_000 },
    "028260": { rate: 2, traded: 10_000 },
    "086520": { rate: 1, traded: 10_000 },
    "000810": { rate: 20, traded: 900_000 },
  }, themes);
  await page.goto("/heatmap?view=list&order=rate");
  const columnsOf = () => main(page).locator(".hm-list-groups").evaluate((el) => [...el.querySelectorAll(":scope > .hm-list-col")].map((col) => [...col.querySelectorAll(":scope > .hm-list-group")].map((group) => group.getAttribute("data-group"))));
  await expect.poll(columnsOf).toEqual([["t0", "t1"], ["t2", "t3"]]);

  await listGroup(page, "테마3").locator(".hm-list-head").hover();
  await listGroup(page, "테마3").getByRole("button", { name: "테마3 종목 추가" }).click();
  const input = listGroup(page, "테마3").getByRole("searchbox", { name: "테마3 종목 검색" });
  await input.fill("삼성화재");
  await input.evaluate((el) => el.setAttribute("data-probe", ""));
  await listGroup(page, "테마3").getByRole("button", { name: /삼성화재/ }).click();
  await expect(listGroup(page, "테마3").locator(".hm-list-row")).toHaveCount(2);
  await expect.poll(columnsOf).toEqual([["t0", "t1"], ["t3", "t2"]]);
  await expect(input).toHaveValue("삼성화재");
  await expect(input).toHaveAttribute("data-probe", "");

  await listGroup(page, "테마3").getByRole("button", { name: "종목 추가 닫기" }).click();
  await expect.poll(columnsOf).toEqual([["t3", "t0"], ["t1", "t2"]]);
});

test.describe("휴대폰 리스트 보기", () => {
  test.use(PHONE);

  test("390×844에서 리스트 줄 48px·터치 대상 44px·그룹/줄 메뉴·보기 설정 시트와 넘침 없음을 지킨다", async ({ page, scenario }) => {
    seedHeatmapThemes(scenario, table());
    await page.goto("/heatmap?view=list");

    const freshness = page.locator(".page-frame-freshness");
    await expect(freshness).toBeVisible();
    expect((await freshness.boundingBox())!.height).toBeLessThanOrEqual(32);

    const firstRow = row(page, "005930");
    await expect(firstRow).toBeVisible();
    expect((await firstRow.boundingBox())!.height).toBeGreaterThanOrEqual(47.5);
    expect(await firstRow.locator(".hm-list-name").evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(14);
    await expect(firstRow).toHaveAttribute("data-variant", "stacked");
    await expect(firstRow.locator(".hm-list-traded")).toBeVisible();
    await expect(firstRow.locator(".hm-list-meta")).toHaveText("005930 · 3,000억");
    await expect(listGroup(page, "반도체").locator(".hm-list-head-sub")).toContainText("거래대금 5,000억");
    await expect(firstRow.locator(".hm-list-rm")).toHaveCount(0);

    const grip = listGroup(page, "반도체").locator(".hm-list-grip");
    const gripBox = (await grip.boundingBox())!;
    expect(gripBox.width).toBeGreaterThanOrEqual(43.5);
    expect(gripBox.height).toBeGreaterThanOrEqual(43.5);
    expect(await grip.evaluate((el) => getComputedStyle(el).touchAction)).toBe("none");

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

    await firstRow.getByRole("button", { name: "삼성전자 메뉴", exact: true }).click();
    const rowMenu = page.getByRole("menu", { name: "삼성전자 칸 동작", exact: true });
    await expect(rowMenu.getByRole("menuitem", { name: "이 테마에서 빼기", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await main(page).getByRole("button", { name: "보기 설정", exact: true }).click();
    const settingsSheet = page.getByRole("dialog", { name: "보기 설정", exact: true });
    await expect(settingsSheet).toBeVisible();
    await settingsSheet.getByRole("group", { name: "종목 정렬" }).getByRole("button", { name: "거래대금" }).click();
    await expect(page).toHaveURL(/[?&]sort=traded(&|$)/);
    await settingsSheet.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(settingsSheet).toHaveCount(0);
  });
});
