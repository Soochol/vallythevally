import { toasts, undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import type { Watchlist } from "../src/api/generated/Watchlist";
import { type Scenario, expect, test, pollSaved, canvasWindow } from "./harness";
import { openPhonePlace } from "./phone";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "관심종목에 넣을 종목 검색" });
const input = (page: Page) => dialog(page).getByRole("combobox", { name: "종목 검색" });
const pill = (page: Page, name: string) => dialog(page).getByRole("button", { name: `넣을 곳: ${name}`, exact: true });
const menu = (page: Page) => page.getByRole("menu", { name: "넣을 곳" });
const toast = (page: Page) => toasts(page).last();
const served = (scenario: Scenario) => scenario.documents.watchlists().lists[0]!;
const servedGroups = (scenario: Scenario) => served(scenario).groups.map((g) => [g.name, g.symbols]);
const servedLists = (scenario: Scenario) => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols]);

const LISTS: Watchlist[] = [
  { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "HBM", symbols: ["005930"] }] },
  { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "양극재", symbols: ["086520"] }] },
];

function seedLists(scenario: Scenario, lists: readonly Watchlist[] = LISTS) {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: lists.map((list) => ({ ...list, groups: [...list.groups] })),
  });
}

function seedSingle(scenario: Scenario, symbols: string[], groups: WatchGroup[]) {
  seedLists(scenario, [{ id: "L", name: "기본", symbols, groups }]);
}

async function openWatchSearch(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(panel(page).locator('li[data-code="005930"]')).toContainText("삼성전자");
  await canvasWindow(page, "watchlist").getByRole("button", { name: "관심종목에 넣기" }).click();
  await expect(input(page)).toBeFocused();
}

async function put(page: Page, query: string) {
  await input(page).fill(query);
  const option = dialog(page).getByRole("option").filter({ hasText: query });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await input(page).press("Enter");
}

test("메모 줄의 위에 종목 추가로 열면 그 메모 위에 넣고 창을 연 채 이어서 넣는다", async ({ scenario, page }) => {
  seedSingle(scenario, ["005930", "086520"], [
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  await page.goto("/chart?symbol=005930");
  await panel(page).getByRole("button", { name: "메모 2차전지", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "위에 종목 추가…" }).click();
  await expect(pill(page, "기본 · 2차전지 위")).toBeVisible();
  await expect(input(page)).toBeFocused();

  await put(page, "000660");
  await expect(toast(page)).toContainText("SK하이닉스 · 2차전지 위에 넣었습니다");
  await expect(dialog(page)).toBeVisible();
  await expect(input(page)).toBeFocused();
  await put(page, "035420");
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005930", "000660", "035420"]], ["2차전지", ["086520"]]]);
  await dialog(page).getByRole("button", { name: "검색 닫기" }).click();
  await expect(dialog(page)).toBeHidden();
});

test("종목 줄의 위에 종목 추가는 고른 줄 바로 위에 차례로 넣는다", async ({ scenario, page }) => {
  seedSingle(scenario, ["005930", "086520"], [{ id: "g1", name: "", symbols: ["005930", "086520"] }]);
  await page.goto("/chart?symbol=005930");
  await expect(panel(page).locator('li[data-code="086520"]')).toContainText("에코프로");
  await panel(page).locator('li[data-code="086520"] [data-main]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "위에 종목 추가…" }).click();
  await expect(pill(page, "기본 · 에코프로 위")).toBeVisible();
  await put(page, "000660");
  await expect(toast(page)).toContainText("SK하이닉스");
  await put(page, "035420");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", ["005930", "000660", "035420", "086520"]]]);
});

test("알약 메뉴에는 목록 이름만 보이고 메모 묶음은 숨기며 넣기를 되돌리면 목록에서도 빠진다", async ({ scenario, page }) => {
  seedLists(scenario);
  await openWatchSearch(page);
  await pill(page, "반도체").click();
  await expect(menu(page).getByRole("menuitemradio", { name: /^반도체/ })).toHaveAttribute("aria-checked", "true");
  await expect(menu(page).getByRole("menuitemradio", { name: /^2차전지/ })).toBeVisible();
  await expect(menu(page).getByText("HBM")).toHaveCount(0);
  await expect(menu(page).getByText("양극재")).toHaveCount(0);
  await menu(page).getByRole("menuitemradio", { name: /^2차전지/ }).click();
  await put(page, "000660");
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520", "000660"]]]);
  await dialog(page).getByRole("button", { name: "검색 닫기" }).click();
  await expect(dialog(page)).toBeHidden();
  await undoLatestToast(page);
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520"]]]);
});

test("이미 다른 목록에 있는 종목도 고른 목록에 더하고 되돌리면 그 목록에서만 뺀다", async ({ scenario, page }) => {
  seedLists(scenario);
  await openWatchSearch(page);

  await input(page).fill("005930");
  const present = dialog(page).getByRole("option").filter({ hasText: "005930" });
  await expect(present).toContainText("✓ 반도체에 있음");
  await expect(present).toHaveAttribute("aria-disabled", "false");
  await input(page).press("Enter");
  await expect(toast(page)).toContainText("이미");

  await input(page).fill("086520");
  const other = dialog(page).getByRole("option").filter({ hasText: "086520" });
  await expect(other).toHaveAttribute("aria-disabled", "false");
  await expect(other).not.toContainText("에 있음");
  await input(page).press("Enter");
  await expect(other).toContainText("✓ 반도체에 있음");
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930", "086520"]], ["2차전지", ["086520"]]]);

  await dialog(page).getByRole("button", { name: "검색 닫기" }).click();
  await expect(dialog(page)).toBeHidden();
  await undoLatestToast(page);
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520"]]]);
});

test("목록만 골라 넣으면 맨 끝에 넣어 그 줄까지 스크롤하고 이미 있는 종목은 늘리지 않고 보여 준다", async ({ scenario, page }) => {
  const filler = Array.from({ length: 40 }, (_, i) => String(100000 + i));
  seedSingle(scenario, ["005930", "086520", ...filler], [
    { id: "g1", name: "", symbols: ["005930", "086520"] },
    { id: "g2", name: "", symbols: filler },
  ]);
  await openWatchSearch(page);
  await put(page, "000660");
  await pollSaved(() => servedGroups(scenario)).toEqual([["", ["005930", "086520"]], ["", [...filler, "000660"]]]);
  await expect(panel(page).locator('li[data-code="000660"]')).toBeInViewport();
  await expect(panel(page).locator('li[data-code="086520"]')).not.toBeInViewport();

  await put(page, "086520");
  await expect(panel(page).locator('li[data-code="086520"]')).toBeInViewport();
  await expect(panel(page).locator('li[data-code="086520"]')).toHaveCount(1);
  expect(servedGroups(scenario)).toEqual([["", ["005930", "086520"]], ["", [...filler, "000660"]]]);
});

test("알약에서 없는 이름을 쳐 새 목록을 만들고 넣는다", async ({ scenario, page }) => {
  seedLists(scenario);
  await openWatchSearch(page);
  await pill(page, "반도체").click();
  const filter = menu(page).getByRole("textbox", { name: "넣을 곳 찾기" });
  await expect(filter).toBeFocused();
  await expect(filter).toHaveAttribute("placeholder", "찾기 또는 새 목록");

  await filter.fill("반도");
  await expect(menu(page).getByRole("menuitemradio")).toHaveText([/^반도체/]);
  await expect(menu(page).getByRole("menuitem", { name: /^'반도' 목록 만들고 넣을 곳으로/ })).toBeEnabled();
  await filter.fill("반도체");
  await expect(menu(page).getByRole("menuitem")).toHaveCount(0);

  await filter.fill("가".repeat(21));
  const tooLong = menu(page).getByRole("menuitem", { name: /목록 만들고 넣을 곳으로/ });
  await expect(tooLong).toBeDisabled();
  await expect(tooLong).toContainText("목록 이름은 20자까지입니다");

  await filter.fill("AI");
  await menu(page).getByRole("menuitem", { name: "'AI' 목록 만들고 넣을 곳으로" }).click();
  await expect(pill(page, "AI")).toBeVisible();
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520"]], ["AI", []]]);

  await put(page, "000660");
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520"]], ["AI", ["000660"]]]);
});

test("목록이 20개면 새 목록 줄은 비활성이고 사유를 보인다", async ({ scenario, page }) => {
  const full = Array.from({ length: 20 }, (_, i): Watchlist => ({
    id: `L${i}`,
    name: `목록 ${i + 1}`,
    symbols: i === 0 ? ["005930"] : [],
    groups: [{ id: `G${i}`, name: "", symbols: i === 0 ? ["005930"] : [] }],
  }));
  seedLists(scenario, full);
  await openWatchSearch(page);
  await pill(page, "목록 1").click();
  await menu(page).getByRole("textbox", { name: "넣을 곳 찾기" }).fill("새이름");
  const create = menu(page).getByRole("menuitem", { name: /목록 만들고 넣을 곳으로/ });
  await expect(create).toBeDisabled();
  await expect(create).toContainText("목록은 20개까지입니다");
});

test("Tab으로 알약에 가서 키보드로 고르고 Esc는 메뉴만 닫는다", async ({ scenario, page }) => {
  seedLists(scenario);
  await openWatchSearch(page);
  await input(page).press("Tab");
  await expect(pill(page, "반도체")).toBeFocused();
  await page.keyboard.press("Enter");
  const filter = menu(page).getByRole("textbox", { name: "넣을 곳 찾기" });
  await expect(filter).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  await expect(pill(page, "반도체")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(filter).toBeFocused();
  await page.keyboard.type("2차");
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  await expect(pill(page, "2차전지")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(filter).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("menuitemradio", { name: /^반도체/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(pill(page, "반도체")).toBeFocused();

  await page.keyboard.press("0");
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("0");
});

test("/ 검색에는 알약이 없고 별은 첫 목록에 넣는다", async ({ scenario, page }) => {
  seedLists(scenario);
  await openWatchSearch(page);
  await pill(page, "반도체").click();
  await menu(page).getByRole("menuitemradio", { name: /^2차전지/ }).click();
  await input(page).press("Escape");
  await expect(dialog(page)).toBeHidden();
  await page.keyboard.press("/");
  const open = page.getByRole("dialog", { name: "종목 검색" });
  await expect(open.getByRole("button", { name: /^넣을 곳/ })).toHaveCount(0);
  await open.getByRole("combobox").fill("000660");
  await expect(open.getByRole("option")).toHaveAttribute("aria-disabled", "false");
  await open.getByRole("combobox").press("Control+Enter");
  await expect(open).toBeHidden();
  await pollSaved(() => servedLists(scenario)).toEqual([["반도체", ["005930", "000660"]], ["2차전지", ["086520"]]]);
});

test("휴대폰 폭에서도 알약이 바닥에 보이고 바닥 줄이 넘치지 않는다", async ({ scenario, page }) => {
  const longName = "아주 긴 이름의 목록입니다 열아홉자";
  seedLists(scenario, [
    { id: "L1", name: "기본", symbols: ["005930"], groups: [{ id: "g1", name: "", symbols: ["005930"] }] },
    { id: "L2", name: longName, symbols: ["086520"], groups: [{ id: "g2", name: "", symbols: ["086520"] }] },
  ]);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/?screen=home");
  await openPhonePlace(page, "관심종목");
  await page.getByTestId("phone-site-header").getByRole("button", { name: "관심종목에 넣기" }).click();
  const bar = dialog(page).locator("div.border-t").last();
  await expect(pill(page, "기본")).toBeVisible();
  await pill(page, "기본").click();
  await menu(page).getByRole("menuitemradio", { name: /^아주 긴 이름/ }).click();
  await expect(pill(page, longName)).toBeVisible();
  expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const box = (await pill(page, longName).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360);
});
