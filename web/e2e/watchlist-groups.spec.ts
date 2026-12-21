import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { toasts, undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { type Scenario, expect, test, pollSaved } from "./harness";
import { openPhoneMenuItem } from "./phone";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const codes = (page: Page) => panel(page).locator("li[data-code]").evaluateAll((rows) => rows.map((el) => el.getAttribute("data-code")));
const memo = (page: Page, name: string) => panel(page).getByRole("button", { name: `메모 ${name}`, exact: true });
const tail = (page: Page) => panel(page).locator("[data-watch-cell-tail]");
const LOWER_HALF = { targetPosition: { x: 40, y: 36 } };
const served = (scenario: Scenario) => scenario.documents.watchlists().lists[0]!;
const servedGroups = (scenario: Scenario) => served(scenario).groups.map((g) => [g.name, g.symbols]);
const toast = (page: Page) => toasts(page).last();

const DEFAULT_SYMBOLS = ["005930", "086520", "005935", "000660"];

async function seedRaw(scenario: Scenario, groups: WatchGroup[] = [], symbols = DEFAULT_SYMBOLS) {
  scenario.documents.saveWatchlists({ revision: 100, version: 3, lists: [{ id: "L", name: "기본", symbols, groups }] });
}

async function seed(scenario: Scenario, groups?: WatchGroup[]) {
  const resolved = groups ?? [{ id: "g-default", name: "", symbols: [...DEFAULT_SYMBOLS] }];
  const symbols = groups ? [...new Set(groups.flatMap((g) => g.symbols))] : [...DEFAULT_SYMBOLS];
  await seedRaw(scenario, resolved, symbols);
}

async function open(page: Page) {
  await page.goto("/?symbol=005930");
  await expect(row(page, "086520")).toContainText("에코프로");
}

async function rowAction(page: Page, code: string, action: string) {
  await row(page, code).locator("[data-main]").click({ button: "right" });
  await page.getByRole("menu", { name: /행 동작$/ }).getByRole("menuitem", { name: new RegExp(`^${action}(?: |$)`) }).click();
}

async function memoAction(page: Page, name: string, action: string) {
  await memo(page, name).click({ button: "right" });
  await page.getByRole("menu", { name: `메모 ${name} 메뉴`, exact: true }).getByRole("menuitem", { name: new RegExp(`^${action}(?: |$)`) }).click();
}

async function writeMemo(page: Page, text: string) {
  const input = page.getByRole("dialog", { name: "빈칸/메모 고치기" }).getByRole("textbox", { name: "메모 글자" });
  await expect(input).toBeFocused();
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
}

test("메모가 없으면 한 목록으로 보이고 순서 변경이 저장된다", async ({ scenario, page }) => {
  await seed(scenario);
  await open(page);
  await expect(panel(page).getByRole("list")).toHaveCount(1);
  await expect(panel(page).getByRole("list")).toHaveAccessibleName("기본");
  await expect(panel(page).locator("[data-memo]")).toHaveCount(0);
  expect(await codes(page)).toEqual(["005930", "086520", "005935", "000660"]);
  await row(page, "000660").locator("[data-main]").press("Alt+ArrowUp");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", ["005930", "086520", "000660", "005935"]]]);
});

test("옛 데이터(미분류 종목·여러 목록)로 부팅하면 목록별로 미분류 종목을 묶고 여러 목록은 따로 지킨다", async ({ scenario, page }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [
      { id: "L", name: "기본", symbols: ["005930", "086520", "005935", "000660"], groups: [{ id: "A", name: "반도체", symbols: ["005935"] }] },
      { id: "M", name: "평면", symbols: ["005930"], groups: [] },
    ],
  });
  await open(page);
  await expect(memo(page, "반도체")).toBeVisible();
  await expect(memo(page, "기타")).toBeVisible();
  expect(await codes(page)).toEqual(["005935", "005930", "086520", "000660"]);
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.groups.map((g) => [g.name, g.symbols])])).toEqual([
    ["기본", [["반도체", ["005935"]], ["기타", ["005930", "086520", "000660"]]]],
    ["평면", [["", ["005930"]]]],
  ]);
  await pollSaved(() => scenario.documents.watchlists().version).toBe(3);
  await page.reload();
  await expect(row(page, "086520")).toContainText("에코프로");
  expect(await codes(page)).toEqual(["005935", "005930", "086520", "000660"]);
});

test("우클릭으로 줄 위에 메모를 넣고 글자와 아이콘을 바꾼다", async ({ scenario, page }) => {
  await seed(scenario);
  await open(page);
  await rowAction(page, "005935", "위에 빈칸/메모 추가");
  await writeMemo(page, "반도체");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", ["005930", "086520"]], ["반도체", ["005935", "000660"]]]);
  await expect(memo(page, "반도체")).toBeFocused();

  await memoAction(page, "반도체", "글자·배경색·아이콘 바꾸기");
  await page.getByRole("group", { name: "아이콘" }).getByRole("button", { name: "별", exact: true }).click();
  await page.getByRole("textbox", { name: "메모 글자" }).focus();
  await writeMemo(page, "칩");
  await pollSaved(() => served(scenario).groups[1]).toMatchObject({ name: "칩", icon: "star", symbols: ["005935", "000660"] });
  expect(await codes(page)).toEqual(DEFAULT_SYMBOLS);
});

test("메모와 빈칸에는 접기 단추와 가로 선이 없고, 예전 collapsedWatchGroups로 열어도 모든 종목이 보인다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005930", "000660"] },
    { id: "B", name: "", symbols: ["086520"] },
    { id: "C", name: "칩", symbols: ["005935"] },
  ]);
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, collapsedWatchGroups: ["A", "C"], revision: ui.revision + 1 } as typeof ui);
  await open(page);
  expect(await codes(page)).toEqual(["005930", "000660", "086520", "005935"]);
  for (const target of [memo(page, "반도체"), panel(page).getByRole("button", { name: "빈칸", exact: true })]) {
    await target.hover();
    await target.focus();
    await expect(panel(page).locator(".watch-memo-fold, .watch-memo-line")).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: /(접기|펴기)/ })).toHaveCount(0);
  }
});

test("메모 팝오버에 글자·배경색(40색+없음)·효과·아이콘 순서로 있고 색을 고르면 hex로 저장되며 새로고침과 휴대폰에도 남는다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", icon: "chip", symbols: ["005930", "000660"] },
    { id: "B", name: "", symbols: ["086520"] },
  ]);
  await open(page);
  const stockBgBefore = await row(page, "005930").evaluate((el) => getComputedStyle(el).backgroundColor);
  await memoAction(page, "반도체", "글자·배경색·아이콘 바꾸기");
  const dialog = page.getByRole("dialog", { name: "빈칸/메모 고치기" });
  const input = dialog.getByRole("textbox", { name: "메모 글자" });
  const colorGroup = dialog.getByRole("group", { name: "배경색" });
  const effectGroup = dialog.getByRole("group", { name: "효과" });
  const iconGroup = dialog.getByRole("group", { name: "아이콘" });
  const boxes = await Promise.all([input.boundingBox(), colorGroup.boundingBox(), effectGroup.boundingBox(), iconGroup.boundingBox()]);
  expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
  expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
  expect(boxes[2]!.y).toBeLessThan(boxes[3]!.y);
  await expect(colorGroup.locator("[data-memo-swatch]")).toHaveCount(40);
  await expect(colorGroup.getByRole("button", { name: "없음", exact: true })).toBeVisible();

  await colorGroup.getByRole("button", { name: "기본 보라", exact: true }).click();
  const paintedRow = panel(page).locator('[data-watch-group="A"] [data-memo-row]');
  await expect(paintedRow).toHaveAttribute("data-memo-color", "#6D4EBF");
  await expect(paintedRow).toHaveAttribute("data-memo-effect", "fade");
  await expect(paintedRow).toHaveAttribute("data-memo-opacity", "35");
  expect(await row(page, "005930").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(stockBgBefore);
  await pollSaved(() => served(scenario).groups[0]!.color).toBe("#6D4EBF");
  await pollSaved(() => served(scenario).groups[0]!.icon).toBe("cpu");
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(panel(page).locator('[data-watch-group="A"] [data-memo-row]')).toHaveAttribute("data-memo-color", "#6D4EBF");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await openPhoneMenuItem(page, "관심종목");
  const sheet = page.getByRole("region", { name: "관심종목", exact: true });
  await expect(sheet.locator('[data-watch-group="A"] [data-memo-row]')).toHaveAttribute("data-memo-color", "#6D4EBF");

  await sheet.getByRole("button", { name: "메모 반도체, 기본 보라 배경", exact: true }).click();
  await page.getByRole("dialog", { name: "빈칸/메모 고치기" }).getByRole("group", { name: "배경색" }).getByRole("button", { name: "없음", exact: true }).click();
  await expect(sheet.locator('[data-watch-group="A"] [data-memo-row]')).not.toHaveAttribute("data-memo-color");
  await pollSaved(() => served(scenario).groups[0]!.color).toBeUndefined();
});

test("메모와 빈칸은 눌러도 팝오버가 열리지 않고 Enter로 열리며, 높이는 종목 줄과 같다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005930", "000660"] },
    { id: "B", name: "", symbols: ["086520"] },
  ]);
  await open(page);
  const dialog = page.getByRole("dialog", { name: "빈칸/메모 고치기" });
  const blank = panel(page).getByRole("button", { name: "빈칸", exact: true });
  const rowHeight = Math.round((await row(page, "005930").boundingBox())!.height);
  for (const target of [memo(page, "반도체"), blank]) {
    await target.click();
    await expect(target).toBeFocused();
    await expect(dialog).toHaveCount(0);
    expect(await target.evaluate((button) => Math.round(button.closest("[data-memo-row]")!.getBoundingClientRect().height))).toBe(rowHeight);
  }
  await memo(page, "반도체").press("Enter");
  await expect(dialog.getByRole("textbox", { name: "메모 글자" })).toBeFocused();
});

test("글자와 아이콘 없이 색만 고른 빈칸은 칸 맨 위에서도 빈칸 높이의 색 띠로 보인다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "", symbols: ["005930", "000660"] },
    { id: "B", name: "", symbols: ["086520"] },
  ]);
  await open(page);
  await expect(panel(page).locator('[data-watch-group="A"] [data-memo-row]')).toHaveCount(0);
  await rowAction(page, "005930", "위에 빈칸/메모 추가");
  await page.getByRole("dialog", { name: "빈칸/메모 고치기" }).getByRole("group", { name: "배경색" }).getByRole("button", { name: "기본 청록", exact: true }).click();
  await page.keyboard.press("Escape");

  const topStrip = panel(page).locator('[data-watch-group="A"] [data-memo-row]');
  await expect(topStrip).toHaveAttribute("data-memo-row", "blank");
  await expect(topStrip).toHaveAttribute("data-memo-color", "#007061");
  const topBox = (await topStrip.boundingBox())!;
  const midBox = (await panel(page).locator('[data-watch-group="B"] [data-memo-row]').boundingBox())!;
  expect(Math.round(topBox.height)).toBe(Math.round(midBox.height));
  expect(Math.round(topBox.height)).toBe(Math.round((await row(page, "005930").boundingBox())!.height));
  await pollSaved(() => served(scenario).groups[0]!.color).toBe("#007061");
});

test("글자 없이 닫으면 빈칸으로 남고 이름이 같은 메모도 따로 둔다", async ({ scenario, page }) => {
  await seed(scenario);
  await open(page);
  await rowAction(page, "086520", "위에 빈칸/메모 추가");
  await writeMemo(page, "");
  await expect(panel(page).getByRole("button", { name: "빈칸", exact: true })).toBeVisible();
  await rowAction(page, "005935", "위에 빈칸/메모 추가");
  await writeMemo(page, "관찰");
  await rowAction(page, "000660", "위에 빈칸/메모 추가");
  await writeMemo(page, "관찰");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", ["005930"]], ["", ["086520"]], ["관찰", ["005935"]], ["관찰", ["000660"]]]);
});

test("Alt+↑↓는 종목을 메모 너머로도 옮기고 메모 줄도 한 줄씩 옮긴다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935", "086520"] },
    { id: "B", name: "기타", symbols: ["005930", "000660"] },
  ]);
  await open(page);
  const main = row(page, "086520").locator("[data-main]");
  await main.press("Alt+ArrowDown");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935"]], ["기타", ["086520", "005930", "000660"]]]);
  await expect(main).toBeFocused();
  await main.press("Alt+ArrowUp");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "086520"]], ["기타", ["005930", "000660"]]]);

  await memo(page, "기타").press("Alt+ArrowUp");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935"]], ["기타", ["086520", "005930", "000660"]]]);
  await expect(memo(page, "기타")).toBeFocused();
  expect(await codes(page)).toEqual(["005935", "086520", "005930", "000660"]);
});

test("메모를 지우면 아래 종목은 위에 붙고 되돌리면 메모가 돌아온다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935", "005930"] },
    { id: "B", name: "2차전지", symbols: ["086520"] },
    { id: "C", name: "기타", symbols: ["000660"] },
  ]);
  await open(page);
  await memoAction(page, "2차전지", "빈칸/메모 지우기");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "005930", "086520"]], ["기타", ["000660"]]]);
  await expect(toast(page)).toContainText("지웠습니다. 종목은 그대로입니다");
  await undoLatestToast(page);
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "005930"]], ["2차전지", ["086520"]], ["기타", ["000660"]]]);

  await memo(page, "반도체").press("Delete");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", ["005935", "005930"]], ["2차전지", ["086520"]], ["기타", ["000660"]]]);
  await expect(panel(page).locator("[data-memo]")).toHaveCount(2);
  expect(await codes(page)).toEqual(["005935", "005930", "086520", "000660"]);
});

test("한 자리에만 있던 종목을 지우면 목록에서도 빠지고 되돌리면 원래 자리로 돌아간다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935", "086520", "000660"] },
    { id: "B", name: "기타", symbols: ["005930"] },
  ]);
  await open(page);
  await row(page, "086520").locator("[data-main]").press("Delete");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "000660"]], ["기타", ["005930"]]]);
  expect(served(scenario).symbols).not.toContain("086520");
  await expect(toast(page)).toContainText("관심종목에서 뺐습니다: 에코프로");
  await undoLatestToast(page);
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "086520", "000660"]], ["기타", ["005930"]]]);
  expect(served(scenario).symbols).toContain("086520");
});

test("새로고침 뒤 메모 순서를 복원한다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935"] },
    { id: "B", name: "2차전지", symbols: ["000660", "086520"] },
    { id: "C", name: "기타", symbols: ["005930"] },
  ]);
  await open(page);
  await memo(page, "2차전지").press("Alt+ArrowUp");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", []], ["2차전지", ["005935", "000660", "086520"]], ["기타", ["005930"]]]);
  await page.reload();
  await expect(row(page, "086520")).toContainText("에코프로");
  expect(await codes(page)).toEqual(["005935", "000660", "086520", "005930"]);
});

test("휴대폰 관심종목도 메모를 보이고 편집에서 종목을 메모 너머로 옮긴다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935"] },
    { id: "B", name: "기타", symbols: ["005930", "086520", "000660"] },
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await openPhoneMenuItem(page, "관심종목");
  const sheet = page.getByRole("region", { name: "관심종목", exact: true });
  await expect(sheet.getByRole("button", { name: "메모 반도체", exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "메모 기타", exact: true })).toBeVisible();
  for (const code of ["005935", "000660"]) await expect(sheet.locator(`li[data-code="${code}"]`).getByText(code)).toHaveCount(0);
  await sheet.getByRole("button", { name: "편집", exact: true }).click();
  await sheet.locator('li[data-code="005930"]').getByRole("button", { name: /행 동작$/ }).click();
  await page.getByRole("menu", { name: /행 동작$/ }).getByRole("menuitem", { name: "위로 옮기기", exact: true }).click();
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "005930"]], ["기타", ["086520", "000660"]]]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

const membership = (page: Page, group: string, code: string) => panel(page).getByRole("list", { name: group, exact: true }).locator(`li[data-code="${code}"]`);

async function membershipAction(page: Page, group: string, code: string, action: string) {
  await membership(page, group, code).locator("[data-main]").click({ button: "right" });
  await page.getByRole("menu", { name: /행 동작$/ }).getByRole("menuitem", { name: new RegExp(`^${action}(?: |$)`) }).click();
}

test("두 자리에 있는 종목의 정렬·끌기·빼기·되돌리기·전체 제거는 해당 문맥을 지킨다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["005935", "086520", "000660"] }]);
  await page.goto("/?symbol=005930");
  await expect(membership(page, "둘째", "086520")).toContainText("에코프로");
  const second = membership(page, "둘째", "086520").locator("[data-main]");
  await second.press("Alt+ArrowUp");
  await expect(second).toBeFocused();
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["086520", "005935", "000660"]]]);
  await membership(page, "둘째", "000660").dragTo(membership(page, "둘째", "086520"));
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["000660", "086520", "005935"]]]);
  await membership(page, "둘째", "086520").dragTo(membership(page, "첫째", "005935"));
  expect(servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["000660", "086520", "005935"]]]);
  await second.press("Delete");
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["000660", "005935"]]]);
  expect(served(scenario).symbols).toContain("086520");
  await undoLatestToast(page);
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["000660", "086520", "005935"]]]);
  await membershipAction(page, "둘째", "086520", "관심종목에서 빼기");
  await pollSaved(() => served(scenario).symbols).not.toContain("086520");
  expect(served(scenario).groups.every((group) => !group.symbols.includes("086520"))).toBe(true);
  await undoLatestToast(page);
  await pollSaved(() => served(scenario).groups[1]!.symbols).toEqual(["000660", "086520", "005935"]);
  await page.reload();
  await expect(membership(page, "첫째", "086520")).toBeVisible();
  await expect(membership(page, "둘째", "086520")).toBeVisible();
});

test("여기서만 빼면 다음 남은 줄에 초점을 둔다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "첫째", symbols: ["086520", "005935"] },
    { id: "B", name: "둘째", symbols: ["086520"] },
    { id: "C", name: "기타", symbols: ["005930", "000660"] },
  ]);
  await page.goto("/?symbol=005930");
  await expect(membership(page, "둘째", "086520")).toContainText("에코프로");
  await membershipAction(page, "둘째", "086520", "여기서만 빼기");
  await expect(membership(page, "둘째", "086520")).toHaveCount(0);
  await expect(membership(page, "기타", "005930").locator("[data-main]")).toBeFocused();
});

test("휴대폰에서 두 자리에 있는 종목은 고른 자리에서만 빼고, 마지막 자리에서 빼면 목록에서도 제거한다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "첫째", symbols: ["086520", "005935"] },
    { id: "B", name: "둘째", symbols: ["086520"] },
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await openPhoneMenuItem(page, "관심종목");
  const sheet = page.getByRole("region", { name: "관심종목", exact: true });
  await sheet.getByRole("button", { name: "편집", exact: true }).click();
  await sheet.getByRole("list", { name: "둘째", exact: true }).getByRole("button", { name: "에코프로 행 동작", exact: true }).click();
  await page.getByRole("menu", { name: "에코프로 행 동작", exact: true }).getByRole("menuitem", { name: /^여기서만 빼기/ }).click();
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["086520", "005935"]], ["둘째", []]]);
  await sheet.getByRole("list", { name: "첫째", exact: true }).getByRole("button", { name: "에코프로 행 동작", exact: true }).click();
  await page.getByRole("menu", { name: "에코프로 행 동작", exact: true }).getByRole("menuitem", { name: /^관심종목에서 빼기/ }).click();
  await pollSaved(() => served(scenario).symbols).not.toContain("086520");
  await expect(sheet.locator('li[data-code="086520"]')).toHaveCount(0);
  await expect(toast(page)).toContainText("관심종목에서 뺐습니다: 에코프로");
});

test("메모 글자는 굵기 500이고 종목 줄은 들여쓰지 않고 창 여백에서 시작한다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  await open(page);
  await expect(memo(page, "반도체").getByText("반도체")).toHaveCSS("font-weight", "500");
  const indent = await row(page, "005930").evaluate((el) => el.querySelector(".symbol-mark")!.getBoundingClientRect().left - el.getBoundingClientRect().left);
  expect(Math.round(indent)).toBe(12);
});

const memoRow = (page: Page, name: string) => memo(page, name).locator("xpath=..");

test("다른 메모 아래 줄 위에 놓으면 그 줄 앞으로 옮기고 새로고침 뒤에도 남는다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["000660"] }]);
  await open(page);
  await membership(page, "첫째", "086520").dragTo(membership(page, "둘째", "000660"));
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935"]], ["둘째", ["086520", "000660"]]]);
  await expect(membership(page, "둘째", "086520").locator("[data-main]")).toBeFocused();
  await page.reload();
  await expect(membership(page, "둘째", "086520")).toBeVisible();
  expect(servedGroups(scenario)).toEqual([["첫째", ["005935"]], ["둘째", ["086520", "000660"]]]);
});

test("메모 아래에 놓으면 그 묶음 맨 위로 옮긴다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["000660"] }]);
  await open(page);
  await membership(page, "첫째", "005935").dragTo(memo(page, "둘째"), LOWER_HALF);
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["086520"]], ["둘째", ["005935", "000660"]]]);
  await expect(membership(page, "둘째", "005935").locator("[data-main]")).toBeFocused();
});

test("메모 줄을 끌어 종목 사이에 놓으면 메모만 옮겨지고 종목 순서는 그대로다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["000660", "005930"] }]);
  await open(page);
  await memo(page, "둘째").dragTo(membership(page, "첫째", "086520"), { targetPosition: { x: 40, y: 4 } });
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935"]], ["둘째", ["086520", "000660", "005930"]]]);
  expect(await codes(page)).toEqual(["005935", "086520", "000660", "005930"]);
  await undoLatestToast(page);
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["000660", "005930"]]]);
});

test("Ctrl을 누른 채 놓으면 복사하고 원래 자리에도 남는다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["000660"] }]);
  await open(page);
  await page.keyboard.down("Control");
  await membership(page, "첫째", "086520").dragTo(membership(page, "둘째", "000660"));
  await page.keyboard.up("Control");
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["086520", "000660"]]]);
  await expect(membership(page, "첫째", "086520")).toBeVisible();
});

test("이미 같은 종목이 있는 메모 아래에는 놓을 수 없고 메모 줄에 이유가 보인다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["086520", "000660"] }]);
  await page.goto("/?symbol=005930");
  await expect(membership(page, "둘째", "086520")).toContainText("에코프로");
  const source = membership(page, "첫째", "086520");
  const box = (await source.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  const target = (await memoRow(page, "둘째").boundingBox())!;
  await page.mouse.move(target.x + 40, target.y + target.height * 0.75, { steps: 8 });
  await expect(memoRow(page, "둘째")).toContainText("이미 있음");
  await page.mouse.up();
  await expect(memoRow(page, "둘째")).not.toContainText("이미 있음");
  expect(servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["086520", "000660"]]]);
  expect(await codes(page)).toEqual(["005935", "086520", "086520", "000660"]);
});

const head = (page: Page) => panel(page).getByRole("heading", { name: "관심종목", exact: true }).locator("xpath=..");

test("목록 아래 빈 바닥의 메뉴로 맨 끝에 메모를 넣는다", async ({ scenario, page }) => {
  await seed(scenario);
  await open(page);
  await expect(head(page).getByRole("button", { name: "관심종목에 넣기" })).toHaveCount(1);
  await tail(page).click({ button: "right" });
  await page.getByRole("menu", { name: "빈 자리 메뉴" }).getByRole("menuitem", { name: "빈칸/메모 추가" }).click();
  await writeMemo(page, "관찰");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", DEFAULT_SYMBOLS], ["관찰", []]]);
});

test("줄을 목록 아래 빈 바닥에 놓으면 맨 끝으로 옮기고 Ctrl이면 복사한다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "첫째", symbols: ["005935", "086520"] },
    { id: "B", name: "둘째", symbols: ["005930", "000660"] },
  ]);
  await open(page);
  await membership(page, "첫째", "086520").dragTo(tail(page));
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935"]], ["둘째", ["005930", "000660", "086520"]]]);
  await page.keyboard.down("Control");
  await membership(page, "첫째", "005935").dragTo(tail(page));
  await page.keyboard.up("Control");
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935"]], ["둘째", ["005930", "000660", "086520", "005935"]]]);
});

test("빈칸과 메모가 100개면 더 넣지 않고 이유를 알린다", async ({ scenario, page }) => {
  const full = Array.from({ length: 100 }, (_, i): WatchGroup => ({ id: `G${i}`, name: `메모 ${i + 1}`, symbols: i === 0 ? ["005935", "086520"] : [] }));
  await seed(scenario, full);
  await open(page);
  await rowAction(page, "086520", "위에 빈칸/메모 추가");
  await expect(toast(page)).toContainText("빈칸/메모는 100개까지입니다");
  expect(served(scenario).groups).toHaveLength(100);
});

test("관심종목 머리는 데스크톱과 휴대폰 폭에서 넘치지 않는다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "첫째", symbols: ["005935", "086520"] },
    { id: "B", name: "둘째", symbols: ["005930"] },
  ]);
  await open(page);
  expect(await head(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await openPhoneMenuItem(page, "관심종목");
  const sheet = page.getByRole("region", { name: "관심종목", exact: true });
  await expect(sheet.getByRole("button", { name: "관심종목에 넣기" })).toBeVisible();
  expect(await sheet.locator(".phone-watch-head").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("메모 글자는 --text-2로 보이고 종목 이름과 현재가는 본문색(--text) 하나다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "첫째", symbols: ["005935", "086520"] },
    { id: "B", name: "둘째", symbols: ["005930"] },
  ]);
  await open(page);
  const colors = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const probe = (token: string) => { const el = document.createElement("i"); el.style.color = `var(${token})`; document.body.append(el); const c = getComputedStyle(el).color; el.remove(); return c; };
    return {
      text2: probe("--text-2"),
      text: probe("--text"),
      rawText: root.getPropertyValue("--text").trim(),
    };
  });
  expect(colors.rawText.toLowerCase()).toBe("#eceef1");
  await expect(memo(page, "첫째").getByText("첫째")).toHaveCSS("color", colors.text2);
  const name = row(page, "086520").locator("b");
  await expect(name).toHaveCSS("color", colors.text);
  const price = row(page, "086520").locator('[data-cell="price"] > span');
  await expect(price).toHaveCSS("color", colors.text);
  expect(colors.text).not.toBe(colors.text2);
});

test("메모 7종 효과 모두 높이가 기본 메모 줄과 같고 애니메이션·흐림·번지는 그림자가 없다", async ({ scenario, page }) => {
  const effectGroups: WatchGroup[] = [
    { id: "g-plain", name: "기본 메모", icon: "eye", symbols: ["005930"] },
    { id: "g-flat", name: "평면 반도체", icon: "cpu", color: "#215FC4", opacity: 40, effect: "flat", symbols: ["000660"] },
    { id: "g-fade", name: "흐려짐 2차전지", icon: "battery-charging", color: "#00723A", opacity: 45, effect: "fade", iconTint: true, symbols: ["086520"] },
    { id: "g-edge", name: "막대 조선", icon: "ship", color: "#A44700", opacity: 50, effect: "edge", symbols: [] },
    { id: "g-line", name: "밑줄 배당", icon: "hand-coins", color: "#6D4EBF", opacity: 50, effect: "line", symbols: [] },
    { id: "g-chip", name: "꼬리표 바이오", icon: "dna", color: "#B63043", opacity: 50, effect: "chip", iconTint: true, symbols: [] },
    { id: "g-sheen", name: "광택 AI", icon: "brain", color: "#006D7D", opacity: 45, effect: "sheen", symbols: [] },
    { id: "g-hatch", name: "빗금 구분", icon: "sparkles", color: "#6F7378", opacity: 45, effect: "hatch", symbols: ["005935"] },
  ];
  await seed(scenario, effectGroups);
  await open(page);
  await expect(panel(page).locator('[data-watch-group="g-hatch"] [data-memo-row] svg')).toBeVisible();

  const inspectEffects = async () =>
    panel(page).evaluate((root) => {
      const ids = ["g-plain", "g-flat", "g-fade", "g-edge", "g-line", "g-chip", "g-sheen", "g-hatch"];
      return ids.map((id) => {
        const el = root.querySelector<HTMLElement>(`[data-watch-group="${id}"] [data-memo-row]`)!;
        const cs = getComputedStyle(el);
        const shadowBlurs: string[] = [];
        if (cs.boxShadow && cs.boxShadow !== "none") {
          for (const layer of cs.boxShadow.split(/,(?![^(]*\))/)) {
            const px = [...layer.matchAll(/-?\d+(?:\.\d+)?px/g)].map((m) => m[0]);
            if (px.length >= 3) shadowBlurs.push(px[2]!);
          }
        }
        return {
          id,
          effect: el.dataset.memoEffect ?? "plain",
          height: Math.round(el.getBoundingClientRect().height * 100) / 100,
          animationName: cs.animationName,
          filter: cs.filter,
          backdropFilter: cs.backdropFilter,
          shadowBlurs,
        };
      });
    });

  const measured = await inspectEffects();
  const baseHeight = measured[0]!.height;
  for (const item of measured) {
    expect(item.height, `${item.id} (${item.effect}) height`).toBe(baseHeight);
    expect(item.animationName, `${item.id} animation`).toBe("none");
    expect(item.filter, `${item.id} filter`).toBe("none");
    expect(item.backdropFilter === "none" || item.backdropFilter === "", `${item.id} backdropFilter`).toBe(true);
    for (const blur of item.shadowBlurs) {
      expect(blur, `${item.id} box-shadow blur`).toBe("0px");
    }
  }

  test.info().annotations.push({
    type: "memo-effect-heights",
    description: JSON.stringify(measured.map((m) => ({ effect: m.effect, height: m.height }))),
  });

  await panel(page).locator('[data-watch-group="g-fade"] [data-memo]').press("Enter");
  const dialog = page.getByRole("dialog", { name: "빈칸/메모 고치기" });
  await expect(dialog.locator("[data-memo-icon]").first()).toBeVisible();

  const shotDir = path.resolve("../target/memo-verify");
  await mkdir(shotDir, { recursive: true });
  await writeFile(path.join(shotDir, "heights.json"), `${JSON.stringify(measured, null, 2)}\n`, "utf8");
  await page.screenshot({ path: path.join(shotDir, "memo-dark.png") });

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "화이트 모드로 바꾸기" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await panel(page).locator('[data-watch-group="g-fade"] [data-memo]').press("Enter");
  await expect(dialog.locator("[data-memo-icon]").first()).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, "memo-light.png") });

  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=watch");
  const phoneWatch = page.locator("section[aria-label='관심종목']");
  await expect(phoneWatch.locator('[data-watch-group="g-chip"] .watch-memo-chip')).toBeVisible();
  await expect(phoneWatch.locator('[data-watch-group="g-hatch"] [data-memo-row] svg')).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, "memo-mobile.png") });
});
