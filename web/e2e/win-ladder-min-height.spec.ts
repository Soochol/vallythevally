import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { minWindowSize } from "../src/layout/canvas/geometry";
import { contentMinSize, DOCK_TABS_HEIGHT } from "../src/layout/kinds";
import { DEFAULT_ORDER_SETTINGS, ORDER_SETTINGS_VERSION } from "../src/layout/windows/orderSettings";
import { DENSITY_SCALE, type Density } from "../src/persist/density";
import { cell, DEFAULT_LAYOUT_ID, expect, type Scenario } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, nxtTraded, ordersOn, pickLadderSpacing, pinQuote, SETTINGS, snapshot, test, tradingApi } from "./order-window";

type LadderTarget = "book" | "order";

const ISSUE_CANVAS_MIN_HEIGHT: Readonly<Record<LadderTarget, Readonly<Record<Density, number>>>> = {
  book: { nano: 351, micro: 415, ultra: 455, compact: 515, normal: 575, spacious: 655 },
  order: { nano: 403, micro: 467, ultra: 507, compact: 575, normal: 635, spacious: 715 },
};

const DENSITY_SLICES: readonly { readonly name: string; readonly densities: readonly Density[] }[] = [
  { name: "밀집 3단계", densities: ["nano", "micro", "ultra"] },
  { name: "기본·여유 3단계", densities: ["compact", "normal", "spacious"] },
];

const SLICE_LIMIT = 4;

const rootOf = (page: Page, kind: LadderTarget): Locator =>
  page.getByTestId(kind === "book" ? "book-window" : "order-window");

const ladderOf = (page: Page, kind: LadderTarget): Locator =>
  kind === "book" ? rootOf(page, kind).locator(".bk-ladder") : rootOf(page, kind).getByTestId("order-ladder");

const canvasFrame = (page: Page, kind: LadderTarget): Locator =>
  page.locator(`[data-canvas-window="${kind}"]`);

const dockGroup = (page: Page, groupId: string): Locator =>
  page.locator(`[data-dock-group="${groupId}"]`);

function seedMarket(scenario: Scenario): void {
  ordersOn(scenario);
  tradingApi(scenario);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 },
  });
}

function ladderWindowSpec(kind: LadderTarget): LayoutWindow {
  return kind === "book"
    ? { id: "book", link: "a", kind: "book" }
    : { id: "order", link: "a", kind: "order", venue: "krx" };
}

async function openCanvas(
  page: Page,
  scenario: Scenario,
  kind: LadderTarget,
  options: {
    readonly density?: Density;
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  } = {},
): Promise<void> {
  seedMarket(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ladderWindowSpec(kind),
  ];
  const rect = options.rect ?? { x: 0.4, y: 0.02, w: 0.3, h: 0.94 };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: { "cell-0": { x: 0.01, y: 0.02, w: 0.35, h: 0.5 }, [kind]: rect },
        order: ["cell-0", kind],
      },
    },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({
    ...scenario.documents.uiState(),
    placementMode: "canvas",
    orderSettings: { ...DEFAULT_ORDER_SETTINGS, version: ORDER_SETTINGS_VERSION, ladderDensity: options.density ?? "compact" },
  });
  await page.setViewportSize(options.viewport ?? { width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(rootOf(page, kind).getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
}

async function openDockColumn(
  page: Page,
  scenario: Scenario,
  kind: LadderTarget,
  options: {
    readonly density?: Density;
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly ratio?: number;
    readonly singleGroup?: boolean;
  } = {},
): Promise<void> {
  seedMarket(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ladderWindowSpec(kind),
  ];
  const root = options.singleGroup
    ? {
        kind: "split" as const,
        dir: "row" as const,
        ratio: 0.5,
        first: { kind: "group" as const, id: "g1", tabs: ["cell-0"], active: "cell-0" },
        second: { kind: "group" as const, id: "g2", tabs: [kind], active: kind },
      }
    : {
        kind: "split" as const,
        dir: "column" as const,
        ratio: options.ratio ?? 0.2,
        first: { kind: "group" as const, id: "g1", tabs: ["cell-0"], active: "cell-0" },
        second: { kind: "group" as const, id: "g2", tabs: [kind], active: kind },
      };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({
    ...scenario.documents.uiState(),
    placementMode: "dock",
    orderSettings: { ...DEFAULT_ORDER_SETTINGS, version: ORDER_SETTINGS_VERSION, ladderDensity: options.density ?? "compact" },
  });
  await page.setViewportSize(options.viewport ?? { width: 1440, height: 1080 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(rootOf(page, kind).getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
}

async function dragBy(page: Page, locator: Locator, dx: number, dy: number): Promise<void> {
  const box = (await locator.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

async function openSettingsPopover(page: Page, kind: LadderTarget): Promise<Locator> {
  await page.getByTestId(kind === "book" ? "book-settings-button" : "order-settings-button").click();
  const popover = page.getByTestId(kind === "book" ? "book-settings" : "order-settings");
  await expect(popover).toBeVisible();
  return popover;
}

async function pickDensityInSettings(page: Page, kind: LadderTarget, density: Density): Promise<void> {
  const popover = await openSettingsPopover(page, kind);
  await pickLadderSpacing(popover, density);
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(rootOf(page, kind)).toHaveAttribute("data-ladder-density", density);
}

async function measureLadder(page: Page, kind: LadderTarget) {
  return ladderOf(page, kind).evaluate((box) => {
    const style = getComputedStyle(box);
    const boxRect = box.getBoundingClientRect();
    const rows = [...box.querySelectorAll<HTMLElement>(".mw-lr")];
    const current = box.querySelector<HTMLElement>(".mw-lr[data-current]");
    const currentRect = current?.getBoundingClientRect() ?? null;
    const fullyVisible = rows.filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= boxRect.top - 0.5 && rect.bottom <= boxRect.bottom + 0.5;
    }).length;
    const topClipped = rows.filter((row) => row.getBoundingClientRect().top < boxRect.top - 0.5).length;
    const bottomClipped = rows.filter((row) => row.getBoundingClientRect().bottom > boxRect.bottom + 0.5).length;
    const currentCenter = currentRect ? currentRect.top + currentRect.height / 2 : null;
    const boxCenter = boxRect.top + boxRect.height / 2;
    return {
      overflowY: style.overflowY,
      scrollHeight: Math.round(box.scrollHeight),
      clientHeight: Math.round(box.clientHeight),
      scrollTop: Math.round(box.scrollTop),
      rowCount: rows.length,
      fullyVisible,
      topClipped,
      bottomClipped,
      currentVisible: currentRect !== null && currentRect.top >= boxRect.top - 0.5 && currentRect.bottom <= boxRect.bottom + 0.5,
      currentCenterOffset: currentCenter === null ? null : Math.round(Math.abs(currentCenter - boxCenter) * 10) / 10,
    };
  });
}

test("밀도 묶음이 DENSITY_SCALE 6단계를 빠짐없이 담는다", () => {
  for (const slice of DENSITY_SLICES) expect(slice.densities.length).toBeLessThanOrEqual(SLICE_LIMIT);
  expect(DENSITY_SLICES.flatMap((slice) => slice.densities)).toEqual(DENSITY_SCALE.map((spec) => spec.value));
});

for (const kind of ["book", "order"] as const) {
  for (const slice of DENSITY_SLICES) {
    test(`자유 배치 ${kind} 아래 가장자리 끌기가 ${slice.name}에서 20행 최소 높이에 멈추고 스크롤바 없이 20행이 모두 보인다`, async ({ page, scenario }) => {
      await openCanvas(page, scenario, kind, { density: slice.densities[0], viewport: { width: 1440, height: 960 } });
      const frame = canvasFrame(page, kind);

      for (const density of slice.densities) {
        if ((await rootOf(page, kind).getAttribute("data-ladder-density")) !== density) {
          await pickDensityInSettings(page, kind, density);
        }
        await dragBy(page, frame.locator('[data-resize-handle="s"]'), 0, -500);
        const expected = ISSUE_CANVAS_MIN_HEIGHT[kind][density];
        await expect.poll(async () => Math.round((await frame.boundingBox())!.height)).toBeGreaterThanOrEqual(expected - 2);
        const height = Math.round((await frame.boundingBox())!.height);
        expect(height, `${kind} ${density}`).toBe(minWindowSize(kind, density).h);
        expect(Math.abs(height - expected), `${kind} ${density} height=${height}`).toBeLessThanOrEqual(2);

        await expect.poll(async () => {
          const metrics = await measureLadder(page, kind);
          return metrics.scrollHeight <= metrics.clientHeight + 1 && metrics.fullyVisible === 20;
        }).toBe(true);
        const metrics = await measureLadder(page, kind);
        expect(["auto", "scroll"]).not.toContain(metrics.overflowY);
        expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
        expect(metrics.fullyVisible).toBe(20);
      }
    });

    test(`도킹 ${kind} 경계 끌기가 ${slice.name}에서 본문 최소 높이+탭 32px에 멈추고 스크롤바 없이 20행이 모두 보인다`, async ({ page, scenario }) => {
      await openDockColumn(page, scenario, kind, { density: slice.densities[0], viewport: { width: 1440, height: 1080 }, ratio: 0.2 });
      const pane = dockGroup(page, "g2");
      const divider = page.locator(".dock-divider").first();

      for (const density of slice.densities) {
        if ((await rootOf(page, kind).getAttribute("data-ladder-density")) !== density) {
          await pickDensityInSettings(page, kind, density);
        }
        await dragBy(page, divider, 0, 500);
        const expected = contentMinSize(kind, density).h + DOCK_TABS_HEIGHT;
        await expect.poll(async () => Math.round((await pane.boundingBox())!.height)).toBe(expected);

        await expect.poll(async () => {
          const metrics = await measureLadder(page, kind);
          return metrics.scrollHeight <= metrics.clientHeight + 1 && metrics.fullyVisible === 20;
        }).toBe(true);
        const metrics = await measureLadder(page, kind);
        expect(["auto", "scroll"]).not.toContain(metrics.overflowY);
        expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
        expect(metrics.fullyVisible).toBe(20);
      }
    });
  }
}

test("자유 배치에서 호가 간격을 넓히면 자동 확장되며 아래 공간이 모자라면 위로 올라오고 좁히면 높이를 유지한다", async ({ page, scenario }) => {
  await openCanvas(page, scenario, "book", {
    density: "compact",
    viewport: { width: 1440, height: 900 },
    rect: { x: 0.4, y: 0.35, w: 0.25, h: 0.63 },
  });
  const frame = canvasFrame(page, "book");
  const stage = page.locator("[data-canvas-stage]");
  await dragBy(page, frame.locator('[data-resize-handle="s"]'), 0, -400);
  await expect.poll(async () => Math.round((await frame.boundingBox())!.height)).toBe(516);

  const stageBox = (await stage.boundingBox())!;
  const header = frame.locator('[data-window-header="book"]');
  const beforeMove = (await frame.boundingBox())!;
  await dragBy(page, header, 0, Math.round(stageBox.y + stageBox.height - (beforeMove.y + beforeMove.height)));
  await expect.poll(async () => {
    const box = (await frame.boundingBox())!;
    return Math.round(stageBox.y + stageBox.height - (box.y + box.height));
  }).toBeLessThanOrEqual(2);
  const bottomAnchored = (await frame.boundingBox())!;

  await pickDensityInSettings(page, "book", "spacious");
  await expect.poll(async () => Math.round((await frame.boundingBox())!.height)).toBe(656);
  const widened = (await frame.boundingBox())!;
  expect(widened.y).toBeLessThan(bottomAnchored.y - 100);
  expect(widened.y + widened.height).toBeLessThanOrEqual(stageBox.y + stageBox.height + 1);

  await pickDensityInSettings(page, "book", "compact");
  await expect.poll(async () => Math.round((await frame.boundingBox())!.height)).toBe(656);
});

test("도킹 세로 분할에서 호가 간격을 넓히면 같은 열 이웃을 줄여 호가창을 키우고 좁히면 높이를 유지한다", async ({ page, scenario }) => {
  await openDockColumn(page, scenario, "book", {
    density: "compact",
    viewport: { width: 1440, height: 1080 },
    ratio: 0.42,
  });
  const chartPane = dockGroup(page, "g1");
  const bookPane = dockGroup(page, "g2");
  const beforeChartH = Math.round((await chartPane.boundingBox())!.height);
  const beforeBookH = Math.round((await bookPane.boundingBox())!.height);
  expect(beforeBookH).toBeLessThan(680);

  await pickDensityInSettings(page, "book", "spacious");
  await expect.poll(async () => Math.round((await bookPane.boundingBox())!.height)).toBe(680);
  const afterChartH = Math.round((await chartPane.boundingBox())!.height);
  expect(afterChartH).toBeLessThan(beforeChartH);
  expect(beforeChartH - afterChartH).toBe(680 - beforeBookH);

  await pickDensityInSettings(page, "book", "compact");
  await expect.poll(async () => Math.round((await bookPane.boundingBox())!.height)).toBe(680);
});

for (const kind of ["book", "order"] as const) {
  test(`작은 자유 배치 작업 영역에서 ${kind} 창은 스크롤바 없이 현재가를 가운데에 두고 위아래를 대칭으로 자른다`, async ({ page, scenario }) => {
    await openCanvas(page, scenario, kind, {
      density: "compact",
      viewport: { width: 1440, height: 460 },
      rect: { x: 0.4, y: 0, w: 0.3, h: 1 },
    });
    const stageBox = (await page.locator("[data-canvas-stage]").boundingBox())!;
    const frameBox = (await canvasFrame(page, kind).boundingBox())!;
    expect(frameBox.height).toBeLessThanOrEqual(stageBox.height + 1);

    await expect.poll(async () => {
      const metrics = await measureLadder(page, kind);
      return metrics.scrollHeight > metrics.clientHeight && metrics.currentVisible && (metrics.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);
    const metrics = await measureLadder(page, kind);
    expect(["auto", "scroll"]).not.toContain(metrics.overflowY);
    expect(metrics.topClipped).toBeGreaterThan(0);
    expect(metrics.bottomClipped).toBeGreaterThan(0);
    expect(Math.abs(metrics.topClipped - metrics.bottomClipped)).toBeLessThanOrEqual(1);
  });

  test(`낮은 도킹 열에서 ${kind} 창은 스크롤바 없이 현재가를 가운데에 두고 위아래를 대칭으로 자른다`, async ({ page, scenario }) => {
    await openDockColumn(page, scenario, kind, {
      density: "compact",
      viewport: { width: 1440, height: 460 },
      singleGroup: true,
    });
    await expect.poll(async () => {
      const metrics = await measureLadder(page, kind);
      return metrics.scrollHeight > metrics.clientHeight && metrics.currentVisible && (metrics.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);
    const metrics = await measureLadder(page, kind);
    expect(["auto", "scroll"]).not.toContain(metrics.overflowY);
    expect(metrics.topClipped).toBeGreaterThan(0);
    expect(metrics.bottomClipped).toBeGreaterThan(0);
    expect(Math.abs(metrics.topClipped - metrics.bottomClipped)).toBeLessThanOrEqual(1);
  });
}

test("자유 배치 최소 폭은 10호가 200px(연동·비연동 모두 설정 버튼·종목 줄 안 잘림), 호가주문 280px이다", async ({ page, scenario }) => {
  seedMarket(scenario);
  nxtTraded(scenario, true);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ladderWindowSpec("book"),
    { id: "book-unlinked", link: null, kind: "book", symbol: CODE },
    ladderWindowSpec("order"),
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0.01, y: 0.02, w: 0.2, h: 0.4 },
          book: { x: 0.22, y: 0.02, w: 0.24, h: 0.7 },
          "book-unlinked": { x: 0.48, y: 0.02, w: 0.24, h: 0.7 },
          order: { x: 0.73, y: 0.02, w: 0.26, h: 0.8 },
        },
        order: ["cell-0", "book", "book-unlinked", "order"],
      },
    },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({
    ...scenario.documents.uiState(),
    placementMode: "canvas",
    orderSettings: { ...DEFAULT_ORDER_SETTINGS, version: ORDER_SETTINGS_VERSION, ladderDensity: "compact" },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const linkedFrame = canvasFrame(page, "book");
  const unlinkedFrame = page.locator('[data-canvas-window="book-unlinked"]');
  await expect(linkedFrame.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(unlinkedFrame.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(rootOf(page, "order").getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);

  await dragBy(page, linkedFrame.locator('[data-resize-handle="e"]'), -400, 0);
  await expect.poll(async () => Math.round((await linkedFrame.boundingBox())!.width)).toBe(200);

  const frameBox = (await linkedFrame.boundingBox())!;
  const headBox = (await linkedFrame.getByTestId("market-symbol-head").boundingBox())!;
  const gearBox = (await linkedFrame.getByTestId("book-settings-button").boundingBox())!;
  expect(headBox.x).toBeGreaterThanOrEqual(frameBox.x - 0.5);
  expect(headBox.x + headBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width + 0.5);
  expect(gearBox.width).toBeGreaterThanOrEqual(24);
  expect(gearBox.x).toBeGreaterThanOrEqual(frameBox.x);
  expect(gearBox.x + gearBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width + 0.5);

  await dragBy(page, unlinkedFrame.locator('[data-resize-handle="e"]'), -400, 0);
  await expect.poll(async () => Math.round((await unlinkedFrame.boundingBox())!.width)).toBe(200);
  await expect(unlinkedFrame.getByTestId("market-symbol-nxt")).toBeHidden();
  await expect(unlinkedFrame.locator(".mw-head-rate")).toBeHidden();

  const unlinkedBox = (await unlinkedFrame.boundingBox())!;
  const unlinkedNameBox = (await unlinkedFrame.getByTestId("market-symbol-name").boundingBox())!;
  const unlinkedPrice = unlinkedFrame.getByTestId("market-symbol-price");
  const unlinkedPriceBox = (await unlinkedPrice.boundingBox())!;
  const unlinkedGearBox = (await unlinkedFrame.getByTestId("book-settings-button").boundingBox())!;
  expect(unlinkedNameBox.width).toBeGreaterThan(20);
  expect(unlinkedNameBox.x).toBeGreaterThanOrEqual(unlinkedBox.x - 0.5);
  expect(unlinkedPriceBox.x + unlinkedPriceBox.width).toBeLessThanOrEqual(unlinkedGearBox.x + 0.5);
  expect(await unlinkedPrice.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(unlinkedGearBox.width).toBeGreaterThanOrEqual(24);
  expect(unlinkedGearBox.x).toBeGreaterThanOrEqual(unlinkedBox.x);
  expect(unlinkedGearBox.x + unlinkedGearBox.width).toBeLessThanOrEqual(unlinkedBox.x + unlinkedBox.width + 0.5);

  const orderFrame = canvasFrame(page, "order");
  await dragBy(page, orderFrame.locator('[data-resize-handle="e"]'), -400, 0);
  await expect.poll(async () => Math.round((await orderFrame.boundingBox())!.width)).toBe(280);
});

for (const kind of ["book", "order"] as const) {
  test(`20행보다 큰 ${kind} 창에서는 남는 여백이 합계 줄 아래·상태 줄 위에 놓인다`, async ({ page, scenario }) => {
    await openCanvas(page, scenario, kind, {
      density: "compact",
      viewport: { width: 1440, height: 900 },
      rect: { x: 0.4, y: 0.02, w: 0.3, h: 0.94 },
    });
    const root = rootOf(page, kind);
    const rootBox = (await root.boundingBox())!;
    const lastRowBox = (await root.locator(".mw-lr").last().boundingBox())!;
    const footerBox = (await root.getByTestId(kind === "book" ? "book-totals" : "order-totals").boundingBox())!;
    const statusBox = (await root.getByTestId(kind === "book" ? "book-status-slot" : "order-status-slot").boundingBox())!;

    expect(Math.abs(footerBox.y - (lastRowBox.y + lastRowBox.height))).toBeLessThanOrEqual(1);
    expect(statusBox.y - (footerBox.y + footerBox.height)).toBeGreaterThan(20);
    expect(Math.abs(statusBox.y + statusBox.height - (rootBox.y + rootBox.height))).toBeLessThanOrEqual(1);
  });
}
