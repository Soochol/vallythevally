import type { Locator, Page, TestInfo } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { listGroups } from "../src/layout/dock/tree";
import { parsePlacement, type DockNode, type Rect } from "../src/layout/placement";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, type Scenario, saveLayout } from "./harness";
import { grabPoint } from "./window-grab";
import { expectNothingToUndo } from "./fixtures/layout-commands";

test.use({ viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const LINE_SETTINGS = { ...SETTINGS, style: "line" };
const CAPTURE_SHOTS = process.env.VALLY_E2E_SCREENSHOTS === "1";

type Point = { x: number; y: number };
type SeedFloat = { window: string; rect: Rect } | { id: string; tabs: string[]; active: string; rect: Rect };

const chart = (id: string, link: "a" | "b" | null, symbol: string, period: Period = "D", chartSettings = SETTINGS): LayoutWindow => ({ id, link, kind: "chart", symbol, venue: "combined", period, chartSettings });
const group = (id: string, tabs: string[]): DockNode => ({ kind: "group", id, tabs, active: tabs[0]! } as DockNode);
const row = (first: DockNode, second: DockNode, ratio = 0.5): DockNode => ({ kind: "split", dir: "row", ratio, first, second });
const column = (first: DockNode, second: DockNode, ratio = 0.5): DockNode => ({ kind: "split", dir: "column", ratio, first, second });

const CHARTS = [chart("cell-0", "a", "005930"), chart("cell-1", "b", "000660", "W", LINE_SETTINGS), chart("cell-2", null, "035420")];
const SIDE: LayoutWindow[] = [{ id: "watchlist", link: null, kind: "watchlist" }, { id: "screener", link: null, kind: "screener" }];
const TWO_GROUPS = row(group("g1", ["cell-0", "cell-1", "cell-2"]), group("g2", ["watchlist", "screener"]));
const TAB_FOCUS_INSET = 2;
const FLOAT_RECT: Rect = { x: 0.45, y: 0.12, w: 0.3, h: 0.42 };

function seed(scenario: Scenario, windows: LayoutWindow[], root: DockNode, floats: SeedFloat[] = []) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

async function open(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}

const centerOf = (box: { x: number; y: number; width: number; height: number }): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const tabButton = (page: Page, id: string) => page.locator(`#window-tab-${id}`);
const tabSlot = (page: Page, id: string) => page.locator(`[data-tab-window="${id}"]`);
const dockGroup = (page: Page, id: string) => page.locator(`[data-dock-group="${id}"]`);
const stripOf = (page: Page, id: string) => dockGroup(page, id).locator(".dock-tabs");
const scrollerOf = (page: Page, id: string) => dockGroup(page, id).locator("[data-tab-scroll]");
const slotOf = (page: Page, id: string) => dockGroup(page, id).locator("[data-tab-slot]");
const floatFrame = (page: Page, activeWindowId: string) => page.locator(`[data-dock-float="${activeWindowId}"]`);
const floatFrameById = (page: Page, floatId: string) => page.locator(`[data-dock-float-id="${floatId}"]`);
const floatHead = (page: Page, activeWindowId: string) => page.locator(`[data-window-header="${activeWindowId}"]`);
const preview = (page: Page) => page.locator("[data-dock-preview]");
const landingStatus = (page: Page) => page.locator(".workspace > [role=status]");
const ghost = (page: Page) => page.locator("[data-dock-ghost]");
const menu = (page: Page) => page.getByRole("menu", { name: "창 배치" });
const closeDrop = (page: Page) => page.getByRole("dialog", { name: /닫기 확인$/ });

async function pressTabClose(page: Page, id: string) {
  await tabSlot(page, id).hover();
  await tabSlot(page, id).locator(".dock-tab-close").click();
}

async function closeTab(page: Page, id: string) {
  await pressTabClose(page, id);
  await closeDrop(page).getByRole("button").click();
  await expect(tabSlot(page, id)).toHaveCount(0);
}
const tabOrder = (page: Page, id: string) => dockGroup(page, id).locator("[role=tab]").evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset.windowId));
const floatTabOrder = (frame: Locator) => frame.locator("[role=tab]").evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset.windowId));

const savedLayout = (scenario: Scenario) => scenario.documents.layout(DEFAULT_LAYOUT_ID);
const savedDock = (scenario: Scenario) => parsePlacement(savedLayout(scenario).placement).dock;
const savedGroups = (scenario: Scenario) => Object.fromEntries(listGroups(savedDock(scenario)?.root ?? group("none", [])).map((node) => [node.id, node.tabs.map(String)]));
const savedFloats = (scenario: Scenario) => savedDock(scenario)?.floats.map((float) => float.active) ?? [];
const savedFloatTabs = (scenario: Scenario) => savedDock(scenario)?.floats.map((float) => float.tabs.map(String)) ?? [];

async function shot(page: Page, info: TestInfo, name: string) {
  if (CAPTURE_SHOTS) await page.screenshot({ path: info.outputPath(name) });
}

async function pickUp(page: Page, id: string): Promise<Point> {
  const resting = centerOf(await boxOf(tabButton(page, id)));
  await page.mouse.move(resting.x, resting.y);
  const point = centerOf(await boxOf(tabButton(page, id)));
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  return point;
}

const dragTo = (page: Page, point: Point) => page.mouse.move(point.x, point.y, { steps: 12 });

async function floatTabGrip(page: Page, id: string): Promise<Point> {
  const head = centerOf(await boxOf(floatHead(page, id)));
  await page.mouse.move(head.x, head.y);
  return centerOf(await boxOf(tabButton(page, id)));
}

const floatEmptyHeadGrip = (page: Page, id: string): Promise<Point> => grabPoint(floatHead(page, id));

async function dragFloatEmptyHeadTo(page: Page, id: string, target: Point, before?: () => Promise<void>) {
  const from = await floatEmptyHeadGrip(page, id);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await dragTo(page, target);
  await before?.();
  await page.mouse.up();
}

async function dragFloatTabTo(page: Page, id: string, target: Point, before?: () => Promise<void>) {
  const from = await floatTabGrip(page, id);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await dragTo(page, target);
  await before?.();
  await page.mouse.up();
}

const settleScroll = (scroller: Locator) => scroller.evaluate((element) => new Promise<void>((resolve) => {
  let last = element.scrollLeft;
  let still = 0;
  const frame = () => {
    still = element.scrollLeft === last ? still + 1 : 0;
    last = element.scrollLeft;
    if (still >= 6) resolve();
    else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}));

const translateX = (locator: Locator) => locator.evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41);

async function transformTransition(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const properties = style.transitionProperty.split(", ");
    const durations = style.transitionDuration.split(", ");
    const index = properties.indexOf("transform");
    return index < 0 ? null : parseFloat(durations[index % durations.length]!) * (durations[index % durations.length]!.endsWith("ms") ? 1 : 1000);
  });
}

test.describe("메뉴", () => {
  test("탭을 우클릭하면 크게 보기·띄우기·복제·닫기 네 항목만 나온다", async ({ page, scenario }, info) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await tabButton(page, "cell-1").click({ button: "right" });
    await expect(menu(page).getByRole("menuitem")).toHaveCount(4);
    await expect(menu(page).locator("[data-menu-label]")).toHaveText(["크게 보기", "띄우기", "복제", "닫기"]);
    await shot(page, info, "menu-open.png");
  });

  test("탭에서 Shift+F10을 눌러도 같은 네 항목이 나온다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await tabButton(page, "watchlist").focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu(page).locator("[data-menu-label]")).toHaveText(["크게 보기", "띄우기", "복제", "닫기"]);
  });

  test("차트 복제는 같은 종목·봉 주기·차트 설정·연동 그룹의 차트를 바로 오른쪽 탭으로 만들어 고르고 배치 되돌리기 한 번으로 지운다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await tabButton(page, "cell-1").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: /^복제/ }).click();
    await saveLayout(page);
    await pollSaved(() => savedLayout(scenario).windows.length).toBe(6);
    const windows = savedLayout(scenario).windows;
    const source = windows.find((window) => window.id === "cell-1");
    const copy = windows.find((window) => window.kind === "chart" && !CHARTS.some((original) => original.id === window.id));
    expect(copy).toMatchObject({ kind: "chart", symbol: "000660", period: "W", link: "b" });
    expect(copy?.kind === "chart" && source?.kind === "chart" ? copy.chartSettings : null).toEqual(source?.kind === "chart" ? source.chartSettings : undefined);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-0", "cell-1", copy!.id, "cell-2"]);
    await expect(tabButton(page, copy!.id)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+z");
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-0", "cell-1", "cell-2"]);
    await pollSaved(() => savedLayout(scenario).windows.length).toBe(5);
    await expectNothingToUndo(page);
  });
});

test.describe("떠 있는 창 머리", () => {
  const floating = (scenario: Scenario) => seed(scenario, [...CHARTS, ...SIDE], row(group("g1", ["cell-0", "cell-1", "cell-2"]), group("g2", ["watchlist"])), [{ window: "screener", rect: FLOAT_RECT }]);
  const GROUPS = { g1: ["cell-0", "cell-1", "cell-2"], g2: ["watchlist"] };

  async function expectMovedOnly(page: Page, scenario: Scenario, target: Point, byTab = false) {
    const before = savedDock(scenario)!.floats[0]!.rect;
    const drag = byTab ? dragFloatTabTo : dragFloatEmptyHeadTo;
    await drag(page, "screener", target, async () => {
      await expect(preview(page)).toHaveCount(0);
      await expect(ghost(page)).toHaveCount(0);
    });
    await saveLayout(page);
    await pollSaved(() => savedDock(scenario)!.floats[0]!.rect).not.toEqual(before);
    expect(savedFloats(scenario)).toEqual(["screener"]);
    expect(savedGroups(scenario)).toEqual(GROUPS);
    await expect(floatFrame(page, "screener")).toBeVisible();
    await expect(preview(page)).toHaveCount(0);
  }

  test("묶음 가운데에 끌어 놓아도 창은 떠 있고 묶음은 그대로다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    await expectMovedOnly(page, scenario, centerOf(await boxOf(dockGroup(page, "g1"))));
  });

  test("묶음 가장자리에 끌어 놓아도 창은 떠 있고 묶음은 그대로다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    const box = await boxOf(dockGroup(page, "g1"));
    await expectMovedOnly(page, scenario, { x: box.x + 6, y: box.y + box.height / 2 });
  });

  test("머리의 빈 곳을 도킹 탭 줄이나 다른 떠 있는 창 탭 줄에 끌어 놓아도 창은 떠 있고 붙지 않는다", async ({ page, scenario }) => {
    seed(
      scenario,
      [...CHARTS, ...SIDE],
      row(group("g1", ["cell-0", "cell-1"]), group("g2", ["watchlist"])),
      [
        { id: "f1", tabs: ["screener"], active: "screener", rect: { x: 0.45, y: 0.12, w: 0.28, h: 0.38 } },
        { id: "f2", tabs: ["cell-2"], active: "cell-2", rect: { x: 0.52, y: 0.48, w: 0.3, h: 0.38 } },
      ],
    );
    await open(page);
    await dragFloatEmptyHeadTo(page, "screener", centerOf(await boxOf(stripOf(page, "g1"))), async () => {
      await expect(slotOf(page, "g1")).toHaveCount(0);
      await expect(ghost(page)).toHaveCount(0);
    });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-2"], ["screener"]]);
    expect(savedGroups(scenario)).toEqual({ g1: ["cell-0", "cell-1"], g2: ["watchlist"] });

    await dragFloatEmptyHeadTo(page, "cell-2", centerOf(await boxOf(floatHead(page, "screener"))), async () => {
      await expect(floatFrame(page, "screener").locator("[data-tab-slot]")).toHaveCount(0);
      await expect(ghost(page)).toHaveCount(0);
    });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["screener"], ["cell-2"]]);
  });

  test("떠 있는 창 탭을 도킹 묶음의 몸통 가운데나 가장자리에 끌어 놓아도 붙거나 나뉘지 않고 이동만 한다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    const box = await boxOf(dockGroup(page, "g1"));
    await expectMovedOnly(page, scenario, centerOf(box), true);
    await expectMovedOnly(page, scenario, { x: box.x + 6, y: box.y + box.height / 2 }, true);
  });

  test("Shift를 누르고 끌어 놓아도 창은 떠 있고 묶음은 그대로다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    const target = centerOf(await boxOf(dockGroup(page, "g1")));
    const from = await floatEmptyHeadGrip(page, "screener");
    const before = savedDock(scenario)!.floats[0]!.rect;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.keyboard.down("Shift");
    await dragTo(page, target);
    await expect(preview(page)).toHaveCount(0);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await saveLayout(page);
    await pollSaved(() => savedDock(scenario)!.floats[0]!.rect).not.toEqual(before);
    expect(savedFloats(scenario)).toEqual(["screener"]);
    expect(savedGroups(scenario)).toEqual(GROUPS);
  });

  test("붙이기 단추는 띄우기 전 묶음으로 돌려놓는다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await tabButton(page, "screener").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: /^띄우기/ }).click();
    await saveLayout(page);
    await pollSaved(() => savedFloats(scenario)).toEqual(["screener"]);
    await page.getByRole("button", { name: "조건검색 붙이기" }).click();
    await saveLayout(page);
    await pollSaved(() => savedFloats(scenario)).toEqual([]);
    expect(savedGroups(scenario)).toEqual({ g1: ["cell-0", "cell-1", "cell-2"], g2: ["watchlist", "screener"] });
  });

  for (const { name, tabs } of [{ name: "탭 하나", tabs: ["screener"] }, { name: "탭 둘", tabs: ["cell-2", "screener"] }]) {
    test(`${name}인 떠 있는 창이 오른쪽 아래 끝까지 걸쳐도 붙이기 단추가 화면 안에서 눌린다`, async ({ page, scenario }) => {
      seed(
        scenario,
        [...CHARTS, ...SIDE],
        group("g1", ["cell-0", "cell-1", "watchlist", ...(tabs.includes("cell-2") ? [] : ["cell-2"])]),
        [{ id: "f1", tabs, active: "screener", rect: { x: 0.99, y: 0.99, w: 0.5, h: 0.5 } }],
      );
      await open(page);
      const attach = page.getByRole("button", { name: "조건검색 붙이기" });
      await expect(attach).toBeInViewport({ ratio: 1 });
      const size = await boxOf(attach);
      expect(size.width).toBe(size.height);
      await attach.click();
      await saveLayout(page);
      await pollSaved(() => savedFloats(scenario)).toEqual([]);
    });
  }

  test("작업 영역 가장자리 8px 안으로 끌면 가장자리에 달라붙는다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    const area = await boxOf(page.getByRole("main", { name: "작업 영역" }));
    const frame = floatFrame(page, "screener");
    const start = await boxOf(frame);
    const from = await floatEmptyHeadGrip(page, "screener");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await dragTo(page, { x: from.x + (area.x + 5 - start.x), y: from.y });
    await expect.poll(async () => (await boxOf(frame)).x).toBeCloseTo(area.x, 0);
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedDock(scenario)!.floats[0]!.rect.x).toBe(0);
    expect((await boxOf(frame)).x).toBeCloseTo(area.x, 0);
  });

  test("떠 있는 창 탭을 도킹 묶음 탭 줄의 두 탭 사이에 끌어 놓으면 그 자리에 들어가 선택된다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    const first = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    const between = { x: (first.x + first.width + second.x) / 2, y: first.y + first.height / 2 };
    await dragFloatTabTo(page, "screener", between);
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-0", "screener", "cell-1", "cell-2"]);
    expect(savedFloats(scenario)).toEqual([]);
    await expect(tabButton(page, "screener")).toHaveAttribute("aria-selected", "true");
    await expect(floatFrame(page, "screener")).toHaveCount(0);
  });

  test("떠 있는 창 탭을 다른 떠 있는 창 탭 줄에 끌어 놓으면 한 창으로 합쳐지고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
    seed(
      scenario,
      [...CHARTS, ...SIDE],
      row(group("g1", ["cell-0", "cell-1"]), group("g2", ["watchlist"])),
      [
        { id: "f1", tabs: ["screener"], active: "screener", rect: { x: 0.14, y: 0.16, w: 0.34, h: 0.42 } },
        { id: "f2", tabs: ["cell-2"], active: "cell-2", rect: { x: 0.56, y: 0.24, w: 0.32, h: 0.42 } },
      ],
    );
    await open(page);
    const targetTab = await boxOf(tabSlot(page, "screener"));
    await dragFloatTabTo(page, "cell-2", { x: targetTab.x + targetTab.width + 24, y: targetTab.y + targetTab.height / 2 });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["screener", "cell-2"]]);
    const saved = savedDock(scenario)!.floats[0]!;
    expect(saved.active).toBe("cell-2");
    await expect(tabButton(page, "cell-2")).toHaveAttribute("aria-selected", "true");
    expect(await floatTabOrder(floatFrameById(page, saved.id))).toEqual(["screener", "cell-2"]);

    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const reloaded = floatFrameById(page, saved.id);
    await expect(reloaded).toBeVisible();
    expect(await floatTabOrder(reloaded)).toEqual(["screener", "cell-2"]);
    await expect(tabButton(page, "cell-2")).toHaveAttribute("aria-selected", "true");
    expect(savedDock(scenario)!.floats).toEqual([saved]);
  });

  test("떠 있는 창은 끄는 동안 더 깊은 그림자를 띄우고 놓으면 원래 그림자로 돌아온다", async ({ page, scenario }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    floating(scenario);
    await open(page);
    const float = floatFrame(page, "screener");
    const shadow = () => float.evaluate((element) => getComputedStyle(element).boxShadow);
    const resting = await shadow();
    expect(resting).not.toBe("none");
    const from = await floatTabGrip(page, "screener");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await dragTo(page, { x: from.x - 40, y: from.y + 40 });
    await expect(float).toHaveAttribute("data-dragging", "");
    expect(await shadow()).not.toBe(resting);
    await page.mouse.up();
    await expect(float).not.toHaveAttribute("data-dragging");
    expect(await shadow()).toBe(resting);
  });

  test("떠 있는 창 탭을 탭 줄 위로 끌면 점선 빈자리·슬롯·이름표가 보이고 벗어나면 복귀하며 Esc로 취소된다", async ({ page, scenario }, info) => {
    floating(scenario);
    await open(page);
    const beforeRect = savedDock(scenario)!.floats[0]!.rect;
    const first = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    const between = { x: (first.x + first.width + second.x) / 2, y: first.y + first.height / 2 };
    const body = centerOf(await boxOf(dockGroup(page, "g1")));

    const from = await floatTabGrip(page, "screener");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await dragTo(page, between);

    const dragged = floatFrame(page, "screener");
    await expect(dragged).toHaveAttribute("data-leaving", "");
    await expect(slotOf(page, "g1")).toHaveCount(1);
    await expect(ghost(page)).toBeVisible();
    await expect.poll(() => translateX(tabSlot(page, "cell-1"))).toBeGreaterThan(0);
    const leavingStyle = () => dragged.evaluate((el) => {
      const style = getComputedStyle(el);
      const child = el.firstElementChild ? getComputedStyle(el.firstElementChild) : null;
      return { outlineStyle: style.outlineStyle, backgroundColor: style.backgroundColor, boxShadow: style.boxShadow, childVisibility: child?.visibility ?? null };
    });
    await expect.poll(leavingStyle).toEqual({ outlineStyle: "dashed", backgroundColor: "rgba(0, 0, 0, 0)", boxShadow: "none", childVisibility: "hidden" });
    await shot(page, info, "float-attach-mid-drag.png");

    await dragTo(page, body);
    await expect(dragged).not.toHaveAttribute("data-leaving", "");
    await expect(slotOf(page, "g1")).toHaveCount(0);
    await expect(ghost(page)).toHaveCount(0);

    await dragTo(page, between);
    await expect(dragged).toHaveAttribute("data-leaving", "");
    await expect(slotOf(page, "g1")).toHaveCount(1);

    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(slotOf(page, "g1")).toHaveCount(0);
    await expect(dragged).not.toHaveAttribute("data-leaving", "");
    expect(savedFloats(scenario)).toEqual(["screener"]);
    expect(savedDock(scenario)!.floats[0]!.rect).toEqual(beforeRect);
    await expectNothingToUndo(page);
  });

  test("겹쳐 있는 앞쪽 창이 가린 뒤쪽 탭 줄에는 붙지 않고 맨 앞 창 탭 줄에만 붙는다", async ({ page, scenario }) => {
    seed(
      scenario,
      [...CHARTS, ...SIDE],
      column(group("g2", ["watchlist"]), group("g1", ["cell-0"]), 0.5),
      [
        { id: "f1", tabs: ["cell-2"], active: "cell-2", rect: { x: 0.08, y: 0.34, w: 0.38, h: 0.36 } },
        { id: "f2", tabs: ["screener"], active: "screener", rect: { x: 0.05, y: 0.16, w: 0.44, h: 0.52 } },
        { id: "f3", tabs: ["cell-1"], active: "cell-1", rect: { x: 0.58, y: 0.16, w: 0.3, h: 0.38 } },
      ],
    );
    await open(page);

    const f2Box = await boxOf(floatFrameById(page, "f2"));
    const g1Strip = await boxOf(stripOf(page, "g1"));
    const occludedG1 = { x: f2Box.x + f2Box.width / 2, y: g1Strip.y + g1Strip.height / 2 };
    await dragFloatTabTo(page, "cell-1", occludedG1, async () => {
      await expect(slotOf(page, "g1")).toHaveCount(0);
    });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-2"], ["screener"], ["cell-1"]]);

    const f1Head = await boxOf(floatFrameById(page, "f1").locator(".window-head"));
    const occludedF1 = { x: f2Box.x + f2Box.width / 2, y: f1Head.y + f1Head.height / 2 };
    await dragFloatTabTo(page, "cell-1", occludedF1, async () => {
      await expect(floatFrameById(page, "f1").locator("[data-tab-slot]")).toHaveCount(0);
    });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-2"], ["screener"], ["cell-1"]]);

    const f2Tab = await boxOf(tabSlot(page, "screener"));
    await dragFloatTabTo(page, "cell-1", { x: f2Tab.x + f2Tab.width + 20, y: f2Tab.y + f2Tab.height / 2 });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-2"], ["screener", "cell-1"]]);
  });

  test("멀티탭 떠 있는 창은 빈 머리 이동·탭 따로 띄우기·탭 개별 닫기·붙이기로 모든 탭을 원래 묶음에 돌려보낸다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, chart("cell-3", null, "005930"), ...SIDE], row(group("g1", ["cell-0", "cell-1", "cell-2", "cell-3"]), group("g2", ["watchlist", "screener"])));
    await open(page);
    await tabButton(page, "cell-1").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: /^띄우기/ }).click();
    await saveLayout(page);
    await pollSaved(() => savedFloats(scenario)).toEqual(["cell-1"]);

    for (const nextId of ["screener", "cell-2", "cell-3"] as const) {
      const lastId = nextId === "screener" ? "cell-1" : nextId === "cell-2" ? "screener" : "cell-2";
      const target = await boxOf(tabSlot(page, lastId));
      await pickUp(page, nextId);
      await dragTo(page, { x: target.x + target.width + 20, y: target.y + target.height / 2 });
      await page.mouse.up();
    }
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-1", "screener", "cell-2", "cell-3"]]);

    const beforeMove = savedDock(scenario)!.floats[0]!.rect;
    const area = await boxOf(page.getByRole("main", { name: "작업 영역" }));
    await dragFloatEmptyHeadTo(page, "cell-3", { x: area.x + area.width * 0.68, y: area.y + area.height * 0.28 });
    await saveLayout(page);
    await pollSaved(() => savedDock(scenario)!.floats[0]!.rect).not.toEqual(beforeMove);
    expect(savedFloatTabs(scenario)).toEqual([["cell-1", "screener", "cell-2", "cell-3"]]);

    await dragFloatTabTo(page, "cell-3", { x: area.x + area.width * 0.25, y: area.y + area.height * 0.65 }, async () => {
      await expect(ghost(page)).toBeVisible();
    });
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-1", "screener", "cell-2"], ["cell-3"]]);

    await closeTab(page, "cell-2");
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-1", "screener"], ["cell-3"]]);

    const attach = page.getByRole("button", { name: "조건검색 붙이기" });
    await expect(attach).toBeInViewport({ ratio: 1 });
    await attach.click();
    await saveLayout(page);
    await pollSaved(() => savedFloatTabs(scenario)).toEqual([["cell-3"]]);
    expect(savedGroups(scenario)).toEqual({ g1: ["cell-0", "cell-1"], g2: ["watchlist", "screener"] });
  });

  test("멀티탭 떠 있는 창은 탭별 최소 폭·높이 가운데 큰 값 아래로 줄어들지 않는다", async ({ page, scenario }) => {
    seed(
      scenario,
      [chart("cell-0", "a", "005930"), chart("cell-1", null, "000660"), { id: "watchlist", link: null, kind: "watchlist" }],
      group("g1", ["cell-0"]),
      [{ id: "f1", tabs: ["cell-1", "watchlist"], active: "cell-1", rect: { x: 0.2, y: 0.15, w: 0.4, h: 0.5 } }],
    );
    await open(page);
    const frame = floatFrameById(page, "f1");
    const handle = await boxOf(frame.locator('[data-resize-handle="se"]'));
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await dragTo(page, { x: handle.x - 450, y: handle.y - 350 });
    await page.mouse.up();
    await expect(page.getByText("280×208보다 작게 줄일 수 없습니다").first()).toBeVisible();
    const box = await boxOf(frame);
    expect(Math.round(box.width)).toBe(280);
    expect(Math.round(box.height)).toBe(208);
  });

  test("떠 있는 창을 탭 줄에 붙인 뒤 Ctrl+Z 한 번이면 원래 떠 있는 자리와 크기로 돌아간다", async ({ page, scenario }) => {
    floating(scenario);
    await open(page);
    const beforeRect = savedDock(scenario)!.floats[0]!.rect;
    const first = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    await dragFloatTabTo(page, "screener", { x: (first.x + first.width + second.x) / 2, y: first.y + first.height / 2 });
    await saveLayout(page);
    await pollSaved(() => savedFloats(scenario)).toEqual([]);
    expect(savedGroups(scenario).g1).toEqual(["cell-0", "screener", "cell-1", "cell-2"]);

    await page.keyboard.press("Control+z");
    await saveLayout(page);
    await pollSaved(() => savedFloats(scenario)).toEqual(["screener"]);
    expect(savedDock(scenario)!.floats[0]!.rect).toEqual(beforeRect);
    expect(savedGroups(scenario)).toEqual(GROUPS);
    await expectNothingToUndo(page);
  });

  test("마지막으로 도킹된 창 탭을 떠 있는 창 탭 줄로 끌면 막히고 경고를 보인다", async ({ page, scenario }) => {
    seed(
      scenario,
      [chart("cell-0", "a", "005930"), { id: "screener", link: null, kind: "screener" }],
      group("g1", ["cell-0"]),
      [{ id: "f1", tabs: ["screener"], active: "screener", rect: FLOAT_RECT }],
    );
    await open(page);
    await floatTabGrip(page, "screener");
    const targetTab = await boxOf(tabSlot(page, "screener"));
    await pickUp(page, "cell-0");
    await dragTo(page, { x: targetTab.x + targetTab.width + 20, y: targetTab.y + targetTab.height / 2 });
    await expect(preview(page)).toHaveAttribute("data-dock-preview", "blocked");
    await expect(preview(page).locator("[data-dock-preview-label]")).toHaveText("마지막으로 도킹된 창은 띄울 수 없습니다");
    await expect(floatFrameById(page, "f1").locator("[data-tab-slot]")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.getByText("마지막으로 도킹된 창은 띄울 수 없습니다").first()).toBeVisible();
    expect(savedGroups(scenario)).toEqual({ g1: ["cell-0"] });
    expect(savedFloatTabs(scenario)).toEqual([["screener"]]);
  });

  test("옛 floats 형식({ window, rect })이 저장돼 있어도 저장된 자리와 크기로 열린다", async ({ page, scenario }) => {
    const legacyRect: Rect = { x: 0.42, y: 0.15, w: 0.32, h: 0.44 };
    seed(scenario, [...CHARTS, ...SIDE], row(group("g1", ["cell-0", "cell-1", "cell-2"]), group("g2", ["watchlist"])), [{ window: "screener", rect: legacyRect }]);
    await open(page);
    const area = await boxOf(page.getByRole("main", { name: "작업 영역" }));
    const frame = floatFrame(page, "screener");
    await expect(frame).toBeVisible();
    await expect(tabButton(page, "screener")).toHaveAttribute("aria-selected", "true");
    const box = await boxOf(frame);
    expect(box.x - area.x).toBeCloseTo(legacyRect.x * area.width, 0);
    expect(box.y - area.y).toBeCloseTo(legacyRect.y * area.height, 0);
    expect(box.width).toBeCloseTo(legacyRect.w * area.width, 0);
    expect(box.height).toBeCloseTo(legacyRect.h * area.height, 0);
  });

  test("비활성 떠 있는 차트 탭을 끌다 취소하거나 제자리에 놓아도 활성 차트와 앞뒤 순서가 안 바뀌고 마지막 탭을 닫으면 남은 탭으로 초점이 옮겨간다", async ({ page, scenario }) => {
    seed(
      scenario,
      [chart("cell-0", "a", "005930"), chart("cell-1", null, "000660"), ...SIDE],
      group("g1", ["cell-0"]),
      [
        { id: "f1", tabs: ["watchlist", "cell-1"], active: "watchlist", rect: { x: 0.08, y: 0.14, w: 0.34, h: 0.45 } },
        { id: "f2", tabs: ["screener"], active: "screener", rect: { x: 0.56, y: 0.14, w: 0.34, h: 0.45 } },
      ],
    );
    await open(page);
    await expect(tabButton(page, "cell-0")).toHaveAttribute("data-active-cell", "");
    await expect(tabButton(page, "cell-1")).not.toHaveAttribute("data-active-cell", "");
    await expect(floatFrameById(page, "f1")).toHaveCSS("z-index", "1");
    await expect(floatFrameById(page, "f2")).toHaveCSS("z-index", "2");

    const inactive = await boxOf(tabButton(page, "cell-1"));
    await page.mouse.move(inactive.x + inactive.width / 2, inactive.y + inactive.height / 2);
    await page.mouse.down();
    await dragTo(page, { x: inactive.x + inactive.width / 2 + 24, y: inactive.y + inactive.height / 2 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(tabButton(page, "cell-0")).toHaveAttribute("data-active-cell", "");
    await expect(tabButton(page, "cell-1")).not.toHaveAttribute("data-active-cell", "");
    await expect(floatFrameById(page, "f1")).toHaveCSS("z-index", "1");
    await expect(floatFrameById(page, "f2")).toHaveCSS("z-index", "2");

    await page.mouse.move(inactive.x + inactive.width / 2, inactive.y + inactive.height / 2);
    await page.mouse.down();
    await dragTo(page, { x: inactive.x + inactive.width / 2 + 10, y: inactive.y + inactive.height / 2 });
    await page.mouse.up();
    await expect(tabButton(page, "cell-0")).toHaveAttribute("data-active-cell", "");
    await expect(tabButton(page, "cell-1")).not.toHaveAttribute("data-active-cell", "");
    await expect(floatFrameById(page, "f1")).toHaveCSS("z-index", "1");
    await expect(floatFrameById(page, "f2")).toHaveCSS("z-index", "2");

    await floatTabGrip(page, "screener");
    await closeTab(page, "screener");
    await expect(floatFrameById(page, "f2")).toHaveCount(0);
    await expect(page.locator('[role="tab"][aria-selected="true"]:focus')).toHaveCount(1);
  });
});

test.describe("탭 줄", () => {
  test("탭의 ×는 아래 물방울에서 한 번 더 눌러야 닫히고 두 번 누르기·Esc·바깥 누르기로는 닫히지 않는다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const close = tabSlot(page, "screener").locator(".dock-tab-close");

    await tabSlot(page, "screener").hover();
    await close.dblclick();
    await expect(closeDrop(page)).toBeVisible();
    await expect(tabSlot(page, "screener")).toHaveCount(1);
    const confirm = closeDrop(page).getByRole("button", { name: "조건검색 닫기", exact: true });
    await expect(confirm).toBeFocused();
    await expect.poll(async () => {
      const mark = await boxOf(close);
      const drop = await boxOf(closeDrop(page));
      return drop.y >= mark.y + mark.height && Math.abs(centerOf(drop).x - centerOf(mark).x) <= 1;
    }).toBe(true);

    await page.keyboard.press("Escape");
    await expect(closeDrop(page)).toHaveCount(0);
    await expect(close).toBeFocused();

    await close.press("Enter");
    await expect(confirm).toBeFocused();
    await tabButton(page, "cell-0").click();
    await expect(closeDrop(page)).toHaveCount(0);
    await expect(tabSlot(page, "screener")).toHaveCount(1);

    await pressTabClose(page, "screener");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(tabSlot(page, "screener")).toHaveCount(0);
    await expect(closeDrop(page)).toHaveCount(0);
    await expect(tabButton(page, "watchlist")).toBeFocused();
  });

  test("자기 줄에서 끌면 끄는 탭이 포인터를 따라가고 넘은 탭이 비켜서며 빈자리를 보이고 놓으면 순서가 저장되어 새로고침 뒤에도 남는다", async ({ page, scenario }, info) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const first = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    const start = await pickUp(page, "cell-0");
    const dx = second.width / 2 + 40;
    await dragTo(page, { x: start.x + dx, y: start.y });
    await expect(tabSlot(page, "cell-0")).toHaveAttribute("data-lifted", "");
    await expect(slotOf(page, "g1")).toHaveCount(1);
    await expect(ghost(page)).toHaveCount(0);
    await expect(preview(page)).toHaveCount(0);
    await expect.poll(async () => (await boxOf(tabSlot(page, "cell-1"))).x).toBeCloseTo(first.x, 0);
    expect((await boxOf(tabSlot(page, "cell-0"))).x).toBeCloseTo(first.x + dx, 0);
    await shot(page, info, "reorder-mid-drag.png");
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-1", "cell-0", "cell-2"]);
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    expect(await tabOrder(page, "g1")).toEqual(["cell-1", "cell-0", "cell-2"]);
  });

  test("놓는 순간 비켜 있던 탭은 전환 없이 그 자리에 그대로 있다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const first = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    const start = await pickUp(page, "cell-0");
    await dragTo(page, { x: start.x + second.width / 2 + 40, y: start.y });
    await expect.poll(async () => (await boxOf(tabSlot(page, "cell-1"))).x).toBeCloseTo(first.x, 0);
    const settled = await boxOf(tabSlot(page, "cell-1"));
    await page.mouse.up();
    expect((await boxOf(tabSlot(page, "cell-1"))).x).toBeCloseTo(settled.x, 0);
    expect(await tabOrder(page, "g1")).toEqual(["cell-1", "cell-0", "cell-2"]);
  });

  test("끄는 탭은 겹친 뒤쪽 탭보다 위에 그려진다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const second = await boxOf(tabSlot(page, "cell-1"));
    const start = await pickUp(page, "cell-0");
    await dragTo(page, { x: start.x + 30, y: start.y });
    const stacked = await page.evaluate(({ x, y }) => [...new Set(document.elementsFromPoint(x, y).flatMap((element) => element.closest<HTMLElement>("[data-tab-window]")?.dataset.tabWindow ?? []))], { x: second.x + 8, y: second.y + second.height / 2 });
    expect(stacked).toEqual(["cell-0", "cell-1"]);
    await page.mouse.up();
  });

  for (const { reducedMotion, durations } of [{ reducedMotion: "no-preference", durations: [120] }, { reducedMotion: "reduce", durations: [] }] as const) {
    test(`움직임 설정이 ${reducedMotion}이면 놓은 탭이 미끄러지는 시간은 ${durations[0] ?? 0}ms다`, async ({ page, scenario }) => {
      await page.emulateMedia({ reducedMotion });
      await page.addInitScript(() => {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (keyframes, options) {
          if (this instanceof HTMLElement && this.dataset.tabWindow && typeof options === "object") document.documentElement.dataset.glides = [document.documentElement.dataset.glides, options.duration].filter(Boolean).join(",");
          return animate.call(this, keyframes, options);
        };
      });
      seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
      await open(page);
      const second = await boxOf(tabSlot(page, "cell-1"));
      const start = await pickUp(page, "cell-0");
      await dragTo(page, { x: start.x + second.width / 2 + 20, y: start.y });
      await page.mouse.up();
      await expect(tabButton(page, "cell-0")).toBeFocused();
      await saveLayout(page);
      await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-1", "cell-0", "cell-2"]);
      expect(await page.evaluate(() => document.documentElement.dataset.glides ?? "")).toBe(durations.join(","));
    });
  }

  test("맨 위 묶음의 탭 줄 안에서 세로로 더 움직여도 순서 바꾸기로만 동작한다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const strip = await boxOf(stripOf(page, "g1"));
    const first = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    const button = await boxOf(tabButton(page, "cell-0"));
    const start = { x: button.x + button.width / 2, y: button.y + button.height - 3 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await dragTo(page, { x: start.x + 10, y: strip.y + 2 });
    await expect(slotOf(page, "g1")).toHaveCount(1);
    await expect(preview(page)).toHaveCount(0);
    await dragTo(page, { x: start.x + second.x - first.x, y: strip.y + 2 });
    await expect(preview(page)).toHaveCount(0);
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-1", "cell-0", "cell-2"]);
    expect(Object.keys(savedGroups(scenario)).sort()).toEqual(["g1", "g2"]);
  });

  test("끄는 중 Esc를 누르면 탭 순서와 배치 기록이 그대로다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const original = await boxOf(tabSlot(page, "cell-0"));
    const second = await boxOf(tabSlot(page, "cell-1"));
    const start = await pickUp(page, "cell-0");
    await dragTo(page, { x: start.x + second.width / 2 + 40, y: start.y });
    await expect(slotOf(page, "g1")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(slotOf(page, "g1")).toHaveCount(0);
    expect(await tabOrder(page, "g1")).toEqual(["cell-0", "cell-1", "cell-2"]);
    await expect.poll(async () => (await boxOf(tabSlot(page, "cell-0"))).x).toBeCloseTo(original.x, 0);
    expect(savedGroups(scenario).g1).toEqual(["cell-0", "cell-1", "cell-2"]);
    await expectNothingToUndo(page);
  });

  test("다른 묶음의 탭 줄로 끌면 그 줄의 탭이 비켜서고 두 탭 사이에 놓으면 보인 자리에 들어간다", async ({ page, scenario }, info) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const watchlist = await boxOf(tabSlot(page, "watchlist"));
    const screener = await boxOf(tabSlot(page, "screener"));
    const start = await pickUp(page, "cell-0");
    const between = { x: (watchlist.x + watchlist.width + screener.x) / 2 - 10, y: watchlist.y + watchlist.height / 2 };
    await dragTo(page, between);
    await expect(slotOf(page, "g2")).toHaveCount(1);
    await expect(ghost(page)).toBeVisible();
    await expect(preview(page)).toHaveCount(0);
    await expect.poll(() => translateX(tabSlot(page, "screener"))).toBeGreaterThan(0);
    await expect.poll(() => translateX(tabSlot(page, "watchlist"))).toBe(0);
    await shot(page, info, "cross-strip-mid-drag.png");
    expect(start.x).toBeLessThan(between.x);
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario)).toEqual({ g1: ["cell-1", "cell-2"], g2: ["watchlist", "cell-0", "screener"] });
  });

  test("줄이 넘칠 때 다른 묶음의 탭을 줄 끝에 대고 있으면 가려진 탭 쪽으로 스크롤되고 그 자리에 놓을 수 있다", async ({ page, scenario }) => {
    const many = Array.from({ length: 8 }, (_, index) => chart(`cell-${index}`, index === 0 ? "a" : null, "005930"));
    seed(scenario, [...many, ...SIDE], row(group("g1", many.map((window) => window.id)), group("g2", ["watchlist", "screener"]), 0.22));
    await open(page);
    const scroller = scrollerOf(page, "g1");
    await expect.poll(() => scroller.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(100);
    expect(await scroller.evaluate((element) => element.scrollLeft)).toBe(0);
    await pickUp(page, "watchlist");
    const view = await boxOf(scroller);
    await dragTo(page, { x: view.x + view.width - 8, y: view.y + view.height / 2 });
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(60);
    await dragTo(page, { x: view.x + view.width - 70, y: view.y + view.height / 2 });
    await settleScroll(scroller);
    await expect(slotOf(page, "g1")).toHaveCount(1);
    const before = (await tabOrder(page, "g1")) as string[];
    const slotLeft = await slotOf(page, "g1").evaluate((element) => new DOMMatrixReadOnly((element as HTMLElement).style.transform).m41);
    const tabStarts = await scroller.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>("[data-tab-window]"), (tab) => tab.offsetLeft));
    const left = await scroller.evaluate((element) => element.scrollLeft);
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1?.length).toBe(9);
    const after = savedGroups(scenario).g1!;
    const index = after.indexOf("watchlist");
    expect(index).toBeGreaterThan(1);
    expect(after.filter((id) => id !== "watchlist")).toEqual(before);
    expect(index).toBe(tabStarts.filter((start) => start < slotLeft).length);
    expect(left).toBeGreaterThan(60);
  });

  test("줄이 넘칠 때 자기 탭을 줄 끝에 대고 있으면 양쪽으로 끝까지 스크롤되고 그 자리에 놓인다", async ({ page, scenario }) => {
    const many = Array.from({ length: 8 }, (_, index) => chart(`cell-${index}`, index === 0 ? "a" : null, "005930"));
    const ids = many.map((window) => window.id);
    seed(scenario, [...many, ...SIDE], row(group("g1", ids), group("g2", ["watchlist", "screener"]), 0.22));
    await open(page);
    const scroller = scrollerOf(page, "g1");
    const hiddenAfter = () => scroller.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft);
    await expect.poll(hiddenAfter).toBeGreaterThan(100);
    const view = await boxOf(scroller);
    await pickUp(page, "cell-0");
    await dragTo(page, { x: view.x + view.width - 4, y: view.y + view.height / 2 });
    await expect.poll(hiddenAfter).toBeLessThanOrEqual(16);
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual([...ids.slice(1), "cell-0"]);
    await settleScroll(scroller);
    await pickUp(page, "cell-0");
    await dragTo(page, { x: view.x + 4, y: view.y + view.height / 2 });
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeLessThanOrEqual(1);
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(ids);
  });

  test("접혀 들어온 탭은 순서를 바꿀 수 없고 놓으면 이유를 알린다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    seed(scenario, [...CHARTS, ...SIDE], row(group("g1", ["cell-0"]), row(group("g2", ["cell-1"]), row(group("g3", ["watchlist", "screener"]), group("g4", ["cell-2"])))));
    await open(page);
    await expect.poll(() => tabOrder(page, "g3")).toEqual(["watchlist", "screener", "cell-2"]);
    const before = savedGroups(scenario);
    const scroller = scrollerOf(page, "g3");
    await tabButton(page, "cell-2").scrollIntoViewIfNeeded();
    await settleScroll(scroller);
    const view = await boxOf(scroller);
    await pickUp(page, "cell-2");
    await dragTo(page, { x: view.x + 4, y: view.y + view.height / 2 });
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeLessThanOrEqual(1);
    await expect(slotOf(page, "g3")).toHaveCount(1);
    await page.mouse.up();
    await expect(page.getByText("자리가 좁아 접혀 들어온 탭과는 순서를 바꿀 수 없습니다").first()).toBeVisible();
    expect(await tabOrder(page, "g3")).toEqual(["watchlist", "screener", "cell-2"]);
    expect(savedGroups(scenario)).toEqual(before);
  });

  test("띄울 수 있는 탭을 줄 밖으로 끌면 Shift를 누르고 놓을 때 창이 뜬다", async ({ page, scenario }, info) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await pickUp(page, "cell-0");
    const body = centerOf(await boxOf(dockGroup(page, "g1")));
    await dragTo(page, body);
    await expect(ghost(page)).toBeVisible();
    await expect(preview(page)).toHaveCount(0);
    await shot(page, info, "detach-hint.png");
    await page.keyboard.down("Shift");
    await expect(preview(page)).toHaveAttribute("data-dock-preview", "change");
    await expect(preview(page)).toHaveText("");
    await expect(landingStatus(page)).toHaveText("띄우기");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await saveLayout(page);
    await pollSaved(() => savedFloats(scenario)).toEqual(["cell-0"]);
    expect(savedGroups(scenario).g1).toEqual(["cell-1", "cell-2"]);
  });

  test("탭을 다른 묶음 몸통의 가장자리로 끌면 나뉜다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const box = await boxOf(dockGroup(page, "g2"));
    await pickUp(page, "cell-0");
    await dragTo(page, { x: box.x + 24, y: box.y + box.height / 2 });
    await expect(landingStatus(page)).toContainText("왼쪽에 나눠 놓기");
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => Object.keys(savedGroups(scenario)).length).toBe(3);
    expect(Object.values(savedGroups(scenario)).some((tabs) => tabs.length === 1 && tabs[0] === "cell-0")).toBe(true);
    expect(savedGroups(scenario).g2).toEqual(["watchlist", "screener"]);
  });

  test("탭을 다른 묶음 몸통 가운데로 끌면 그 묶음의 탭으로 들어간다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await pickUp(page, "cell-0");
    await dragTo(page, centerOf(await boxOf(dockGroup(page, "g2"))));
    await expect(landingStatus(page)).toHaveText("이 묶음에 탭으로 넣기");
    await page.mouse.up();
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario)).toEqual({ g1: ["cell-1", "cell-2"], g2: ["watchlist", "screener", "cell-0"] });
  });

  test("묶음 몸통의 위쪽 선에 가까이 가면 화면 전체 위에 나눠 놓기 단계가 나온다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const box = await boxOf(dockGroup(page, "g2"));
    const strip = await boxOf(stripOf(page, "g2"));
    await pickUp(page, "cell-0");
    await dragTo(page, { x: box.x + box.width / 2, y: strip.y + strip.height + 2 });
    await expect(landingStatus(page)).toHaveText("화면 전체 위에 나눠 놓기");
    await page.mouse.up();
    const rootDirection = () => { const root = savedDock(scenario)?.root; return root?.kind === "split" ? root.dir : null; };
    await saveLayout(page);
    await pollSaved(rootDirection).toBe("column");
    const root = savedDock(scenario)!.root;
    expect(root.kind === "split" && root.first.kind === "group" ? root.first.tabs : null).toEqual(["cell-0"]);
  });

  test("모든 밀도에서 첫 탭은 창 본문과 같은 왼쪽 여백에서 시작하고 위쪽 경계선에 붙는다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    for (const density of ["nano", "micro", "ultra", "compact", "normal", "spacious"] as const) {
      await page.evaluate((value) => {
        document.documentElement.dataset.density = value;
      }, density);
      const group = await boxOf(dockGroup(page, "g1"));
      const tab = await boxOf(tabSlot(page, "cell-0"));
      const bodyPad = await dockGroup(page, "g1").evaluate((element) => parseFloat(getComputedStyle(element).getPropertyValue("--win-pad-x")));
      expect(Math.round(tab.x - group.x), `${density} 왼쪽 여백`).toBe(bodyPad - TAB_FOCUS_INSET);
      expect(Math.round(tab.y - group.y), `${density} 위쪽 여백`).toBe(0);
    }
  });

  test("Alt+←·Alt+→는 탭 순서를 한 칸씩 바꾼다", async ({ page, scenario }) => {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    await tabButton(page, "cell-1").click();
    await page.keyboard.press("Alt+ArrowLeft");
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-1", "cell-0", "cell-2"]);
    await page.keyboard.press("Alt+ArrowRight");
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g1).toEqual(["cell-0", "cell-1", "cell-2"]);
  });
});

test.describe("움직임", () => {
  async function shiftedTransition(page: Page, scenario: Scenario) {
    seed(scenario, [...CHARTS, ...SIDE], TWO_GROUPS);
    await open(page);
    const second = await boxOf(tabSlot(page, "cell-1"));
    const start = await pickUp(page, "cell-0");
    await dragTo(page, { x: start.x + second.width / 2 + 40, y: start.y });
    await expect(slotOf(page, "g1")).toHaveCount(1);
    const duration = await transformTransition(tabSlot(page, "cell-1"));
    const lifted = await transformTransition(tabSlot(page, "cell-0"));
    await page.mouse.up();
    return { duration, lifted };
  }

  test("움직임 줄이기가 아니면 비키는 전환은 120ms 이하이고 들린 탭에는 전환이 없다", async ({ page, scenario }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const { duration, lifted } = await shiftedTransition(page, scenario);
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(120);
    expect(lifted ?? 0).toBe(0);
  });

  test("움직임 줄이기이면 탭이 비키는 전환이 없다", async ({ page, scenario }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { duration, lifted } = await shiftedTransition(page, scenario);
    expect(duration ?? 0).toBe(0);
    expect(lifted ?? 0).toBe(0);
  });
});

for (const tabs of [["cell-0"], ["cell-0", "cell-1"]]) {
  test(`도킹된 창 ${tabs.length}개 묶음에서 종목명을 끌면 보던 창이 다른 묶음으로 옮겨지고 누르면 종목 목록이 열린다`, async ({ page, scenario }) => {
    seed(scenario, [...CHARTS.slice(0, tabs.length), ...SIDE], row(group("g1", tabs), group("g2", ["watchlist", "screener"])));
    await open(page);
    const name = page.locator('[data-inline-symbol-trigger="cell-0"]');
    await name.click();
    await expect(page.getByTestId("inline-symbol-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("inline-symbol-popover")).toHaveCount(0);

    const from = centerOf(await boxOf(name));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await dragTo(page, centerOf(await boxOf(scrollerOf(page, "g2"))));
    await expect(slotOf(page, "g2")).toBeVisible();
    await page.mouse.up();
    await expect(page.locator("html")).not.toHaveClass(/dock-dragging/);
    await expect.poll(() => tabOrder(page, "g2")).toContain("cell-0");
    await expect(page.getByTestId("inline-symbol-popover")).toHaveCount(0);
    await saveLayout(page);
    await pollSaved(() => savedGroups(scenario).g2).toContain("cell-0");
  });
}

test("떠 있는 창은 종목명을 끌면 붙지 않고 옮겨진다", async ({ page, scenario }) => {
  seed(scenario, [...CHARTS.slice(0, 2), ...SIDE], row(group("g1", ["cell-0"]), group("g2", ["watchlist", "screener"])), [{ window: "cell-1", rect: FLOAT_RECT }]);
  await open(page);
  const before = await boxOf(floatFrame(page, "cell-1"));
  const from = centerOf(await boxOf(page.locator('[data-inline-symbol-trigger="cell-1"]')));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await dragTo(page, { x: from.x - 90, y: from.y + 70 });
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/dock-dragging/);
  const after = await boxOf(floatFrame(page, "cell-1"));
  expect(Math.abs(after.x - before.x + 90)).toBeLessThanOrEqual(12);
  expect(Math.abs(after.y - before.y - 70)).toBeLessThanOrEqual(12);
  await expect(page.getByTestId("inline-symbol-popover")).toHaveCount(0);
});
