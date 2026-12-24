import fs from "node:fs";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { CREATABLE_WINDOW_KINDS, isLadderKind, type WindowKind } from "../src/layout/kinds";
import { listGroups } from "../src/layout/dock/tree";
import { parsePlacement, type DockNode } from "../src/layout/placement";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, saveLayout, type Scenario } from "./harness";
import { expectNothingToUndo } from "./fixtures/layout-commands";
import { BASE, CODE, FUNDAMENTAL_FIGURES, ordersOn, pinQuote, SETTINGS, snapshot, test, tradingApi } from "./order-window";

const FOLD_NOTICE = "자리가 좁아 창 묶음 일부를 탭으로 접었습니다 · 창을 넓히면 돌아옵니다";
const SHOT_DIR = process.env.VALLY_E2E_SHOT_DIR ?? "";

const NON_LADDER_SLICES: readonly { readonly name: string; readonly kinds: readonly WindowKind[] }[] = [
  { name: "차트·목록·체결", kinds: ["chart", "watchlist", "screener", "trades"] },
  { name: "수급·주문", kinds: ["program", "brokers", "normal_order", "ranking"] },
  { name: "시장·그리드", kinds: ["premarket", "themes", "tape_matrix", "whale"] },
  { name: "분석·뉴스", kinds: ["similar", "index_intraday", "investors", "news"] },
];
const SLICE_LIMIT = 4;

const group = (id: string, tabs: string[]): DockNode => ({ kind: "group", id, tabs, active: tabs[0]! } as DockNode);
const row = (first: DockNode, second: DockNode, ratio = 0.5): DockNode => ({ kind: "split", dir: "row", ratio, first, second });
const col = (first: DockNode, second: DockNode, ratio = 0.5): DockNode => ({ kind: "split", dir: "column", ratio, first, second });

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}

function seedMarketApis(scenario: Scenario) {
  ordersOn(scenario);
  tradingApi(scenario);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: {
      symbol: CODE,
      venue: "combined",
      trades: [
        { time: "09:00:05", price: BASE, quantity: 120, side: "buy", strength: 112.4, venue: "krx", cumulativeVolume: 12_000 },
        { time: "09:00:02", price: BASE - 100, quantity: 80, side: "sell", strength: 108.1, venue: "krx", cumulativeVolume: 11_880 },
      ],
      skippedRows: 0,
    },
  });
  scenario.reply((url) => url.pathname.endsWith("/program-trades"), {
    body: {
      symbol: CODE,
      points: [
        { time: "09:00:00", price: BASE, buyQuantity: 100, sellQuantity: 40, netQuantity: 60, buyAmount: 7_000_000, sellAmount: 2_800_000, netAmount: 4_200_000 },
      ],
      skippedRows: 0,
    },
  });
  scenario.reply((url) => url.pathname === "/api/kiwoom-themes", {
    body: {
      periodDays: 1,
      fetchedAt: 1_764_200_000,
      themes: [{ code: "100", name: "반도체", changeRate: 3.1, stockCount: 10, rising: 8, falling: 2 }],
      pages: 1,
      complete: true,
      skipped: 0,
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/investor-days`, {
    body: {
      symbol: CODE,
      from: "2026-08-11",
      to: "2026-11-09",
      unit: "amount",
      coverage: { kind: "whole_range" },
      source: "kiwoom",
      skippedDays: [],
      days: [],
    },
  });
}

function seedDock(scenario: Scenario, windows: LayoutWindow[], root: DockNode) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

function windowSpecFor(kind: WindowKind, id: string): LayoutWindow {
  switch (kind) {
    case "chart":
      return { id, link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
    case "order":
      return { id, link: "a", kind: "order", venue: "krx" };
    case "ranking":
      return {
        id,
        link: "a",
        kind: "ranking",
        ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false },
      };
    case "tape_matrix":
      return { id, link: "a", kind: "tape_matrix" };
    case "watchlist":
    case "screener":
    case "trades":
    case "book":
    case "program":
    case "brokers":
    case "normal_order":
    case "premarket":
    case "themes":
    case "whale":
    case "similar":
    case "index_intraday":
    case "investors":
    case "news":
      return { id, link: "a", kind };
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

async function open(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function dragTabTo(page: Page, tabId: string, target: { x: number; y: number }, beforeDrop?: () => Promise<void>) {
  const tabBox = await boxOf(page.locator(`#window-tab-${tabId}`));
  const startX = tabBox.x + tabBox.width / 2;
  const startY = tabBox.y + tabBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await beforeDrop?.();
  await page.mouse.up();
}

const savedGroupList = (scenario: Scenario) => {
  const saved = scenario.publicMode.documents.body("layouts", DEFAULT_LAYOUT_ID) as { placement?: unknown } | undefined;
  const dock = parsePlacement(saved?.placement ?? scenario.documents.layout(DEFAULT_LAYOUT_ID).placement).dock;
  return dock ? listGroups(dock.root) : [];
};

async function saveShot(page: Page, info: TestInfo, name: string) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shotPath = path.join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path: shotPath });
  await info.attach(name, { path: shotPath, contentType: "image/png" });
}

test("두 열이 똑같은 높이만큼 넘치는 배치를 좁은 화면에서 그리면 탭으로 접고 안내를 띄우며 넓히면 원래 묶음 수로 돌아온다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    windowSpecFor("chart", "cell-0"),
    windowSpecFor("screener", "s1"),
    windowSpecFor("trades", "t1"),
    windowSpecFor("book", "b1"),
    windowSpecFor("screener", "s2"),
    windowSpecFor("trades", "t2"),
    windowSpecFor("book", "b2"),
  ];
  const root = row(
    group("g1", ["cell-0"]),
    row(
      col(group("g2", ["s1"]), col(group("g3", ["t1"]), group("g4", ["b1"]), 0.5), 0.33),
      col(group("g5", ["s2"]), col(group("g6", ["t2"]), group("g7", ["b2"]), 0.5), 0.33),
      0.5,
    ),
    0.34,
  );
  seedDock(scenario, windows, root);
  await page.setViewportSize({ width: 2160, height: 1350 });
  await open(page);
  await expect(page.locator("[data-dock-group]")).toHaveCount(7);

  await page.setViewportSize({ width: 1440, height: 820 });
  await expect(page.getByText(FOLD_NOTICE).first()).toBeVisible();
  await expect.poll(() => page.locator("[data-dock-group]").count()).toBeLessThan(7);

  const horizontalDivider = page.locator('.dock-divider[aria-orientation="horizontal"]').first();
  await expect(horizontalDivider).toBeVisible();
  const before = await boxOf(horizontalDivider);
  const startX = before.x + before.width / 2;
  const startY = before.y + before.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 80, { steps: 6 });
  await page.mouse.up();
  const afterDown = await boxOf(horizontalDivider);
  await page.mouse.move(afterDown.x + afterDown.width / 2, afterDown.y + afterDown.height / 2);
  await page.mouse.down();
  await page.mouse.move(afterDown.x + afterDown.width / 2, afterDown.y + afterDown.height / 2 - 80, { steps: 6 });
  await page.mouse.up();
  const afterUp = await boxOf(horizontalDivider);
  expect(Math.max(Math.abs(afterDown.y - before.y), Math.abs(afterUp.y - before.y))).toBeGreaterThan(5);

  await page.setViewportSize({ width: 2160, height: 1350 });
  await expect(page.locator("[data-dock-group]")).toHaveCount(7);
});

test("도킹에서 10호가·호가주문을 뺀 창은 경계를 끌면 탭 줄 포함 120px에서 멈춘다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    windowSpecFor("chart", "cell-0"),
    windowSpecFor("screener", "scr"),
  ];
  seedDock(scenario, windows, col(group("g1", ["cell-0"]), group("g2", ["scr"]), 0.5));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const divider = page.locator('.dock-divider[aria-orientation="horizontal"]').first();
  const divBox = await boxOf(divider);
  await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + 600, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await boxOf(page.locator('[data-dock-group="g2"]'))).height)).toBe(120);

  const movedDiv = await boxOf(divider);
  await page.mouse.move(movedDiv.x + movedDiv.width / 2, movedDiv.y + movedDiv.height / 2);
  await page.mouse.down();
  await page.mouse.move(movedDiv.x + movedDiv.width / 2, movedDiv.y - 700, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await boxOf(page.locator('[data-dock-group="g1"]'))).height)).toBe(120);
});

test("1440×900 한 열에서 10호가 아래 스크리너와 10호가+창 둘 세로 쌓기가 된다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    windowSpecFor("chart", "cell-0"),
    windowSpecFor("book", "book"),
    windowSpecFor("screener", "scr"),
    windowSpecFor("trades", "tr"),
  ];
  seedDock(scenario, windows, row(group("g1", ["cell-0"]), group("g2", ["book", "scr", "tr"]), 0.65));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const rightBox = await boxOf(page.locator('[data-dock-group="g2"]'));
  await dragTabTo(page, "scr", { x: rightBox.x + rightBox.width / 2, y: rightBox.y + rightBox.height - 40 }, async () => {
    await expect(page.locator('[data-dock-preview="change"]')).toBeVisible();
  });
  await expect(page.locator("[data-dock-group]")).toHaveCount(3);
  await saveLayout(page);
  await pollSaved(() => savedGroupList(scenario).length).toBe(3);

  const scrGroup = page.locator("[data-dock-group]").filter({ has: page.locator("#window-tab-scr") });
  const scrBox = await boxOf(scrGroup);
  await dragTabTo(page, "tr", { x: scrBox.x + scrBox.width / 2, y: scrBox.y + scrBox.height - 30 }, async () => {
    await expect(page.locator('[data-dock-preview="change"]')).toBeVisible();
  });
  await expect(page.locator("[data-dock-group]")).toHaveCount(4);
  await saveLayout(page);
  await pollSaved(() => savedGroupList(scenario).length).toBe(4);
});

test("1440×900 한 열에서 10호가 아래에 호가주문을 놓는 것은 막힌다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    windowSpecFor("chart", "cell-0"),
    windowSpecFor("book", "book"),
    windowSpecFor("order", "order"),
  ];
  seedDock(scenario, windows, row(group("g1", ["cell-0"]), group("g2", ["book", "order"]), 0.65));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const bookBox = await boxOf(page.locator('[data-dock-group="g2"]'));
  await dragTabTo(page, "order", { x: bookBox.x + bookBox.width / 2, y: bookBox.y + bookBox.height - 40 }, async () => {
    await expect(page.locator('[data-dock-preview="blocked"]')).toBeVisible();
    await expect(page.locator("[data-dock-preview-label]")).toHaveText(/^높이 \d+px 부족$/);
    await expect(page.locator("[data-dock-preview-sub]")).toHaveText("왼쪽·오른쪽 가능");
    await expect(page.locator("[data-dock-open-side]")).toHaveCount(2);
  });
  await expect(page.getByText(/높이 \d+px 부족 · 왼쪽·오른쪽 가능/).first()).toBeVisible();
  await expect(page.locator("[data-dock-group]")).toHaveCount(2);
});

test("1440×900 한 열에서 호가주문 아래에 체결을 나눠 놓을 수 있다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    windowSpecFor("chart", "cell-0"),
    windowSpecFor("order", "order"),
    windowSpecFor("trades", "tr"),
  ];
  seedDock(scenario, windows, row(group("g1", ["cell-0"]), group("g2", ["order", "tr"]), 0.65));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const orderGroupBox = await boxOf(page.locator('[data-dock-group="g2"]'));
  await dragTabTo(page, "tr", { x: orderGroupBox.x + orderGroupBox.width / 2, y: orderGroupBox.y + orderGroupBox.height - 40 }, async () => {
    await expect(page.locator('[data-dock-preview="change"]')).toBeVisible();
  });
  await expect(page.locator("[data-dock-group]")).toHaveCount(3);
  await saveLayout(page);
  await pollSaved(() => savedGroupList(scenario).length).toBe(3);
});

test("좁은 칸에 나눠 놓으면 옆 묶음이 줄어들며 나뉘고 배치 되돌리기 한 번으로 놓기 전으로 돌아온다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    windowSpecFor("chart", "cell-0"),
    windowSpecFor("watchlist", "watch"),
    windowSpecFor("screener", "scr"),
  ];
  seedDock(scenario, windows, row(group("g1", ["cell-0"]), group("g2", ["watch", "scr"]), 0.78));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const beforeChart = await boxOf(page.locator('[data-dock-group="g1"]'));
  const beforeRight = await boxOf(page.locator('[data-dock-group="g2"]'));
  expect(beforeRight.width).toBeLessThan(500);

  await dragTabTo(page, "scr", { x: beforeRight.x + 36, y: beforeRight.y + beforeRight.height / 2 }, async () => {
    await expect(page.locator('[data-dock-preview="change"]')).toBeVisible();
  });
  await expect(page.locator("[data-dock-group]")).toHaveCount(3);
  await saveLayout(page);
  await pollSaved(() => savedGroupList(scenario).length).toBe(3);

  const afterChart = await boxOf(page.locator('[data-dock-group="g1"]'));
  expect(afterChart.width).toBeLessThan(beforeChart.width - 100);

  await page.locator("#window-tab-scr").focus();
  await page.keyboard.press("Control+z");
  await expect(page.locator("[data-dock-group]")).toHaveCount(2);
  await saveLayout(page);
  await pollSaved(() => savedGroupList(scenario).length).toBe(2);
  await expect.poll(async () => Math.round((await boxOf(page.locator('[data-dock-group="g1"]'))).width)).toBe(Math.round(beforeChart.width));
  await expectNothingToUndo(page);
});

test("120px 도킹 검증 묶음이 10호가·호가주문을 뺀 모든 생성 가능 창 종류를 빠짐없이 담는다", () => {
  for (const slice of NON_LADDER_SLICES) expect(slice.kinds.length).toBeLessThanOrEqual(SLICE_LIMIT);
  const expected = CREATABLE_WINDOW_KINDS.filter((kind) => !isLadderKind(kind));
  expect(NON_LADDER_SLICES.flatMap((slice) => slice.kinds)).toEqual(expected);
});

for (const slice of NON_LADDER_SLICES) {
  test(`도킹 120px 높이 검증 (${slice.name}): 탭 줄이 보이고 내용·입력·단추를 스크롤로 볼 수 있다`, async ({ page, scenario }, info) => {
    seedMarketApis(scenario);
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const hasChart = slice.kinds.includes("chart");
    const topWindow = hasChart ? windowSpecFor("watchlist", "top-anchor") : windowSpecFor("chart", "cell-0");
    const tabEntries = slice.kinds.map((kind) => ({ kind, id: kind === "chart" ? "cell-0" : `target-${kind}` }));
    const windows: LayoutWindow[] = [topWindow, ...tabEntries.map(({ kind, id }) => windowSpecFor(kind, id))];
    seedDock(scenario, windows, col(group("g1", [topWindow.id]), group("g2", tabEntries.map((entry) => entry.id)), 0.99));
    await open(page);

    const pane = page.locator('[data-dock-group="g2"]');
    const tabs = pane.locator("> .dock-tabs");
    const panel = pane.locator("> .dock-panel");

    for (const { kind, id } of tabEntries) {
      await page.locator(`#window-tab-${id}`).click();
      await expect(pane).toHaveAttribute("data-kind", kind);
      await expect(pane).toHaveAttribute("data-dock-window", id);
      await expect(tabs).toBeVisible();
      await expect(panel.locator(".dock-window-host > *").first()).toBeVisible();

      const paneBox = await boxOf(pane);
      const tabsBox = await boxOf(tabs);
      expect(Math.round(paneBox.height), `${kind} pane height`).toBe(120);
      expect(tabsBox.height, `${kind} tab strip height`).toBeGreaterThanOrEqual(28);
      expect(tabsBox.y, `${kind} tab strip top`).toBeGreaterThanOrEqual(paneBox.y - 1);

      await saveShot(page, info, `dock-120-${kind}`);

      if (kind === "chart") {
        const canvas = panel.locator("canvas").first();
        await expect(canvas).toBeVisible();
        const canvasBox = await boxOf(canvas);
        expect(canvasBox.width, "chart canvas width").toBeGreaterThan(100);
        expect(canvasBox.height, "chart canvas height").toBeGreaterThan(20);
      } else {
        await expect.poll(async () => panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
        const metrics = await panel.evaluate((el) => {
          el.scrollTop = 0;
          const initial = { clientHeight: Math.round(el.clientHeight), scrollHeight: Math.round(el.scrollHeight) };
          const controls = [...el.querySelectorAll<HTMLElement>("button, input, select, textarea, [role='tab'], [role='button'], [role='combobox']")].filter((control) => {
            const rect = control.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          let unreachable = 0;
          for (const control of controls) {
            control.scrollIntoView({ block: "nearest" });
            const panelRect = el.getBoundingClientRect();
            const rect = control.getBoundingClientRect();
            if (rect.bottom < panelRect.top + 1 || rect.top > panelRect.bottom - 1) unreachable += 1;
          }
          el.scrollTop = el.scrollHeight;
          const afterScrollTop = Math.round(el.scrollTop);
          return { ...initial, afterScrollTop, totalControls: controls.length, unreachable };
        });
        expect(metrics.scrollHeight, `${kind} scrollHeight > clientHeight`).toBeGreaterThan(metrics.clientHeight);
        expect(metrics.afterScrollTop, `${kind} scrolled down`).toBeGreaterThan(0);
        expect(metrics.unreachable, `${kind} all controls reachable by scroll (${metrics.totalControls} controls)`).toBe(0);
        await saveShot(page, info, `dock-120-${kind}-scrolled`);
      }
    }

    expect(errors).toEqual([]);
  });
}
