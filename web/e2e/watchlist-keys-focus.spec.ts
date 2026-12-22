import type { Page } from "@playwright/test";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { allResult } from "./fixtures/screener";
import { cell, expect, type Scenario, test } from "./screener-harness";
import { openScreener, rows as resultRows, updateBand, waitForUpdateToFinish, rerun } from "./screener-page";
import { clickWindowAction } from "./window-grab";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
});

const FOUR = ["005930", "086520", "005935", "000660"];
const NO_KEY: KiwoomLinkStatus = { ...CONNECTED_KIWOOM, keySource: "none", appKeyTail: null, state: "noKey", message: "키움 키가 없습니다", realtimeRegistered: null, symbolCount: null };

const watchPanel = (page: Page, id = "watchlist") => page.locator(`[data-canvas-window="${id}"]`);
const row = (page: Page, code: string, id = "watchlist") => watchPanel(page, id).locator(`li[data-code="${code}"]`);
async function pressHead(page: Page, count: number, id = "watchlist") {
  await expect(watchPanel(page, id).getByText(`${count}종목`, { exact: true })).toBeVisible();
  const box = (await watchPanel(page, id).locator(".window-panel").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 12);
}
const showsSymbol = (page: Page, name: string) => expect(cell(page)).toHaveAttribute("aria-label", new RegExp(`^칸 1: ${name} `));

function seedWatchlist(scenario: Scenario, symbols: string[]) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "watchlist" ? { ...w, link: "a" } : w)),
  });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols, groups: [] }] });
}

test("설정 마법사가 열려 있으면 방향키가 뒤쪽 관심종목을 바꾸지 않는다", async ({ scenario, page }) => {
  scenario.live.kiwoomLink = NO_KEY;
  seedWatchlist(scenario, FOUR);
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "086520")).toContainText("에코프로");
  await expect(row(page, "005935")).toContainText("삼성전자우");

  await pressHead(page, 4);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" }).click();
  const wizard = page.getByRole("dialog", { name: "처음 설정", exact: true });
  await expect(wizard).toBeVisible();

  await wizard.getByRole("heading", { name: "처음 설정" }).click();
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await wizard.getByRole("button", { name: "나중에 하기" }).click();
  await expect(wizard).toHaveCount(0);
  await pressHead(page, 4);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
});

test("다른 창을 닫아도 관심종목 방향키가 이어지고 다시 관심종목 창을 고르면 바로 활성이다", async ({ scenario, page }) => {
  seedWatchlist(scenario, FOUR);
  const layout = scenario.documents.layout();
  const chart = layout.windows.find((w) => w.kind === "chart")!;
  const watch = layout.windows.find((w) => w.kind === "watchlist")!;
  const screener: LayoutWindow = { id: "screener", link: null, kind: "screener" };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [chart, watch, screener],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [chart.id]: { x: 0, y: 0, w: 0.45, h: 0.95 },
          [watch.id]: { x: 0.46, y: 0, w: 0.26, h: 0.95 },
          screener: { x: 0.73, y: 0, w: 0.27, h: 0.95 },
        },
        order: [chart.id, screener.id, watch.id],
      },
    },
  });

  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "086520")).toContainText("에코프로");
  await expect(row(page, "005935")).toContainText("삼성전자우");

  await pressHead(page, 4);
  await clickWindowAction(page.locator('[data-canvas-window="screener"]').getByRole("button", { name: "스크리너 닫기", exact: true }));
  await expect(page.locator('[data-canvas-window="screener"]')).toHaveCount(0);

  await pressHead(page, 4);
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await cell(page).click();
  await pressHead(page, 4);
  await expect(watchPanel(page)).toBeVisible();

  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");
});

test("관심종목 창이 둘이면 마지막으로 누른 창의 그룹만 움직이고 스크리너를 누르면 스크리너가 움직인다", async ({ scenario, screener, page }) => {
  const result = allResult();
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [
      {
        id: "L",
        name: "기본",
        symbols: ["005930", "086520", "005935", "000660"],
        groups: [{ id: "first", name: "첫째", symbols: ["005930", "086520"] }, { id: "second", name: "둘째", symbols: ["005935", "000660"] }],
      },
    ],
  });
  scenario.documents.saveScreens({ revision: 1, screens: [{ id: "all", name: "모든 종목", markets: [], exclude: [], conditions: [] }] });
  screener.showResult(result);

  const layout = scenario.documents.layout();
  const chart: LayoutWindow = { ...layout.windows.find((w) => w.kind === "chart")!, link: "a" };
  const screen: LayoutWindow = { ...layout.windows.find((w) => w.kind === "screener")!, link: "a" };
  const watch1: LayoutWindow = { id: "watchlist", link: "a", kind: "watchlist", grid: { cols: 1, rows: 1, cells: [], hidden: ["second"] } };
  const watch2: LayoutWindow = { id: "watchlist-2", link: "a", kind: "watchlist", grid: { cols: 1, rows: 1, cells: [], hidden: ["first"] } };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [chart, watch1, watch2, screen],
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
            first: {
              kind: "split",
              dir: "column",
              ratio: 0.5,
              first: { kind: "group", id: "g2", tabs: [watch1.id], active: watch1.id },
              second: { kind: "group", id: "g3", tabs: [watch2.id], active: watch2.id },
            },
            second: { kind: "group", id: "g4", tabs: [screen.id], active: screen.id },
          },
        },
      },
    },
  });

  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "086520", "watchlist")).toContainText("에코프로");
  await expect(row(page, "005935", "watchlist-2")).toContainText("삼성전자우");

  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기", exact: true }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(resultRows(page)).toHaveCount(result.rows.length);

  await pressHead(page, 2, "watchlist");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "에코프로");

  await pressHead(page, 2, "watchlist-2");
  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, "삼성전자우");

  const firstResult = resultRows(page).nth(0);
  const secondResult = resultRows(page).nth(1);
  const firstName = (await firstResult.locator("b").textContent())!;
  const secondName = (await secondResult.locator("b").textContent())!;
  await firstResult.getByRole("button").click();
  await showsSymbol(page, firstName);

  await page.keyboard.press("ArrowDown");
  await showsSymbol(page, secondName);
});
