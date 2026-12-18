import type { Page } from "@playwright/test";
import { cell, chartOf, expect, type Scenario } from "./harness";
import type { Drawing } from "../src/api/generated/Drawing";
import { DRAWING_PREFS_VERSION } from "../src/chart/drawings/prefs";

export function withDrawingRail(scenario: Scenario) {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({
    ...state,
    drawing: { ...scenario.documents.uiPrefs().drawing, version: DRAWING_PREFS_VERSION, toolbarHidden: false },
    revision: state.revision + 1,
  });
}

export interface Mirror { id: string; tool: string; panel?: string; pane?: number; selected: boolean; points: ({ x: number; y: number } | null)[]; handles: { x: number; y: number }[]; texts: string[] }

export async function mirror(page: Page, n = 1): Promise<Mirror[]> {
  const json = await chartOf(cell(page, n)).locator(".drawing-mirror").getAttribute("data-drawings");
  return JSON.parse(json ?? "[]");
}

export async function settledMirror(page: Page, n = 1): Promise<Mirror[]> {
  let last = "";
  await expect.poll(async () => {
    const now = JSON.stringify(await mirror(page, n));
    const same = now === last;
    last = now;
    return same;
  }).toBe(true);
  return mirror(page, n);
}

export const drawings = async (scenario: Scenario): Promise<Drawing[]> => scenario.documents.drawings("IDX:001");

export async function open(page: Page) {
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
}

export const drawingDock = (page: Page) => page.getByRole("navigation", { name: "드로잉 도구" });

export async function expandDock(page: Page) {
  const bar = drawingDock(page);
  const select = bar.getByRole("button", { name: "선택 도구", exact: true });
  await page.locator('[data-testid="chart-drawing-toggle"], [data-testid="chart-head-more"], nav[aria-label="드로잉 도구"]').first().waitFor({ state: "attached" });
  if (await select.count() === 0) {
    const activeToggle = page.locator('[data-active-window] [data-testid="chart-drawing-toggle"], [data-active-cell] [data-testid="chart-drawing-toggle"]').first();
    const anyToggle = page.getByTestId("chart-drawing-toggle").first();
    if (await activeToggle.count() > 0 && await activeToggle.isVisible()) {
      await activeToggle.click();
    } else if (await anyToggle.count() > 0 && await anyToggle.isVisible()) {
      await anyToggle.click();
    } else {
      const activeMore = page.locator('[data-active-window] [data-testid="chart-head-more"], [data-active-cell] [data-testid="chart-head-more"]').first();
      const more = (await activeMore.count() > 0 && await activeMore.isVisible()) ? activeMore : page.getByTestId("chart-head-more").first();
      await more.click();
      await page.getByTestId("chart-drawing-toggle").first().click();
      await page.keyboard.press("Escape");
    }
  }
  await expect(select).toBeVisible();
  return bar;
}

export async function pickTool(page: Page, group: string, label: string) {
  const bar = await expandDock(page);
  const toggle = bar.getByRole("button", { name: `${group} 도구 펼치기`, exact: true });
  if (await toggle.count()) {
    await toggle.click();
    await page.getByRole("menu", { name: `${group} 도구` }).getByRole("menuitem").getByText(label, { exact: true }).click();
  } else {
    await bar.getByRole("button", { name: label, exact: true }).click();
  }
  await expect(bar.getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-pressed", "true");
}

export async function chartPoint(page: Page, fx: number, fy: number, n = 1): Promise<{ x: number; y: number }> {
  const r = (await chartOf(cell(page, n)).boundingBox())!;
  return { x: r.x + r.width * fx, y: r.y + r.height * fy };
}

type ScreenAt = { x: number; y: number };

export async function bodyAlong(page: Page, segments: readonly (readonly [ScreenAt, ScreenAt])[]): Promise<ScreenAt> {
  const host = chartOf(cell(page)).locator(".drawing-mirror");
  const cursor = () => host.evaluate((el) => (el.parentElement as HTMLElement).style.cursor);
  for (const [from, to] of segments) {
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 2));
    const run: ScreenAt[] = [];
    for (let i = 0; i <= steps; i++) {
      const at = { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps };
      await page.mouse.move(at.x, at.y);
      if (await cursor() === "move") run.push(at);
      else if (run.length > 0) break;
    }
    if (run.length > 0) return run[Math.floor(run.length / 2)]!;
  }
  throw new Error("드로잉의 몸통을 찾지 못했습니다");
}

export async function foldedMenuItems(page: Page) {
  await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitemcheckbox", { name: "순서·보이는 봉 주기", exact: true }).click();
}

export async function showOnAllPeriods(page: Page) {
  await page.getByRole("button", { name: "드로잉 더 보기", exact: true }).click();
  await foldedMenuItems(page);
  await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitem", { name: "모든 봉 주기", exact: true }).click();
}
