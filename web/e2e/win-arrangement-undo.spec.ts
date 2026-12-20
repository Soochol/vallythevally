import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { parsePlacement } from "../src/layout/placement";
import { windowId } from "../src/layout/kinds";
import { drawings, mirror } from "./drawing-probe";
import { canvasWindow, cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, test, type Scenario, windowHeaderById } from "./harness";
import { runCommand } from "./fixtures/layout-commands";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const area = (page: Page) => page.getByRole("main", { name: "작업 영역" });
const notice = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const savedPlacement = (scenario: Scenario) => parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement);
const savedCanvas = (scenario: Scenario) => savedPlacement(scenario).canvas;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}

function seedCanvas(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "IDX:001", venue: null, period: "D", chartSettings: SETTINGS },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  const canvas = { rects: { "cell-0": { x: 0.04, y: 0.04, w: 0.45, h: 0.54 }, watchlist: { x: 0.62, y: 0.04, w: 0.32, h: 0.54 } }, order: ["cell-0", "watchlist"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
}

async function open(page: Page) {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function moveWindow(page: Page, id: string, dx: number, dy: number) {
  const header = await boxOf(windowHeaderById(page, id));
  await page.mouse.move(header.x + 18, header.y + header.height / 2);
  await page.mouse.down();
  await page.mouse.move(header.x + 18 + dx, header.y + header.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}

test("캔버스에서 창을 옮긴 뒤 Ctrl+Z로 되돌리고 Ctrl+Shift+Z·Ctrl+Y로 다시 한다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  const frame = canvasWindow(page, "cell-0");
  const original = savedCanvas(scenario);
  const before = await boxOf(frame);
  await moveWindow(page, "cell-0", 100, 50);
  await expect.poll(async () => (await boxOf(frame)).x).not.toBe(before.x);
  const movedBox = await boxOf(frame);
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedCanvas(scenario)?.rects[windowId("cell-0")]?.x).not.toBe(0.04);
  const moved = savedCanvas(scenario);

  await page.keyboard.press("Control+z");
  await expect(notice(page, "배치를 되돌렸습니다")).toBeVisible();
  expect(await boxOf(frame)).toEqual(before);
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedCanvas(scenario)).toEqual(original);

  await page.keyboard.press("Control+Shift+z");
  await expect(notice(page, "배치를 다시 했습니다")).toBeVisible();
  expect(await boxOf(frame)).toEqual(movedBox);
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedCanvas(scenario)).toEqual(moved);

  await page.keyboard.press("Control+z");
  expect(await boxOf(frame)).toEqual(before);
  await page.keyboard.press("Control+y");
  expect(await boxOf(frame)).toEqual(movedBox);
});

test("캔버스 창 크기를 바꾼 뒤 Ctrl+Z로 크기가 돌아온다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  const frame = canvasWindow(page, "cell-0");
  const before = await boxOf(frame);
  const handle = await boxOf(frame.locator('[data-resize-handle="se"]'));
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 80, handle.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await boxOf(frame)).width).toBeGreaterThan(before.width + 20);
  await page.keyboard.press("Control+z");
  await expect(notice(page, "배치를 되돌렸습니다")).toBeVisible();
  expect(await boxOf(frame)).toEqual(before);
});

test("차트 칸 안의 Ctrl+Z는 드로잉만 지우고 배치는 그대로다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const chart = (await chartOf(cell(page)).boundingBox())!;
  await cell(page).focus();
  await page.keyboard.press("T");
  await page.mouse.move(chart.x + chart.width * 0.35, chart.y + chart.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(chart.x + chart.width * 0.55, chart.y + chart.height * 0.35, { steps: 12 });
  await page.mouse.up();
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);
  await moveWindow(page, "watchlist", -60, 40);
  const arranged = await boxOf(canvasWindow(page, "watchlist"));
  await cell(page).focus();
  await page.keyboard.press("Control+z");
  await pollSaved(async () => (await drawings(scenario)).length).toBe(0);
  await expect.poll(async () => (await mirror(page)).length).toBe(0);
  expect(await boxOf(canvasWindow(page, "watchlist"))).toEqual(arranged);
  await expect(notice(page, "배치를 되돌렸습니다")).toHaveCount(0);
});

test("입력 칸의 Ctrl+Z는 브라우저가 맡고 배치는 그대로다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  await moveWindow(page, "watchlist", -60, 40);
  const arranged = await boxOf(canvasWindow(page, "watchlist"));
  await page.keyboard.press("/");
  const search = page.getByRole("dialog", { name: "종목 검색", exact: true });
  const input = search.getByRole("combobox").or(search.getByRole("textbox")).first();
  await input.fill("삼성");
  await input.press("Control+z");
  await expect(notice(page, "배치를 되돌렸습니다")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await boxOf(canvasWindow(page, "watchlist"))).toEqual(arranged);
});

test("기록이 없으면 알림만 보이고 배치는 그대로다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  const before = await boxOf(canvasWindow(page, "watchlist"));
  await windowHeaderById(page, "watchlist").focus();
  await page.keyboard.press("Control+z");
  await expect(notice(page, "되돌릴 배치 변경이 없습니다")).toBeVisible();
  await page.keyboard.press("Control+y");
  await expect(notice(page, "다시 할 배치 변경이 없습니다")).toBeVisible();
  expect(await boxOf(canvasWindow(page, "watchlist"))).toEqual(before);
});

test("창을 끄는 중의 Ctrl+Z는 배치를 되돌리지 않고 이어 놓으면 정상으로 옮겨진다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  const frame = canvasWindow(page, "watchlist");
  const before = await boxOf(frame);
  const header = await boxOf(windowHeaderById(page, "watchlist"));
  await page.mouse.move(header.x + 18, header.y + header.height / 2);
  await page.mouse.down();
  await page.mouse.move(header.x - 40, header.y + header.height / 2 + 60, { steps: 10 });
  await page.keyboard.press("Control+z");
  await expect(page.locator("[data-canvas-stage]")).toHaveAttribute("data-canvas-dragging", "");
  await page.mouse.up();
  await expect.poll(async () => (await boxOf(frame)).x).not.toBe(before.x);
  await expect(notice(page, "배치를 되돌렸습니다")).toHaveCount(0);
});

test("명령 찾기의 배치 다시 하기는 되돌린 배치를 다시 하고 없으면 알린다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await open(page);
  const frame = canvasWindow(page, "cell-0");
  const before = await boxOf(frame);
  await runCommand(page, "배치 다시 하기");
  await expect(notice(page, "다시 할 배치 변경이 없습니다")).toBeVisible();
  await moveWindow(page, "cell-0", 100, 50);
  const moved = await boxOf(frame);
  await page.keyboard.press("Control+z");
  expect(await boxOf(frame)).toEqual(before);
  await runCommand(page, "배치 다시 하기");
  await expect.poll(() => boxOf(frame)).toEqual(moved);
  await expect(area(page)).toBeVisible();
});

for (const { command, returnsTo } of [{ command: "가지런히 놓기", returnsTo: "moved" }, { command: "배치 되돌리기", returnsTo: "original" }] as const) {
  test(`차트 칸에서 /로 연 명령 찾기의 ${command} 뒤에도 Ctrl+Z가 배치를 되돌린다`, async ({ page, scenario }) => {
    seedCanvas(scenario);
    await open(page);
    const frame = canvasWindow(page, "cell-0");
    const original = await boxOf(frame);
    await moveWindow(page, "cell-0", 100, 50);
    await moveWindow(page, "cell-0", 40, 30);
    const moved = await boxOf(frame);
    await cell(page).focus();
    await page.keyboard.press("/");
    const dialog = page.getByRole("dialog", { name: "종목 검색" });
    await dialog.getByRole("combobox").fill(`> ${command}`);
    await expect(dialog.getByRole("option", { name: new RegExp(`^${command}`) })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(() => boxOf(frame)).not.toEqual(moved);
    await expect(windowHeaderById(page, "cell-0")).toBeFocused();
    await page.keyboard.press("Control+z");
    await expect(notice(page, "배치를 되돌렸습니다")).toBeVisible();
    await expect.poll(() => boxOf(frame)).toEqual({ moved, original }[returnsTo]);
  });
}
