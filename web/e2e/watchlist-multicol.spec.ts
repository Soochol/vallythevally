import type { Locator, Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, type Scenario, test } from "./harness";
import { PHONE } from "./phone";

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const layoutButton = (page: Page) => topbar(page).getByRole("button", { name: /^레이아웃:/ });
const layoutMenu = (page: Page) => page.getByRole("menu", { name: "레이아웃", exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const listMenuButton = (page: Page) => panel(page).getByRole("button", { name: /^관심종목 목록:/ });
const listMenu = (page: Page) => page.getByRole("menu", { name: "관심종목 목록" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const makeCodes = (count: number, base = 910_000): string[] =>
  Array.from({ length: count }, (_, i) => String(base + i));

function savedWatchView(scenario: Scenario, layoutId: string) {
  const win = scenario.documents.layout(layoutId).windows.find((w) => w.id === "watchlist");
  return win?.kind === "watchlist" ? win.view : undefined;
}

const makeQuote = (symbol: string, price = 50_000): Quote => ({
  symbol,
  price,
  change: 500,
  changeRate: 1.01,
  volume: 120_000,
  tradedMillionWon: 6_000,
  t: 1794186000,
  source: "realtime",
  venue: "combined",
});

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
      return { body: requested.map((code, i) => makeQuote(code, 10_000 + i * 10)) };
    },
  );
}

function seedWatchlist(scenario: Scenario, symbols: string[], groups: WatchGroup[] = [], link: "a" | null = "a") {
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(current);
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows: [
      { ...baseChart, id: "chart-1", link, symbol: symbols[0] ?? "005930" },
      { id: "watchlist", link, kind: "watchlist" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "chart-1": { x: 0, y: 0, w: 0.2, h: 0.96 },
          watchlist: { x: 0.21, y: 0, w: 0.79, h: 0.96 },
        },
        order: ["chart-1", "watchlist"],
      },
    },
  });
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols, groups }],
  });
}

async function chooseColumns(page: Page, label: "1열" | "2열" | "3열" | "4열" | "자동") {
  await listMenuButton(page).click();
  await listMenu(page).getByRole("menuitemradio", { name: new RegExp(`^${label}`) }).click();
}

async function setWatchPanelSize(page: Page, width: number, height?: number) {
  await panel(page).evaluate((aside, size) => {
    const win = aside.closest<HTMLElement>("[data-canvas-window]") ?? aside;
    win.style.width = `${size.width}px`;
    win.style.maxWidth = `${size.width}px`;
    if (size.height !== undefined) {
      win.style.height = `${size.height}px`;
      win.style.maxHeight = `${size.height}px`;
    }
  }, { width, height });
}

async function hoverDrag(page: Page, source: Locator, target: Locator) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height / 2);
}

test.describe("관심종목 다열 흐름", () => {
  test.use({ viewport: { width: 1600, height: 960 } });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
  });

  test("자동 열 수는 창 폭 1200에서 4열, 820에서 2열, 400에서 1열로 바뀐다", async ({ page, scenario }) => {
    const codes = makeCodes(16);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1200, 760);
    await chooseColumns(page, "자동");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    await setWatchPanelSize(page, 820, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);

    await setWatchPanelSize(page, 400, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
  });

  test("2열 단일 그룹 목록은 그룹 머리 없이 열로 이어진다", async ({ page, scenario }) => {
    const codes = makeCodes(24);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes, [{ id: "g1", name: "기본", symbols: codes }]);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 820, 480);
    await chooseColumns(page, "2열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);
    await expect(panel(page).getByRole("button", { name: /그룹 메뉴$/ })).toHaveCount(0);
    expect(await panel(page).locator('[data-watch-column="0"] li[data-code]').count()).toBeGreaterThan(0);
    expect(await panel(page).locator('[data-watch-column="1"] li[data-code]').count()).toBeGreaterThan(0);
  });

  test("고정 3열을 고른 뒤 창 폭을 500px로 줄이면 2열로 축소되고 메뉴에 좁아서 2열 힌트를 보인다", async ({ page, scenario }) => {
    const codes = makeCodes(12);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1000, 760);
    await chooseColumns(page, "3열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(3);

    await setWatchPanelSize(page, 500, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);

    await listMenuButton(page).click();
    const threeColItem = listMenu(page).getByRole("menuitemradio", { name: /^3열/ });
    await expect(threeColItem).toHaveAttribute("aria-checked", "true");
    await expect(threeColItem).toContainText("좁아서 2열");
  });

  test("4열에서 열 하나의 폭에 따라 거래대금 컬럼이 표시되거나 숨겨지고 메뉴에 창이 좁아 숨김이 표시된다", async ({ page, scenario }) => {
    const codes = makeCodes(12);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1460, 760);
    await chooseColumns(page, "4열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    await listMenuButton(page).click();
    await listMenu(page).getByRole("menuitemcheckbox", { name: /^거래대금/ }).click();
    await page.keyboard.press("Escape");

    await expect(panel(page).locator("[data-watch-column-head='0']")).toContainText("거래대금");
    await expect(panel(page).locator("[data-watch-column-head='3']")).toContainText("거래대금");

    await setWatchPanelSize(page, 1160, 760);
    await expect(panel(page).locator("[data-watch-column-head='0']")).not.toContainText("거래대금");

    await listMenuButton(page).click();
    await expect(listMenu(page).getByRole("menuitemcheckbox", { name: /^거래대금/ })).toContainText("창이 좁아 숨김");
  });

  test("60종목 4열 흐름에서 열당 K칸씩 채워 24번째 종목이 2열 첫 줄에 오고 그룹 머리가 열 끝에 홀로 남지 않는다", async ({ page, scenario }) => {
    const codes = makeCodes(60);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1200, 836);
    await chooseColumns(page, "4열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    const col0Codes = await panel(page)
      .locator('[data-watch-column="0"] li[data-code]')
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute("data-code")));
    const col1FirstCode = await panel(page)
      .locator('[data-watch-column="1"] li[data-code]')
      .first()
      .getAttribute("data-code");

    expect(col0Codes).toHaveLength(23);
    expect(col1FirstCode).toBe(codes[23]);

    const g1Codes = codes.slice(0, 21);
    const g2Codes = codes.slice(21, 25);
    const currentLists = scenario.documents.watchlists();
    scenario.documents.saveWatchlists({
      revision: currentLists.revision + 1,
      lists: [{
        id: "L",
        name: "기본",
        symbols: [...g1Codes, ...g2Codes],
        groups: [
          { id: "g1", name: "반도체", symbols: g1Codes },
          { id: "g2", name: "2차전지", symbols: g2Codes },
        ],
      }],
    });
    await page.reload();
    await expect(row(page, g1Codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1200, 836);
    await chooseColumns(page, "4열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    const col0HasG2Head = await panel(page).locator('[data-watch-column="0"]').getByRole("button", { name: /^2차전지 \d+종목$/ }).count();
    expect(col0HasG2Head).toBe(0);
    await expect(panel(page).locator('[data-watch-column="1"]').getByRole("button", { name: /^2차전지 \d+종목$/ })).toBeVisible();
    const col1FirstGroupCode = await panel(page).locator('[data-watch-column="1"] li[data-code]').first().getAttribute("data-code");
    expect(col1FirstGroupCode).toBe(g2Codes[0]);
  });

  test("다열 흐름에서 좌우 키는 같은 높이 옆 열로 이동하고 끝 열에서는 멈춘다", async ({ page, scenario }) => {
    const codes = makeCodes(60);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes, [], null);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1200, 836);
    await chooseColumns(page, "4열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    const rowsPerCol = await panel(page).locator('[data-watch-column="0"] li[data-code]').count();
    expect(rowsPerCol).toBe(23);

    await row(page, codes[4]!).locator("[data-main]").click();
    await expect(row(page, codes[4]!).locator("[data-main]")).toHaveAttribute("aria-current", "true");

    await page.keyboard.press("ArrowRight");
    await expect(row(page, codes[4 + rowsPerCol]!).locator("[data-main]")).toHaveAttribute("aria-current", "true");

    await page.keyboard.press("ArrowRight");
    await expect(row(page, codes[4 + rowsPerCol * 2]!).locator("[data-main]")).toHaveAttribute("aria-current", "true");

    await page.keyboard.press("ArrowRight");
    await expect(row(page, codes[4 + rowsPerCol * 2]!).locator("[data-main]")).toHaveAttribute("aria-current", "true");

    await page.keyboard.press("ArrowLeft");
    await expect(row(page, codes[4 + rowsPerCol]!).locator("[data-main]")).toHaveAttribute("aria-current", "true");
  });

  test("열 간 끌기로 다른 그룹 줄 위에 놓으면 이동하고 Ctrl을 누르면 복사한다", async ({ page, scenario }) => {
    const codes = makeCodes(13);
    stubSyntheticSymbols(scenario, codes);
    const g1 = codes.slice(0, 5);
    const g2 = codes.slice(5, 10);
    const g3 = codes.slice(10, 13);
    seedWatchlist(scenario, codes, [
      { id: "g1", name: "반도체", symbols: g1 },
      { id: "g2", name: "2차전지", symbols: g2 },
      { id: "g3", name: "바이오", symbols: g3 },
    ]);

    await page.goto("/");
    await expect(row(page, g1[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1000, 290);
    await chooseColumns(page, "3열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(3);
    await expect(panel(page).locator(`[data-watch-column="0"] li[data-code="${g1[0]}"]`)).toBeVisible();
    await expect(panel(page).locator(`[data-watch-column="2"] li[data-code="${g3[0]}"]`)).toBeVisible();

    await panel(page).locator(`[data-watch-column="0"] li[data-code="${g1[0]}"]`).dragTo(
      panel(page).locator(`[data-watch-column="2"] li[data-code="${g3[0]}"]`),
    );
    await pollSaved(() => scenario.documents.watchlists().lists[0]!.groups.map((g) => g.symbols)).toEqual([
      g1.slice(1),
      g2,
      [g1[0]!, ...g3],
    ]);

    await page.keyboard.down("Control");
    await panel(page).locator(`[data-watch-column="0"] li[data-code="${g1[1]}"]`).dragTo(
      panel(page).locator(`[data-watch-column="2"] li[data-code="${g3[0]}"]`),
    );
    await page.keyboard.up("Control");
    await pollSaved(() => scenario.documents.watchlists().lists[0]!.groups.map((g) => g.symbols)).toEqual([
      g1.slice(1),
      g2,
      [g1[0]!, g1[1]!, ...g3],
    ]);
  });

  test("인라인 검색 결과를 마지막 열 빈 바닥에 드롭하면 마지막 그룹 끝에 추가된다", async ({ page, scenario }) => {
    seedWatchlist(scenario, ["005930", "000660", "086520"], [
      { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "g2", name: "2차전지", symbols: ["086520"] },
    ]);

    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(row(page, "005930")).toBeVisible();

    await setWatchPanelSize(page, 1000, 560);
    await chooseColumns(page, "3열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(3);

    const chartTrigger = cell(page).locator("[data-inline-symbol-trigger]");
    await chartTrigger.click();
    await page.getByTestId("inline-symbol-input").fill("카카오");
    const kakaoOption = page.getByTestId("inline-symbol-popover").locator('.inline-sym-row[data-code="035720"]');
    await expect(kakaoOption).toBeVisible();
    await expect(kakaoOption).not.toHaveAttribute("data-stale");

    const lastColumnTail = panel(page).locator('[data-watch-column="2"] [data-watch-column-tail]');
    await hoverDrag(page, kakaoOption, lastColumnTail);
    await expect(lastColumnTail).toHaveAttribute("data-symbol-drop-target", "column-tail");
    await page.mouse.up();

    await pollSaved(() => scenario.documents.watchlists().lists[0]!.groups.map((g) => [g.name, g.symbols])).toEqual([
      ["반도체", ["005930", "000660"]],
      ["2차전지", ["086520", "035720"]],
    ]);
  });

  test("4열 배치를 저장하면 새로고침 뒤에도 유지되고 레이아웃 복제 창에도 따른다", async ({ page, scenario }) => {
    const codes = makeCodes(16);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1200, 760);
    await chooseColumns(page, "4열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);
    await pollSaved(() => savedWatchView(scenario, DEFAULT_LAYOUT_ID)).toEqual({ arrange: "flow", columns: 4 });

    await setWatchPanelSize(page, 400, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
    expect(savedWatchView(scenario, DEFAULT_LAYOUT_ID)).toEqual({ arrange: "flow", columns: 4 });

    await page.reload();
    await expect(row(page, codes[0]!)).toBeVisible();
    await setWatchPanelSize(page, 1200, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    await layoutButton(page).click();
    await layoutMenu(page).getByRole("menuitem", { name: "새 이름으로 저장", exact: true }).click();
    await layoutMenu(page).getByRole("textbox", { name: "레이아웃 이름" }).fill("복제본");
    await layoutMenu(page).getByRole("button", { name: "저장", exact: true }).click();
    await expect(layoutMenu(page)).toBeHidden();
    await expect(layoutButton(page)).toHaveAccessibleName("레이아웃: 복제본");
    await pollSaved(() => {
      const copy = scenario.documents.layoutSummaries().find((item) => item.name === "복제본");
      return copy ? savedWatchView(scenario, copy.id) : undefined;
    }).toEqual({ arrange: "flow", columns: 4 });
    await setWatchPanelSize(page, 1200, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    await layoutButton(page).click();
    await layoutMenu(page).getByRole("menuitemradio", { name: "기본", exact: true }).click();
    await expect(layoutButton(page)).toHaveAccessibleName("레이아웃: 기본");
    await chooseColumns(page, "1열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
    await pollSaved(() => savedWatchView(scenario, DEFAULT_LAYOUT_ID)).toBeUndefined();

    await layoutButton(page).click();
    await layoutMenu(page).getByRole("menuitemradio", { name: "복제본", exact: true }).click();
    await expect(layoutButton(page)).toHaveAccessibleName("레이아웃: 복제본");
    await setWatchPanelSize(page, 1200, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);
  });

  test("4열 밀집 화면에서 보이는 종목이 120을 넘으면 lease 상한 120을 지키고 초과 종목은 실시간 아님을 표시한다", async ({ page, scenario }) => {
    await page.addInitScript((key) => localStorage.setItem(key, "micro"), DENSITY_STORAGE_KEY);
    const codes = makeCodes(140);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 1200, 880);
    await chooseColumns(page, "4열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(4);

    const visibleRowCount = await panel(page).locator('[data-visible-page="true"] li[data-code]').count();
    expect(visibleRowCount).toBe(140);

    await pollSaved(() => {
      const watchFrames = scenario.live.messages.filter((frame) => frame.type === "watch");
      return watchFrames[watchFrames.length - 1]?.symbols.length ?? 0;
    }).toBe(120);

    const watchFrames = scenario.live.messages.filter((frame) => frame.type === "watch");
    const latestWatch = watchFrames[watchFrames.length - 1]!;
    expect(latestWatch.symbols.length).toBeLessThanOrEqual(visibleRowCount);
    expect(latestWatch.symbols.length).toBe(120);
    expect(latestWatch.symbols[0]).toBe(codes[0]);
    expect(latestWatch.symbols[119]).toBe(codes[119]);

    await expect(row(page, codes[0]!)).not.toContainText("실시간 아님");
    await expect(row(page, codes[139]!)).toContainText("실시간 아님");
  });

  test("max 밀도에서 고정 2열은 가격 넘침 없이 축소되고 자동 모드는 2열 분할 직후에도 등락률을 유지한다", async ({ page, scenario }) => {
    await page.addInitScript((key) => localStorage.setItem(key, "max"), DENSITY_STORAGE_KEY);
    const codes = makeCodes(12);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes);

    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await setWatchPanelSize(page, 640, 760);
    await chooseColumns(page, "2열");
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);

    await setWatchPanelSize(page, 409, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
    const narrowOverflow = await panel(page).locator("li[data-code] button[data-main]").first().evaluate((btn) => ({
      scrollW: btn.scrollWidth,
      clientW: btn.clientWidth,
    }));
    expect(narrowOverflow.scrollW).toBeLessThanOrEqual(narrowOverflow.clientW);

    await setWatchPanelSize(page, 480, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);
    const twoColOverflow = await panel(page).locator('[data-watch-column="0"]').evaluate((col) => {
      const btn = col.querySelector<HTMLElement>("li[data-code] button[data-main]")!;
      return { colClientW: col.clientWidth, btnScrollW: btn.scrollWidth };
    });
    expect(twoColOverflow.btnScrollW).toBeLessThanOrEqual(twoColOverflow.colClientW);

    await chooseColumns(page, "자동");
    await setWatchPanelSize(page, 572, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
    await expect(panel(page).locator("[data-list-head]")).toContainText("등락률");

    await setWatchPanelSize(page, 640, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);
    await expect(panel(page).locator("[data-watch-column-head='0']")).toContainText("등락률");
  });

  test("그룹이 2개 이상인 micro·ultra 밀도에서도 왼쪽 그룹 들여쓰기를 반영해 가로 넘침이 없다", async ({ page, scenario }) => {
    const codes = makeCodes(12);
    stubSyntheticSymbols(scenario, codes);
    seedWatchlist(scenario, codes, [
      { id: "g1", name: "반도체", symbols: codes.slice(0, 6) },
      { id: "g2", name: "2차전지", symbols: codes.slice(6, 12) },
    ]);

    await page.addInitScript((key) => localStorage.setItem(key, "micro"), DENSITY_STORAGE_KEY);
    await page.goto("/");
    await expect(row(page, codes[0]!)).toBeVisible();

    await chooseColumns(page, "2열");
    await setWatchPanelSize(page, 385, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
    const microFixedOverflow = await panel(page).locator("li[data-code] button[data-main]").first().evaluate((btn) => ({
      scrollW: btn.scrollWidth,
      clientW: btn.clientWidth,
    }));
    expect(microFixedOverflow.scrollW).toBeLessThanOrEqual(microFixedOverflow.clientW);

    await setWatchPanelSize(page, 430, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(2);
    const microTwoOverflow = await panel(page).locator('[data-watch-column="0"]').evaluate((col) => {
      const btn = col.querySelector<HTMLElement>("li[data-code] button[data-main]")!;
      return { colClientW: col.clientWidth, btnScrollW: btn.scrollWidth };
    });
    expect(microTwoOverflow.btnScrollW).toBeLessThanOrEqual(microTwoOverflow.colClientW);

    await page.evaluate(() => document.documentElement.setAttribute("data-density", "ultra"));
    await setWatchPanelSize(page, 393, 760);
    await expect(panel(page).locator("[data-watch-column]")).toHaveCount(1);
  });
});

test.describe("관심종목 폰 폴백", () => {
  test.use(PHONE);

  test("390x844 폰 셸은 항상 1열이고 목록 메뉴에 배치 항목을 두지 않는다", async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    scenario.documents.saveLayout({
      ...layout,
      revision: layout.revision + 1,
      windows: layout.windows.map((w) =>
        w.id === "watchlist" && w.kind === "watchlist" ? { ...w, view: { arrange: "flow", columns: 4 } } : w,
      ),
    });
    const current = scenario.documents.watchlists();
    scenario.documents.saveWatchlists({
      revision: current.revision + 1,
      lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "086520"] } : list)),
    });

    await page.goto("/");
    await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='watch']").click();
    const watch = page.locator("section[aria-label='관심종목']");
    await expect(watch).toContainText("삼성전자");
    const rowXs = await watch.locator("li[data-code]").evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().x)),
    );
    expect(rowXs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(rowXs).size).toBe(1);

    await watch.getByRole("button", { name: /^관심종목 목록:/ }).click();
    const menu = page.getByRole("menu", { name: "관심종목 목록" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: "2열" })).toHaveCount(0);
    await expect(menu.getByRole("menuitemradio", { name: "자동" })).toHaveCount(0);
    expect(savedWatchView(scenario, DEFAULT_LAYOUT_ID)).toEqual({ arrange: "flow", columns: 4 });
  });
});
