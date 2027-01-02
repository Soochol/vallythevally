import { undoLatestToast } from "./fixtures/toasts";
import type { Locator, Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import type { WatchGrid } from "../src/api/generated/WatchGrid";
import type { Watchlist } from "../src/api/generated/Watchlist";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, type Scenario, test, expectMenuOpened } from "./harness";
import { chartHead } from "./chart-head";
import { PHONE, openPhonePlace } from "./phone";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const makeCodes = (count: number, base = 910_000): string[] =>
  Array.from({ length: count }, (_, i) => String(base + i));

function savedWatchGrid(scenario: Scenario, layoutId: string) {
  const win = scenario.documents.layout(layoutId).windows.find((w) => w.id === "watchlist");
  return win?.kind === "watchlist" ? win.grid : undefined;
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

interface SeedLists {
  readonly lists: readonly Watchlist[];
  readonly grid?: WatchGrid;
  readonly link?: "a" | null;
  readonly version?: number;
}

function saveBoardLayout(scenario: Scenario, symbol: string, link: "a" | null, grid?: WatchGrid, columns?: 4) {
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(current);
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows: [
      { ...baseChart, id: "chart-1", link, symbol },
      { id: "watchlist", link, kind: "watchlist", ...(grid ? { grid } : {}), ...(columns ? { view: { arrange: "flow", columns } } : {}) },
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
}

function seedLists(scenario: Scenario, { lists, grid, link = null, version = 3 }: SeedLists) {
  const firstSymbol = lists.flatMap((list) => list.symbols)[0] ?? "005930";
  saveBoardLayout(scenario, firstSymbol, link, grid);
  scenario.documents.saveWatchlists({
    revision: 100,
    version,
    lists: lists.map((list) => ({ ...list, groups: [...list.groups] })),
  });
}

function seedLegacyWatchlist(scenario: Scenario, groups: readonly WatchGroup[], columns?: 4) {
  const symbols = [...new Set(groups.flatMap((group) => group.symbols))];
  saveBoardLayout(scenario, symbols[0] ?? "005930", null, undefined, columns);
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols, groups: [...groups] }],
  });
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

async function hoverDrag(page: Page, source: Locator, target: Locator, atHeight = 0.5) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * atHeight, { steps: 10 });
  await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height * atHeight);
}

const CODES = makeCodes(6);
const GROUPS: readonly WatchGroup[] = [
  { id: "chip", name: "반도체", symbols: CODES.slice(0, 2) },
  { id: "cell", name: "2차전지", symbols: CODES.slice(2, 4) },
  { id: "bio", name: "바이오", symbols: CODES.slice(4, 6) },
];
const TWO_LISTS: readonly Watchlist[] = [
  { id: "L1", name: "반도체", symbols: CODES.slice(0, 2), groups: [GROUPS[0]!] },
  { id: "L2", name: "성장", symbols: CODES.slice(2, 6), groups: [GROUPS[1]!, GROUPS[2]!] },
];
const THREE_LISTS: readonly Watchlist[] = [
  { id: "L1", name: "반도체", symbols: CODES.slice(0, 2), groups: [GROUPS[0]!] },
  { id: "L2", name: "2차전지", symbols: CODES.slice(2, 4), groups: [GROUPS[1]!] },
  { id: "L3", name: "바이오", symbols: CODES.slice(4, 6), groups: [GROUPS[2]!] },
];
const TWO_SLOTS: WatchGrid = { cols: 2, rows: 1, slots: ["L1", "L2"] };
const THREE_SLOTS: WatchGrid = { cols: 3, rows: 1, slots: ["L1", "L2", "L3"] };

const watchCell = (page: Page, number: number) => panel(page).getByRole("group", { name: `칸 ${number}`, exact: true });
const memo = (page: Page, name: string) => panel(page).getByRole("button", { name: `메모 ${name}`, exact: true });
const LOWER_HALF = { targetPosition: { x: 40, y: 24 } };
const arrayButton = (page: Page) => page.getByTestId("watch-array-btn");
const savedGroups = (scenario: Scenario) => scenario.documents.watchlists().lists.flatMap((list) => list.groups.map((group) => [group.name, group.symbols]));
const savedListGroups = (scenario: Scenario) => scenario.documents.watchlists().lists.map((list) => [list.id, list.groups.map((group) => [group.name, group.symbols])]);
const current = (page: Page, code: string) => row(page, code).locator("[data-main]");

async function expectCells(page: Page, cells: readonly (readonly string[])[]) {
  await expect.poll(() => panel(page).locator("[data-watch-cell]").evaluateAll((nodes) =>
    nodes.map((node) => [...node.querySelectorAll("[data-memo]")].map((line) => line.getAttribute("aria-label")?.replace(/^메모 /, "")))),
  ).toEqual(cells);
}

test.describe("관심종목 배열", () => {
  test.use({ viewport: { width: 1600, height: 960 } });

  test("열 단추 왼쪽의 배열 단추로 칸을 늘리면 메모와 종목은 첫 칸에 남고 새로고침 뒤에도 그대로다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: [{ id: "L", name: "기본", symbols: [...CODES], groups: [...GROUPS] }] });
    await page.goto("/chart");
    await expect(row(page, CODES[0]!)).toBeVisible();

    const arrayBox = (await arrayButton(page).boundingBox())!;
    const columnsBox = (await page.getByRole("button", { name: "관심종목 열 설정" }).boundingBox())!;
    expect(arrayBox.x + arrayBox.width).toBeLessThanOrEqual(columnsBox.x);

    await arrayButton(page).click();
    await page.getByTestId("watch-array-2x2").hover();
    await expect(page.getByTestId("watch-array-caption")).toHaveText("2 × 2 · 4칸");
    await page.getByTestId("watch-array-2x2").click();
    await expectCells(page, [["반도체", "2차전지", "바이오"], [], [], []]);
    await expect(arrayButton(page)).toHaveAccessibleName("배열 2열 2행");
    await page.keyboard.press("Control+s");
    await pollSaved(() => savedWatchGrid(scenario, DEFAULT_LAYOUT_ID)).toEqual({ cols: 2, rows: 2, slots: ["L"] });

    await page.reload();
    await expectCells(page, [["반도체", "2차전지", "바이오"], [], [], []]);
  });

  test("배열을 줄이면 사라진 칸의 목록이 가려지고, 다시 늘리면 원래 칸에 보인다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: THREE_LISTS, grid: THREE_SLOTS });
    await page.goto("/chart");
    await expectCells(page, [["반도체"], ["2차전지"], ["바이오"]]);

    await arrayButton(page).click();
    await page.getByTestId("watch-array-2x1").hover();
    await expect(page.getByTestId("watch-array-note")).toContainText("1목록이 가려집니다");
    await page.getByTestId("watch-array-2x1").click();
    await expectCells(page, [["반도체"], ["2차전지"]]);

    await expect(panel(page).getByRole("button", { name: /가려진/ })).toHaveCount(0);
    await arrayButton(page).click();
    await page.getByTestId("watch-array-3x1").click();
    await expectCells(page, [["반도체"], ["2차전지"], ["바이오"]]);
  });

  test("메모 메뉴에는 이 창에서 숨기기와 칸으로 옮기기가 없다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: THREE_LISTS, grid: THREE_SLOTS });
    await page.goto("/chart");
    await expectCells(page, [["반도체"], ["2차전지"], ["바이오"]]);
    await memo(page, "2차전지").click({ button: "right" });
    const menu = page.getByRole("menu", { name: "메모 2차전지 메뉴", exact: true });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "이 창에서 숨기기" })).toHaveCount(0);
    await expect(menu.getByRole("group", { name: /칸으로 옮기기$/ })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: /^지우기/ })).toBeVisible();
  });

  test("옛 4열 창은 묶음을 네 칸에 차례로 나눠 담아 열린다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLegacyWatchlist(scenario, GROUPS, 4);
    await page.goto("/chart");
    await expectCells(page, [["반도체"], ["2차전지"], ["바이오"], []]);
  });

  test("종목을 다른 칸으로 끌면 복사하고 되돌리며, 끄는 중에 Shift를 누르면 옮기고 되돌린다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: TWO_LISTS, grid: TWO_SLOTS });
    await page.goto("/chart");
    await expect(row(page, CODES[0]!)).toBeVisible();

    await hoverDrag(page, row(page, CODES[0]!), row(page, CODES[4]!));
    await expect(page.locator("[data-symbol-drag-verb]")).toHaveText("바이오에 복사");
    await page.mouse.up();
    await pollSaved(() => savedListGroups(scenario)).toEqual([
      ["L1", [["반도체", CODES.slice(0, 2)]]],
      ["L2", [["2차전지", CODES.slice(2, 4)], ["바이오", [CODES[0], CODES[4], CODES[5]]]]],
    ]);
    await undoLatestToast(page);
    await pollSaved(() => savedListGroups(scenario)).toEqual([
      ["L1", [["반도체", CODES.slice(0, 2)]]],
      ["L2", [["2차전지", CODES.slice(2, 4)], ["바이오", CODES.slice(4, 6)]]],
    ]);
    await expect(row(page, CODES[0]!)).toHaveCount(1);

    await hoverDrag(page, row(page, CODES[0]!), memo(page, "2차전지"));
    await expect(page.locator("[data-symbol-drag-verb]")).toHaveText("2차전지에 복사");
    await page.keyboard.down("Shift");
    const head = (await memo(page, "2차전지").boundingBox())!;
    await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
    await expect(page.locator("[data-symbol-drag-verb]")).toHaveText("2차전지로 옮김");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await pollSaved(() => savedListGroups(scenario)).toEqual([
      ["L1", [["반도체", [CODES[1]]]]],
      ["L2", [["2차전지", [CODES[0], CODES[2], CODES[3]]], ["바이오", CODES.slice(4, 6)]]],
    ]);
    await undoLatestToast(page);
    await pollSaved(() => savedListGroups(scenario)).toEqual([
      ["L1", [["반도체", CODES.slice(0, 2)]]],
      ["L2", [["2차전지", CODES.slice(2, 4)], ["바이오", CODES.slice(4, 6)]]],
    ]);
  });

  test("같은 칸의 다른 메모 아래로 끌면 옮기고, Ctrl을 누르면 복사한다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: TWO_LISTS, grid: TWO_SLOTS });
    await page.goto("/chart");
    await expect(row(page, CODES[2]!)).toBeVisible();

    await row(page, CODES[2]!).dragTo(memo(page, "바이오"), LOWER_HALF);
    await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", CODES.slice(0, 2)], ["2차전지", [CODES[3]]], ["바이오", [CODES[2], CODES[4], CODES[5]]]]);

    await page.keyboard.down("Control");
    await row(page, CODES[3]!).dragTo(memo(page, "바이오"), LOWER_HALF);
    await page.keyboard.up("Control");
    await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", CODES.slice(0, 2)], ["2차전지", [CODES[3]]], ["바이오", [CODES[3], CODES[2], CODES[4], CODES[5]]]]);
  });

  test("칸 배경은 창 면과 같고 칸 사이에 1px 선이 있다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: TWO_LISTS, grid: TWO_SLOTS });
    await page.goto("/chart");
    await expect(row(page, CODES[0]!)).toBeVisible();
    const surface = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("div"));
      probe.style.background = "var(--surface)";
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect(watchCell(page, 1)).toHaveCSS("background-color", surface);
    await expect(watchCell(page, 1)).toHaveCSS("background-image", "none");
    await expect(watchCell(page, 1)).toHaveCSS("border-left-width", "0px");
    await expect(watchCell(page, 2)).toHaveCSS("border-left-width", "1px");
    const [left, right] = [(await watchCell(page, 1).boundingBox())!, (await watchCell(page, 2).boundingBox())!];
    expect(right.x - left.x - left.width).toBeCloseTo(0, 1);
  });

  test("비어 있는 칸은 안 보이는 목록과 새 목록을 보이고 모두 배치되면 안내를 바꾼다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: THREE_LISTS, grid: { cols: 2, rows: 2, slots: ["L1", "L2"] } });
    await page.goto("/chart");
    await expect(watchCell(page, 3)).toContainText("이 칸에서 볼 목록");
    await expect(watchCell(page, 3).getByRole("button", { name: /^바이오/ })).toBeVisible();
    await expect(watchCell(page, 3).getByRole("button", { name: "+ 새 목록" })).toBeVisible();

    await watchCell(page, 3).getByRole("button", { name: /^바이오/ }).click();
    await expect(watchCell(page, 3).locator(`li[data-code="${CODES[4]}"]`)).toBeVisible();
    await expect(watchCell(page, 4)).toContainText("모든 목록이 다른 칸에 있습니다");
    await expect(watchCell(page, 4).getByRole("button", { name: "+ 새 목록" })).toBeVisible();
    await page.keyboard.press("Control+s");
    await pollSaved(() => savedWatchGrid(scenario, DEFAULT_LAYOUT_ID)).toEqual({ cols: 2, rows: 2, slots: ["L1", "L2", "L3"] });
  });

  test("메모를 다른 칸으로 끌면 종목과 함께 옮기고 되돌리면 두 목록이 모두 돌아온다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: TWO_LISTS, grid: TWO_SLOTS });
    await page.goto("/chart");
    await expectCells(page, [["반도체"], ["2차전지", "바이오"]]);

    await memo(page, "반도체").dragTo(memo(page, "바이오"), { targetPosition: { x: 20, y: 3 } });
    await expectCells(page, [[], ["2차전지", "반도체", "바이오"]]);
    await pollSaved(() => savedListGroups(scenario)).toEqual([
      ["L1", [["", []]]],
      ["L2", [["2차전지", CODES.slice(2, 4)], ["반도체", CODES.slice(0, 2)], ["바이오", CODES.slice(4, 6)]]],
    ]);
    await undoLatestToast(page);
    await expectCells(page, [["반도체"], ["2차전지", "바이오"]]);
    await pollSaved(() => savedListGroups(scenario)).toEqual([
      ["L1", [["반도체", CODES.slice(0, 2)]]],
      ["L2", [["2차전지", CODES.slice(2, 4)], ["바이오", CODES.slice(4, 6)]]],
    ]);
  });

  test("방향키는 칸 안에서 위아래로, 옆 칸의 같은 순번 줄로 좌우로 움직인다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: TWO_LISTS, grid: TWO_SLOTS });
    await page.goto("/chart");
    await current(page, CODES[0]!).click();
    await expect(current(page, CODES[0]!)).toHaveAttribute("aria-current", "true");
    for (const [key, code] of [["ArrowDown", CODES[1]!], ["ArrowDown", CODES[1]!], ["ArrowRight", CODES[3]!], ["ArrowDown", CODES[4]!], ["ArrowLeft", CODES[1]!]] as const) {
      await page.keyboard.press(key);
      await expect(current(page, code)).toHaveAttribute("aria-current", "true");
    }
  });

  test("좁은 창에서는 칸을 줄이지 않고 가로로 스크롤하며, 화면 밖 칸의 종목은 구독하지 않는다", async ({ page, scenario }) => {
    stubSyntheticSymbols(scenario, CODES);
    seedLists(scenario, { lists: THREE_LISTS, grid: THREE_SLOTS });
    await page.goto("/chart");
    await expect(row(page, CODES[0]!)).toBeVisible();
    await setWatchPanelSize(page, 420, 500);

    const board = panel(page).locator("[data-watch-drop-area]");
    await expect.poll(() => board.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    const widths = await panel(page).locator("[data-watch-cell]").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
    for (const width of widths) expect(width).toBeGreaterThanOrEqual(242);
    const overflow = await panel(page).locator("li[data-code] [data-main]").evaluateAll((nodes) => nodes.map((node) => node.scrollWidth - node.clientWidth));
    expect(Math.max(...overflow)).toBeLessThanOrEqual(0);

    const watched = () => scenario.live.messages.filter((frame) => frame.type === "watch").at(-1)?.symbols ?? [];
    await pollSaved(() => CODES.filter((code) => watched().includes(code))).toEqual(CODES.slice(0, 4));
    await board.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    await pollSaved(() => CODES.filter((code) => watched().includes(code))).toEqual(CODES.slice(2, 6));
  });

  test("인라인 검색 결과를 칸의 빈 바닥에 놓으면 그 칸 맨 끝에 추가된다", async ({ page, scenario }) => {
    seedLists(scenario, {
      lists: [
        { id: "L1", name: "반도체", symbols: ["005930", "000660"], groups: [{ id: "chip", name: "반도체", symbols: ["005930", "000660"] }] },
        { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "cell", name: "2차전지", symbols: ["086520"] }] },
      ],
      grid: { cols: 2, rows: 1, slots: ["L1", "L2"] },
      link: "a",
    });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(row(page, "005930")).toBeVisible();

    await chartHead(page).locator("[data-inline-symbol-trigger]").click();
    await page.getByTestId("inline-symbol-input").fill("카카오");
    const kakao = page.getByTestId("inline-symbol-popover").locator('.inline-sym-row[data-code="035720"]');
    await expect(kakao).toBeVisible();
    await expect(kakao).not.toHaveAttribute("data-stale");
    await expectMenuOpened(page.getByTestId("inline-symbol-popover"));

    const tail = watchCell(page, 1).locator("[data-watch-cell-tail]");
    await hoverDrag(page, kakao, tail);
    await expect(tail).toHaveAttribute("data-symbol-drop-target", "cell-tail");
    await page.mouse.up();
    await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["005930", "000660", "035720"]], ["2차전지", ["086520"]]]);
  });
});

test.describe("관심종목 휴대폰", () => {
  test.use(PHONE);

  test("휴대폰에서는 저장된 배열과 무관하게 한 줄로 보이고 배열 단추를 두지 않는다", async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const lists = scenario.documents.watchlists();
    const firstListId = lists.lists[0]!.id;
    const grid: WatchGrid = { cols: 4, rows: 1, slots: [firstListId] };
    scenario.documents.saveLayout({
      ...layout,
      revision: layout.revision + 1,
      windows: layout.windows.map((w) => (w.id === "watchlist" && w.kind === "watchlist" ? { ...w, grid } : w)),
    });
    scenario.documents.saveWatchlists({
      revision: lists.revision + 1,
      version: 3,
      lists: lists.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "086520"] } : list)),
    });

    await page.goto("/?screen=home");
    await openPhonePlace(page, "관심종목");
    const watch = page.locator("section[aria-label='관심종목']");
    await expect(watch).toContainText("삼성전자");
    const rowXs = await watch.getByRole("table", { name: "관심종목 시세 표" }).getByRole("rowheader").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().x)));
    expect(rowXs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(rowXs).size).toBe(1);
    await expect(page.getByTestId("watch-array-btn")).toHaveCount(0);
    expect(savedWatchGrid(scenario, DEFAULT_LAYOUT_ID)).toEqual(grid);
  });
});
