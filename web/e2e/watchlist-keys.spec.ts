import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { allResult } from "./fixtures/screener";
import { cell, expect, type Scenario, test } from "./screener-harness";
import { openScreener, rows as resultRows, updateBand, waitForUpdateToFinish, rerun } from "./screener-page";
import { activateWindow, chartOf, pollSaved } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
});

const THREE = ["005930", "086520", "005935"];
const FOUR = [...THREE, "000660"];

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const main = (page: Page, code: string) => row(page, code).locator("[data-main]");
const codes = (page: Page) => panel(page).locator("li[data-code]").evaluateAll((items) => items.map((el) => el.getAttribute("data-code")));
const fold = (page: Page, name: string) => panel(page).getByRole("button", { name: new RegExp(`^메모 ${name} 아래 \\d+종목 (접기|펴기)$`) });
const pressHead = (page: Page, count: number) => panel(page).getByText(`${count}종목`, { exact: true }).first().click();
const showsSymbol = (page: Page, name: string) => expect(cell(page)).toHaveAttribute("aria-label", new RegExp(`^칸 1: ${name} `));

function seed(scenario: Scenario, symbols: string[], groups?: WatchGroup[]) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "watchlist" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  const resolved = groups ?? [{ id: "g-default", name: "기본", symbols }];
  scenario.documents.saveWatchlists({ revision: 100, version: 3, lists: [{ id: "L", name: "기본", symbols, groups: resolved }] });
}

async function open(page: Page, symbol = "005930") {
  await page.goto(`/?symbol=${symbol}`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "086520").first()).toContainText("에코프로");
  await expect(row(page, "005935").first()).toContainText("삼성전자우");
}

test("관심종목 머리를 누른 뒤 방향키는 보는 종목을 위아래로 바꾸고 양 끝에서 멈춘다", async ({ scenario, page }) => {
  seed(scenario, THREE);
  await open(page);
  await pressHead(page, 3);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, "에코프로");
  expect(await codes(page)).toEqual(THREE);
  expect(scenario.documents.watchlists().revision).toBe(100);
});

test("보는 종목이 목록에 없으면 아래는 첫 줄 위는 끝 줄로 간다", async ({ scenario, page }) => {
  seed(scenario, THREE);
  await open(page, "000660");
  await pressHead(page, 3);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자");
  await open(page, "000660");
  await showsSymbol(page, "SK하이닉스");
  await pressHead(page, 3);
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, "삼성전자우");
});

test("접힌 묶음을 건너뛰고 같은 종목이 든 두 줄을 차례로 지난다", async ({ scenario, page }) => {
  seed(scenario, FOUR, [{ id: "g1", name: "첫째", symbols: ["005930", "086520"] }, { id: "g2", name: "둘째", symbols: ["086520", "005935"] }]);
  await open(page);
  await main(page, "005930").click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
  await panel(page).getByRole("button", { name: "메모 둘째", exact: true }).hover();
  await fold(page, "둘째").click();
  await expect(row(page, "005935")).toHaveCount(0);
  await main(page, "005930").click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "SK하이닉스");
});

test("누르고 있는 동안 줄 표시만 따라가고 떼면 그 종목으로 바꾼다", async ({ scenario, page }) => {
  const barSymbols: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/bars") barSymbols.push(url.searchParams.get("symbol"));
  });
  seed(scenario, FOUR);
  await page.clock.install();
  await open(page);
  await expect(row(page, "000660")).toContainText("SK하이닉스");
  await pressHead(page, 4);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.keyboard.down("ArrowDown");
  await showsSymbol(page, "에코프로");
  await page.keyboard.down("ArrowDown");
  await page.keyboard.down("ArrowDown");
  await expect(main(page, "000660")).toHaveAttribute("aria-current", "true");
  await expect(panel(page).locator("[data-main][aria-current=true]")).toHaveCount(1);
  await showsSymbol(page, "에코프로");
  await page.keyboard.up("ArrowDown");
  await showsSymbol(page, "SK하이닉스");
  await page.clock.resume();
  await expect.poll(() => barSymbols).toContain("000660");
  expect(barSymbols).not.toContain("005935");
});

test("누르고 있다가 0.15초 멈추면 떼지 않아도 그 종목으로 바꾼다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await page.clock.install();
  await open(page);
  await pressHead(page, 4);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.keyboard.down("ArrowDown");
  await page.keyboard.down("ArrowDown");
  await expect(main(page, "005935")).toHaveAttribute("aria-current", "true");
  await page.clock.runFor(140);
  await showsSymbol(page, "에코프로");
  await page.clock.runFor(20);
  await showsSymbol(page, "삼성전자우");
  await page.keyboard.up("ArrowDown");
});

test("연동 색이 같은 차트를 누르거나 끌거나 휠로 움직인 뒤에도 방향키로 관심종목을 이어서 넘긴다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await open(page);
  await expect(row(page, "000660")).toContainText("SK하이닉스");
  await pressHead(page, 4);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  const box = (await chartOf(cell(page)).boundingBox())!;
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;

  await page.mouse.click(cx, cy);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");

  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "SK하이닉스");

  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -120);
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, "삼성전자우");

  await page.mouse.click(cx, cy);
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, "에코프로");
});

test("호가주문 창이나 연동 색이 다른 차트를 누르면 방향키가 관심종목을 바꾸지 않고 관심종목 탭을 누르면 다시 바꾼다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  const layout = scenario.documents.layout();
  const chartA = layout.windows.find((w) => w.kind === "chart")!;
  const watch = layout.windows.find((w) => w.kind === "watchlist")!;
  const chartB: LayoutWindow = { ...chartA, id: "cell-1", link: "b", symbol: "000660" };
  const order: LayoutWindow = { id: "order", link: "a", kind: "order", venue: "krx" };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [chartA, chartB, watch, order],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [chartA.id]: { x: 0, y: 0, w: 0.3, h: 0.95 },
          [chartB.id]: { x: 0.31, y: 0, w: 0.25, h: 0.95 },
          [watch.id]: { x: 0.57, y: 0, w: 0.21, h: 0.95 },
          [order.id]: { x: 0.79, y: 0, w: 0.21, h: 0.95 },
        },
        order: [chartA.id, chartB.id, order.id, watch.id],
      },
    },
  });
  await open(page);
  await pressHead(page, 4);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await cell(page, 2).click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await activateWindow(page, "관심종목");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");

  await page.locator('[data-canvas-window="order"] [aria-label="호가주문 창 머리"]').click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, "삼성전자우");

  await pressHead(page, 4);
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, "에코프로");
});

test("스크리너 결과가 있어도 관심종목을 누른 뒤 방향키는 관심종목을 따른다", async ({ scenario, screener, page }) => {
  const result = allResult();
  seed(scenario, THREE);
  scenario.documents.saveScreens({ revision: 1, screens: [{ id: "all", name: "모든 종목", markets: [], exclude: [], conditions: [] }] });
  screener.showResult(result);
  const layout = scenario.documents.layout();
  const chart = layout.windows.find((w) => w.kind === "chart")!.id;
  const watch = layout.windows.find((w) => w.kind === "watchlist")!.id;
  const screen = layout.windows.find((w) => w.kind === "screener")!.id;
  const others = layout.windows.map((w) => w.id).filter((id) => id !== chart && id !== watch && id !== screen);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, placement: { v: 1, canvas: null, dock: { floats: [], root: {
    kind: "split", dir: "row", ratio: 0.4,
    first: { kind: "group", id: "g1", tabs: [chart, ...others], active: chart },
    second: { kind: "split", dir: "row", ratio: 0.5,
      first: { kind: "group", id: "g2", tabs: [watch], active: watch },
      second: { kind: "group", id: "g3", tabs: [screen], active: screen } },
  } } } });
  await open(page);
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기", exact: true }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(resultRows(page)).toHaveCount(result.rows.length);
  await pressHead(page, 3);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
});

test("방향키로 고른 줄은 초점 테두리와 왼쪽 선 없이 바탕만 있고 Alt 방향키가 그 줄의 순서를 바꾼다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await open(page);
  await main(page, "005930").click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");
  await expect(main(page, "086520")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "086520")).toBeFocused();
  await expect(main(page, "086520")).toHaveCSS("outline-style", "none");
  await expect(main(page, "086520")).toHaveCSS("box-shadow", "none");
  const activeStyle = await panel(page).locator('li[data-code="086520"]').evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    beforeContent: getComputedStyle(el, "::before").content,
    borderLeftWidth: getComputedStyle(el).borderLeftWidth,
  }));
  expect(activeStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(activeStyle.beforeContent).toBe("none");
  expect(activeStyle.borderLeftWidth).toBe("0px");
  await expect(panel(page).locator('li[data-code="086520"]')).toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => codes(page)).toEqual(["005930", "005935", "086520", "000660"]);
});

test("고르지 않은 종목 줄에는 구분선이 없고 줄 높이는 그대로다", async ({ scenario, page }) => {
  seed(scenario, FOUR, [{ id: "g1", name: "첫째", symbols: ["005930", "086520"] }]);
  await open(page);
  const lines = await panel(page).locator("li[data-code]:not([data-active])").evaluateAll((items) => items.map((el) => ({
    shadow: getComputedStyle(el).boxShadow,
    height: (el as HTMLElement).offsetHeight,
  })));
  expect(lines.length).toBeGreaterThanOrEqual(3);
  for (const line of lines) expect(line).toEqual({ shadow: "none", height: 52 });
});

test("미연결 관심종목에서는 방향키가 차트 종목을 바꾸지 않고 선택 줄과 초점을 위아래로 옮긴다", async ({ scenario, page }) => {
  scenario.documents.saveWatchlists({ revision: 100, version: 3, lists: [{ id: "L", name: "기본", symbols: THREE, groups: [] }] });
  await open(page, "005930");
  await pressHead(page, 3);
  await page.keyboard.press("ArrowDown");
  await expect(main(page, "005930")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "005930")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(main(page, "086520")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "086520")).toBeFocused();
  await expect(main(page, "005930")).not.toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowDown");
  await expect(main(page, "005935")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "005935")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(main(page, "005935")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowUp");
  await expect(main(page, "086520")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "086520")).toBeFocused();
  await showsSymbol(page, "삼성전자");
});

test("미연결 관심종목에서 방향키를 누르고 있다 떼면 마지막 줄 선택이 유지된다", async ({ scenario, page }) => {
  scenario.documents.saveWatchlists({ revision: 100, version: 3, lists: [{ id: "L", name: "기본", symbols: FOUR, groups: [] }] });
  await page.clock.install();
  await open(page, "005930");
  await expect(row(page, "000660")).toContainText("SK하이닉스");
  await pressHead(page, 4);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.keyboard.down("ArrowDown");
  await expect(main(page, "005930")).toHaveAttribute("aria-current", "true");
  await page.keyboard.down("ArrowDown");
  await page.keyboard.down("ArrowDown");
  await expect(main(page, "005935")).toHaveAttribute("aria-current", "true");
  await page.keyboard.up("ArrowDown");
  await expect(main(page, "005935")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "005935")).toBeFocused();
  await page.clock.resume();
  await page.keyboard.press("ArrowDown");
  await expect(main(page, "000660")).toHaveAttribute("aria-current", "true");
  await showsSymbol(page, "삼성전자");
});

function dockWithScreener(scenario: Scenario, extra: readonly LayoutWindow[] = []) {
  const layout = scenario.documents.layout();
  const chart = { ...layout.windows.find((w) => w.kind === "chart")!, link: "a" as const };
  const watch = { ...layout.windows.find((w) => w.kind === "watchlist")!, link: "a" as const };
  const screen = { ...layout.windows.find((w) => w.kind === "screener")!, link: "a" as const };
  const firstExtra = extra[0];
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [chart, watch, screen, ...extra],
    placement: {
      v: 1,
      canvas: null,
      dock: {
        floats: [],
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.34,
          first: { kind: "group", id: "g1", tabs: [chart.id], active: chart.id },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.5,
            first: { kind: "group", id: "g2", tabs: firstExtra ? [watch.id, firstExtra.id] : [watch.id], active: watch.id },
            second: { kind: "group", id: "g3", tabs: [screen.id], active: screen.id },
          },
        },
      },
    },
  });
}

test("관심종목과 스크리너가 함께 열려 있을 때 관심종목에서 넘기다 차트를 만지고 ↓를 누르면 관심종목의 다음 종목으로 넘어간다", async ({ scenario, screener, page }) => {
  const result = allResult();
  seed(scenario, FOUR);
  scenario.documents.saveScreens({ revision: 1, screens: [{ id: "all", name: "모든 종목", markets: [], exclude: [], conditions: [] }] });
  screener.showResult(result);
  dockWithScreener(scenario);
  await open(page);
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기", exact: true }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(resultRows(page)).toHaveCount(result.rows.length);

  await pressHead(page, 4);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await cell(page).click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
});

test("스크리너가 열려 있어도 호가주문 창을 누른 뒤 방향키는 종목을 바꾸지 않고 스크리너에서 같은 색 차트를 만진 뒤에는 이어서 넘긴다", async ({ scenario, screener, page }) => {
  const result = allResult();
  seed(scenario, THREE);
  scenario.documents.saveScreens({ revision: 1, screens: [{ id: "all", name: "모든 종목", markets: [], exclude: [], conditions: [] }] });
  screener.showResult(result);
  dockWithScreener(scenario, [{ id: "order", link: "a", kind: "order", venue: "krx" }]);
  await open(page);
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기", exact: true }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(resultRows(page)).toHaveCount(result.rows.length);

  const firstName = (await resultRows(page).nth(0).locator("b").textContent())!;
  const secondName = (await resultRows(page).nth(1).locator("b").textContent())!;
  const thirdName = (await resultRows(page).nth(2).locator("b").textContent())!;
  await resultRows(page).nth(0).getByRole("button").click();
  await showsSymbol(page, firstName);

  await cell(page).click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, secondName);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, thirdName);
  await cell(page).click();
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, secondName);

  await activateWindow(page, "호가주문");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, secondName);
  await page.keyboard.press("ArrowUp");
  await showsSymbol(page, secondName);
});

test("관심종목에서 종목을 누르고 Del을 세 번 누르면 이어진 세 종목이 차례로 빠지고 다음 종목이 선택되며 차트도 바뀐다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await open(page);
  await expect(row(page, "000660")).toContainText("SK하이닉스");
  await main(page, "005930").click();
  await showsSymbol(page, "삼성전자");

  await page.keyboard.press("Delete");
  await expect.poll(() => codes(page)).toEqual(["086520", "005935", "000660"]);
  await expect(main(page, "086520")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "086520")).toBeFocused();
  await showsSymbol(page, "에코프로");

  await page.keyboard.press("Delete");
  await expect.poll(() => codes(page)).toEqual(["005935", "000660"]);
  await expect(main(page, "005935")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "005935")).toBeFocused();
  await showsSymbol(page, "삼성전자우");

  await page.keyboard.press("Delete");
  await expect.poll(() => codes(page)).toEqual(["000660"]);
  await expect(main(page, "000660")).toHaveAttribute("aria-current", "true");
  await expect(main(page, "000660")).toBeFocused();
  await showsSymbol(page, "SK하이닉스");
});

test("Del을 누르고 있어도 한 종목만 빠진다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await open(page);
  await main(page, "005930").click();
  await page.keyboard.down("Delete");
  await page.keyboard.down("Delete");
  await page.keyboard.down("Delete");
  await page.keyboard.up("Delete");
  await expect.poll(() => codes(page)).toEqual(["086520", "005935", "000660"]);
});

test("우클릭 메뉴로 보던 종목이 아닌 종목을 빼면 차트는 그대로이고 초점은 뺀 자리의 다음 줄로 간다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await open(page);
  await expect(row(page, "000660")).toContainText("SK하이닉스");
  await main(page, "005930").click();
  await showsSymbol(page, "삼성전자");

  await main(page, "005935").click({ button: "right" });
  await page.getByRole("menu", { name: "삼성전자우 행 동작" }).getByRole("menuitem", { name: /^관심종목에서 빼기/ }).click();
  await expect.poll(() => codes(page)).toEqual(["005930", "086520", "000660"]);
  await showsSymbol(page, "삼성전자");
  await expect(main(page, "000660")).toBeFocused();
});

test("차트 드로잉이 선택돼 있으면 방향키는 드로잉을 움직이고 관심종목 종목은 바뀌지 않는다", async ({ scenario, page }) => {
  seed(scenario, FOUR);
  await open(page);
  const chart = chartOf(cell(page));
  await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const r = (await chart.boundingBox())!;
  await cell(page).focus();
  await page.keyboard.press("H");
  await page.mouse.click(r.x + r.width * 0.5, r.y + r.height * 0.5);
  await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);
  const initialPrice = scenario.documents.drawings("005930")[0]!.points[0]!.price;

  await pressHead(page, 4);
  await page.mouse.click(r.x + r.width * 0.5, r.y + r.height * 0.5);
  await page.keyboard.press("ArrowUp");
  await pollSaved(() => scenario.documents.drawings("005930")[0]!.points[0]!.price).not.toBe(initialPrice);
  await showsSymbol(page, "삼성전자");
});

test("Del로 지울 때 메모를 넘어가 다음 종목으로 가고 끝 줄은 위 줄로 가며 모두 지워도 오류가 없다", async ({ scenario, page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  seed(scenario, THREE, [
    { id: "g1", name: "첫째", symbols: ["005930"] },
    { id: "g2", name: "둘째", symbols: ["086520", "005935"] },
  ]);
  await open(page);
  await main(page, "005930").click();
  await page.keyboard.press("Delete");
  await expect.poll(() => codes(page)).toEqual(["086520", "005935"]);
  await showsSymbol(page, "에코프로");
  await expect(main(page, "086520")).toBeFocused();

  await main(page, "005935").click();
  await page.keyboard.press("Delete");
  await expect.poll(() => codes(page)).toEqual(["086520"]);
  await showsSymbol(page, "에코프로");
  await expect(main(page, "086520")).toBeFocused();

  await page.keyboard.press("Delete");
  await expect.poll(() => codes(page)).toEqual([]);
  expect(errors).toEqual([]);
});
