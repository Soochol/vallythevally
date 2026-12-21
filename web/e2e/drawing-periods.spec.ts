import type { Page } from "@playwright/test";
import type { Period } from "../src/api/generated/Period";
import { CALENDAR_PERIODS, isMinutePeriod, MINUTE_PERIODS, PERIOD_LABEL } from "../src/lib/symbol";
import { type Scenario, cell, chartPeriods, expect, pollSaved, test } from "./harness";
import { chartPoint, drawings, foldedMenuItems, mirror, open, showOnAllPeriods } from "./drawing-probe";
import { selectMinute } from "./select-option";

const DAILY_AND_UP: Period[] = [...CALENDAR_PERIODS];

const periodGroup = (page: Page) => chartPeriods(page);

async function goTo(page: Page, period: Period) {
  if (isMinutePeriod(period)) {
    const minutes = periodGroup(page).getByRole("button", { name: "분봉", exact: true });
    await selectMinute(minutes, period);
    await expect(minutes).toHaveAttribute("data-value", period);
  } else {
    const button = periodGroup(page).getByRole("button", { name: PERIOD_LABEL[period], exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function drawHorizontalLine(page: Page, scenario: Scenario, count: number) {
  await cell(page).focus(); await page.keyboard.press("H");
  const at = await chartPoint(page, 0.7, 0.3); await page.mouse.click(at.x, at.y);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(count);
  return (await drawings(scenario)).at(-1)!;
}

const shownIds = async (page: Page) => (await mirror(page)).map((d) => d.id);

async function selectFirst(page: Page) {
  const box = await chartPoint(page, 0, 0);
  const y = (await mirror(page))[0]!.points[0]!.y;
  const at = await chartPoint(page, 0.7, 0);
  await page.mouse.click(at.x, box.y + y);
  await expect.poll(async () => (await mirror(page))[0]?.selected).toBe(true);
}

type SeededDrawing = Parameters<Scenario["documents"]["saveDrawing"]>[0];
const seeded = (id: string, periods: Period[] | null): SeededDrawing => ({ id, symbol: "IDX:001", tool: "hline", points: [{ t: 1_700_000_000, price: 5_300 }], text: null, style: {}, locked: false, hidden: false, periods, z: 1, group: null, scope: { kind: "symbol" }, revision: 1 });

test("1분봉에서 그린 드로잉은 모든 분봉에 보이고 일봉에는 보이지 않는다", async ({ page, scenario }) => {
  await open(page); await goTo(page, "1m");
  const line = await drawHorizontalLine(page, scenario, 1);
  expect(line.periods).toEqual(MINUTE_PERIODS);
  for (const other of ["5m", "60m", "240m"] as const) {
    await goTo(page, other);
    await expect.poll(() => shownIds(page)).toEqual([line.id]);
  }
  await goTo(page, "D"); await expect.poll(() => shownIds(page)).toEqual([]);
  await goTo(page, "1m"); await expect.poll(() => shownIds(page)).toEqual([line.id]);
});

test("일봉에서 그린 드로잉은 일봉에만 보이고 주봉·월봉·분봉에는 보이지 않는다", async ({ page, scenario }) => {
  await open(page);
  const line = await drawHorizontalLine(page, scenario, 1);
  expect(line.periods).toEqual(["D"]);
  for (const other of ["W", "M", "3m"] as const) {
    await goTo(page, other);
    await expect.poll(() => shownIds(page)).toEqual([]);
  }
  await goTo(page, "D"); await expect.poll(() => shownIds(page)).toEqual([line.id]);
});

test("복제와 붙여넣기는 일봉에서 일봉 하나, 분봉에서 모든 분봉을 기본 범위로 저장한다", async ({ page, scenario }) => {
  await open(page);
  const line = await drawHorizontalLine(page, scenario, 1);
  await showOnAllPeriods(page);
  await pollSaved(async () => (await drawings(scenario))[0]?.periods).toBeNull();

  await page.getByRole("button", { name: "드로잉 복제", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario)).length).toBe(2);
  const cloned = (await drawings(scenario)).find((d) => d.id !== line.id)!;
  expect(cloned.periods).toEqual(["D"]);
  await goTo(page, "W"); await expect.poll(() => shownIds(page)).toEqual([line.id]);

  await selectFirst(page);
  await cell(page).focus(); await page.keyboard.press("Control+c");
  await goTo(page, "5m");
  await cell(page).focus(); await page.keyboard.press("Control+v");
  await pollSaved(async () => (await drawings(scenario)).length).toBe(3);
  const pasted = (await drawings(scenario)).find((d) => d.id !== line.id && d.id !== cloned.id)!;
  expect(pasted.periods).toEqual(MINUTE_PERIODS);
  await expect.poll(async () => (await shownIds(page)).sort()).toEqual([line.id, pasted.id].sort());
  await goTo(page, "1m"); await expect.poll(async () => (await shownIds(page)).sort()).toEqual([line.id, pasted.id].sort());
  await goTo(page, "W"); await expect.poll(() => shownIds(page)).toEqual([line.id]);
});

test("봉 주기 제한이 없는 옛 드로잉은 모든 봉 주기에 보이고 그대로 저장된다", async ({ page, scenario }) => {
  const legacy = seeded("01900000-0000-7000-8000-0000000000a1", null);
  scenario.documents.saveDrawing(legacy);
  await open(page);
  for (const period of ["D", "1m", "5m", "W"] as const) {
    await goTo(page, period);
    await expect.poll(() => shownIds(page)).toEqual([legacy.id]);
  }
  expect((await drawings(scenario)).map((d) => d.periods)).toEqual([null]);
});

const dailyOnly = seeded("01900000-0000-7000-8000-0000000000b1", ["D"]);
const weeklyOnly = seeded("01900000-0000-7000-8000-0000000000b2", ["W"]);
const threeMinOnly = seeded("01900000-0000-7000-8000-0000000000b3", ["3m"]);
const fiveMinOnly = seeded("01900000-0000-7000-8000-0000000000b4", ["5m"]);
const everywhere = seeded("01900000-0000-7000-8000-0000000000b5", null);

test("3분봉 하나로 저장된 드로잉은 3분봉에만 보이고 그대로 저장된다", async ({ page, scenario }) => {
  scenario.documents.saveDrawing(threeMinOnly);
  await open(page);
  for (const other of ["1m", "5m", "D"] as const) {
    await goTo(page, other);
    await expect.poll(() => shownIds(page)).toEqual([]);
  }
  await goTo(page, "3m"); await expect.poll(() => shownIds(page)).toEqual([threeMinOnly.id]);
  expect((await drawings(scenario)).map((d) => d.periods)).toEqual([["3m"]]);
});

async function openEmptyMenu(page: Page) {
  const at = await chartPoint(page, 0.2, 0.3);
  await page.mouse.click(at.x, at.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  return menu;
}

test("빈 곳 메뉴는 현재 봉 주기의 드로잉만 세고 그 봉 주기만 지운다", async ({ page, scenario }) => {
  for (const line of [dailyOnly, weeklyOnly, threeMinOnly, fiveMinOnly, everywhere]) scenario.documents.saveDrawing(line);
  await open(page);
  const menu = await openEmptyMenu(page);
  await expect(menu).toContainText("드로잉 2개 · 모든 봉 주기 5개");
  await expect(menu.getByRole("menuitem", { name: "이 종목 드로잉 모두 지우기…" })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "일봉 드로잉 모두 지우기…", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario)).map((d) => d.id).sort()).toEqual([weeklyOnly.id, threeMinOnly.id, fiveMinOnly.id].sort());

  await goTo(page, "3m");
  const threeMinMenu = await openEmptyMenu(page);
  await expect(threeMinMenu).toContainText("드로잉 1개 · 모든 봉 주기 3개");
  await threeMinMenu.getByRole("menuitem", { name: "3분봉 드로잉 모두 지우기…", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario)).map((d) => d.id).sort()).toEqual([weeklyOnly.id, fiveMinOnly.id].sort());

  await goTo(page, "5m");
  const fiveMinMenu = await openEmptyMenu(page);
  await expect(fiveMinMenu).toContainText("드로잉 1개 · 모든 봉 주기 2개");
  await expect(fiveMinMenu.getByRole("menuitem", { name: "5분봉 드로잉 모두 지우기…", exact: true })).toBeEnabled();
});

test("고른 드로잉의 보이는 봉 주기를 메뉴와 세부 설정으로 다른 주기와 공유한다", async ({ page, scenario }) => {
  await open(page); await goTo(page, "3m");
  const line = await drawHorizontalLine(page, scenario, 1);
  const choose = async (name: string) => {
    await page.getByRole("button", { name: "드로잉 더 보기", exact: true }).click();
    await foldedMenuItems(page);
    await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitem", { name, exact: true }).click();
  };
  await choose("모든 봉 주기");
  await pollSaved(async () => (await drawings(scenario))[0]?.periods).toBeNull();
  await goTo(page, "D"); await expect.poll(() => shownIds(page)).toEqual([line.id]);

  await selectFirst(page);
  await choose("일 이상만");
  await pollSaved(async () => (await drawings(scenario))[0]?.periods).toEqual(DAILY_AND_UP);
  await goTo(page, "W"); await expect.poll(() => shownIds(page)).toEqual([line.id]);
  await goTo(page, "3m"); await expect.poll(() => shownIds(page)).toEqual([]);

  await goTo(page, "D");
  await selectFirst(page);
  await page.getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "수평선 세부 설정", exact: true });
  await dialog.getByRole("tab", { name: "보이기", exact: true }).click();
  await dialog.getByRole("button", { name: "현재 주기(일)만", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "5분", exact: true }).check();
  await dialog.getByRole("button", { name: "세부 설정 닫기", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario))[0]?.periods).toEqual(["D", "5m"]);
  await goTo(page, "5m"); await expect.poll(() => shownIds(page)).toEqual([line.id]);
  await goTo(page, "1m"); await expect.poll(() => shownIds(page)).toEqual([]);
});
