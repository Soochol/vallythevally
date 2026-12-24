import fs from "node:fs";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { listGroups } from "../src/layout/dock/tree";
import { parsePlacement, type DockNode } from "../src/layout/placement";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, saveLayout, type Scenario } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, ordersOn, pinQuote, SETTINGS, snapshot, test, tradingApi } from "./order-window";

const SHOT_DIR = process.env.VALLY_E2E_SHOT_DIR ?? "";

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
}

function seedDock(scenario: Scenario, windows: LayoutWindow[], root: DockNode) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

function chartWindow(id: string): LayoutWindow {
  return { id, link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
}

function orderWindow(id: string): LayoutWindow {
  return { id, link: "a", kind: "order", venue: "krx" };
}

function simpleWindow(kind: "book" | "screener" | "program", id: string): LayoutWindow {
  return { id, link: "a", kind };
}

async function open(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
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

async function assertCaptionInsideWorkspace(page: Page, info: TestInfo, name: string) {
  const wsBox = await boxOf(page.locator(".workspace"));
  const captionBox = await boxOf(page.locator("[data-dock-preview-caption]"));
  const bounds = {
    name,
    workspace: { x: Math.round(wsBox.x), y: Math.round(wsBox.y), w: Math.round(wsBox.width), h: Math.round(wsBox.height) },
    caption: { x: Math.round(captionBox.x), y: Math.round(captionBox.y), w: Math.round(captionBox.width), h: Math.round(captionBox.height) },
    marginLeft: +(captionBox.x - wsBox.x).toFixed(1),
    marginTop: +(captionBox.y - wsBox.y).toFixed(1),
    marginRight: +(wsBox.x + wsBox.width - (captionBox.x + captionBox.width)).toFixed(1),
    marginBottom: +(wsBox.y + wsBox.height - (captionBox.y + captionBox.height)).toFixed(1),
  };
  await info.attach(`${name}-bounds.json`, { body: Buffer.from(JSON.stringify(bounds, null, 2)), contentType: "application/json" });
  expect(captionBox.x, `${name} left inside workspace`).toBeGreaterThanOrEqual(wsBox.x - 0.5);
  expect(captionBox.y, `${name} top inside workspace`).toBeGreaterThanOrEqual(wsBox.y - 0.5);
  expect(captionBox.x + captionBox.width, `${name} right inside workspace`).toBeLessThanOrEqual(wsBox.x + wsBox.width + 0.5);
  expect(captionBox.y + captionBox.height, `${name} bottom inside workspace`).toBeLessThanOrEqual(wsBox.y + wsBox.height + 0.5);
}

test("막힌 아래쪽 가장자리에서 부족한 높이와 열린 변을 보고 손을 떼지 않은 채 오른쪽 변으로 옮겨 나눈다", async ({ page, scenario }, info) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    chartWindow("cell-0"),
    simpleWindow("book", "book"),
    orderWindow("order"),
  ];
  seedDock(scenario, windows, row(group("gChart", ["cell-0"]), row(group("gBook", ["book"]), group("gOrder", ["order"]), 0.45), 0.45));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const wsBox = await boxOf(page.locator(".workspace"));
  const expectedShortageH = 540 + 8 + 600 - Math.floor(wsBox.height);
  const orderBox = await boxOf(page.locator('[data-dock-group="gOrder"]'));
  const tabBox = await boxOf(page.locator("#window-tab-book"));

  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(orderBox.x + orderBox.width / 2, orderBox.y + orderBox.height - 40, { steps: 12 });

  const preview = page.locator('[data-dock-preview="blocked"]');
  await expect(preview).toBeVisible();
  await expect(page.locator("[data-dock-preview-label]")).toHaveText(`높이 ${expectedShortageH}px 부족`);
  await expect(page.locator("[data-dock-preview-sub]")).toHaveText("왼쪽·오른쪽 가능 · 가운데는 탭");
  await expect(page.locator("[data-dock-open-side]")).toHaveCount(2);
  await expect(page.locator('[data-dock-open-side="left"]')).toBeVisible();
  await expect(page.locator('[data-dock-open-side="right"]')).toBeVisible();

  const previewBox = await boxOf(preview);
  expect(Math.abs(previewBox.x - orderBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(previewBox.width - orderBox.width)).toBeLessThanOrEqual(1);
  await saveShot(page, info, "blocked-book-below-order");

  const rightOpenBox = await boxOf(page.locator('[data-dock-open-side="right"]'));
  await page.mouse.move(rightOpenBox.x + rightOpenBox.width / 2, rightOpenBox.y + rightOpenBox.height / 2, { steps: 10 });

  await expect(page.locator('[data-dock-preview="change"]')).toBeVisible();
  await expect(page.locator("[data-dock-preview-sub]")).toHaveCount(0);
  await expect(page.locator("[data-dock-open-side]")).toHaveCount(0);
  await saveShot(page, info, "slide-to-right-change");

  await page.mouse.up();
  await expect(page.locator("[data-dock-group]")).toHaveCount(3);
  const afterOrder = await boxOf(page.locator("[data-dock-group]").filter({ has: page.locator("#window-tab-order") }));
  const afterBook = await boxOf(page.locator("[data-dock-group]").filter({ has: page.locator("#window-tab-book") }));
  expect(afterBook.x).toBeGreaterThan(afterOrder.x + afterOrder.width);
  expect(Math.abs(afterBook.y - afterOrder.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(afterBook.height - afterOrder.height)).toBeLessThanOrEqual(1);
  await saveLayout(page);
  await pollSaved(() => savedGroupList(scenario).length).toBe(3);
  await saveShot(page, info, "after-right-split");
});

test("막힌 자리에 놓으면 배치가 바뀌지 않고 들어가는 자리는 기존 미리보기만 보인다", async ({ page, scenario }) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    chartWindow("cell-0"),
    simpleWindow("book", "book"),
    simpleWindow("screener", "scr"),
    orderWindow("order"),
  ];
  seedDock(scenario, windows, row(group("gChart", ["cell-0"]), row(group("gBook", ["book", "scr"]), group("gOrder", ["order"]), 0.45), 0.45));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const orderBox = await boxOf(page.locator('[data-dock-group="gOrder"]'));
  const bookTab = await boxOf(page.locator("#window-tab-book"));
  await page.mouse.move(bookTab.x + bookTab.width / 2, bookTab.y + bookTab.height / 2);
  await page.mouse.down();
  await page.mouse.move(orderBox.x + orderBox.width / 2, orderBox.y + orderBox.height - 80, { steps: 12 });
  await expect(page.locator('[data-dock-preview="blocked"]')).toHaveAttribute("data-dock-preview-scope", "group");
  await page.mouse.up();

  await expect(page.locator("[data-dock-group]")).toHaveCount(3);
  await expect(page.locator('[data-dock-group="gBook"] #window-tab-book')).toBeVisible();
  await expect(page.locator('[data-dock-group="gBook"] #window-tab-scr')).toBeVisible();
  await expect(page.locator('[data-dock-group="gOrder"] #window-tab-order')).toBeVisible();
  await expect(page.getByText(/높이 \d+px 부족 · 왼쪽·오른쪽 가능 · 가운데는 탭/).first()).toBeVisible();

  const scrTab = await boxOf(page.locator("#window-tab-scr"));
  await page.mouse.move(scrTab.x + scrTab.width / 2, scrTab.y + scrTab.height / 2);
  await page.mouse.down();
  await page.mouse.move(orderBox.x + orderBox.width / 2, orderBox.y + orderBox.height - 40, { steps: 12 });
  await expect(page.locator('[data-dock-preview="change"]')).toBeVisible();
  await expect(page.locator("[data-dock-preview-sub]")).toHaveCount(0);
  await expect(page.locator("[data-dock-open-side]")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator("[data-dock-group]")).toHaveCount(4);
});

test("화면 전체 가장자리와 좁은 오른쪽 아래 구석 묶음에서 막힘 안내가 작업 영역 밖으로 잘리지 않는다", async ({ page, scenario }, info) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    chartWindow("cell-0"),
    orderWindow("order"),
    simpleWindow("book", "book"),
    simpleWindow("program", "prog"),
  ];
  seedDock(
    scenario,
    windows,
    row(group("gChart", ["cell-0"]), row(group("gOrder", ["order"]), col(group("gBook", ["book"]), group("gProgram", ["prog"]), 0.85), 0.69), 0.5),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const wsBox = await boxOf(page.locator(".workspace"));
  const progBox = await boxOf(page.locator('[data-dock-group="gProgram"]'));
  expect(Math.round(progBox.width)).toBeLessThanOrEqual(210);
  expect(Math.round(progBox.height)).toBeLessThanOrEqual(130);

  const orderTab = await boxOf(page.locator("#window-tab-order"));
  await page.mouse.move(orderTab.x + orderTab.width / 2, orderTab.y + orderTab.height / 2);
  await page.mouse.down();

  await page.mouse.move(progBox.x + progBox.width / 2, wsBox.y + wsBox.height - 10, { steps: 12 });
  await expect(page.locator('[data-dock-preview="blocked"]')).toHaveAttribute("data-dock-preview-scope", "area");
  await expect(page.locator(".dock-drop-steps li")).toHaveCount(2);
  await assertCaptionInsideWorkspace(page, info, "clamp-area-edge");
  await saveShot(page, info, "clamp-area-edge");

  await page.mouse.move(progBox.x + progBox.width / 2, progBox.y + progBox.height - 26, { steps: 8 });
  await expect(page.locator('[data-dock-preview="blocked"]')).toHaveAttribute("data-dock-preview-scope", "group");
  await assertCaptionInsideWorkspace(page, info, "clamp-narrow-bottom-right");
  await saveShot(page, info, "clamp-narrow-bottom-right");

  await page.mouse.up();
});

test("여러 단계 묶음 나눔이 막힐 때도 안내 상자가 작업 영역 밖으로 잘리지 않는다", async ({ page, scenario }, info) => {
  seedMarketApis(scenario);
  const windows: LayoutWindow[] = [
    chartWindow("cell-0"),
    simpleWindow("screener", "scr"),
    simpleWindow("book", "book"),
    orderWindow("order"),
  ];
  seedDock(
    scenario,
    windows,
    row(
      col(row(group("gChart", ["cell-0"]), group("gScr", ["scr"]), 0.5), group("gBook", ["book"]), 0.25),
      group("gOrder", ["order"]),
      0.65,
    ),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const chartBox = await boxOf(page.locator('[data-dock-group="gChart"]'));
  const orderTab = await boxOf(page.locator("#window-tab-order"));
  await page.mouse.move(orderTab.x + orderTab.width / 2, orderTab.y + orderTab.height / 2);
  await page.mouse.down();
  await page.mouse.move(chartBox.x + chartBox.width / 2, chartBox.y + chartBox.height - 6, { steps: 12 });

  await expect(page.locator('[data-dock-preview="blocked"]')).toHaveAttribute("data-dock-preview-scope", "split");
  await expect(page.locator(".dock-drop-steps li")).toHaveCount(2);
  await expect(page.locator('.dock-drop-steps li[aria-current="step"]')).toHaveText("묶음 2개");
  await assertCaptionInsideWorkspace(page, info, "clamp-multi-level-split");
  await saveShot(page, info, "clamp-multi-level-split");

  await page.mouse.up();
});
