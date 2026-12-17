import type { Page } from "@playwright/test";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { type Scenario, expect, test, pollSaved } from "./harness";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const codes = (page: Page) => panel(page).locator("li[data-code]").evaluateAll((rows) => rows.map((el) => el.getAttribute("data-code")));
const memo = (page: Page, name: string) => panel(page).getByRole("button", { name: `메모 ${name}`, exact: true });
const fold = (page: Page, name: string) => panel(page).getByRole("button", { name: new RegExp(`^메모 ${name} 아래 \\d+종목 (접기|펴기)$`) });
async function toggleFold(page: Page, name: string) {
  await memo(page, name).hover();
  await fold(page, name).click();
}
const tail = (page: Page) => panel(page).locator("[data-watch-cell-tail]");
const LOWER_HALF = { targetPosition: { x: 40, y: 18 } };
const served = (scenario: Scenario) => scenario.documents.watchlists().lists[0]!;
const servedGroups = (scenario: Scenario) => served(scenario).groups.map((g) => [g.name, g.symbols]);
const toast = (page: Page) => page.locator(".ui-toast").last();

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

  await memoAction(page, "반도체", "글자·아이콘 바꾸기");
  await page.getByRole("group", { name: "메모 아이콘" }).getByRole("button", { name: "별", exact: true }).click();
  await page.getByRole("textbox", { name: "메모 글자" }).focus();
  await writeMemo(page, "칩");
  await pollSaved(() => served(scenario).groups[1]).toMatchObject({ name: "칩", icon: "star", symbols: ["005935", "000660"] });
  expect(await codes(page)).toEqual(DEFAULT_SYMBOLS);
});

test("메모 아래 종목을 접어도 관심종목 저장 순서는 올라가지 않는다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "", symbols: ["005930", "000660"] }, { id: "B", name: "칩", symbols: ["086520", "005935"] }]);
  await open(page);
  const revision = scenario.documents.watchlists().revision;
  await toggleFold(page, "칩");
  await expect(fold(page, "칩")).toHaveAttribute("aria-expanded", "false");
  await expect(row(page, "086520")).toHaveCount(0);
  await pollSaved(() => scenario.documents.uiPrefs().collapsedWatchGroups).toEqual(["B"]);
  expect(scenario.documents.watchlists().revision).toBe(revision);
  await toggleFold(page, "칩");
  await expect(row(page, "086520")).toBeVisible();
  await pollSaved(() => scenario.documents.uiPrefs().collapsedWatchGroups).toEqual([]);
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
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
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
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await pollSaved(() => servedGroups(scenario)).toEqual([["반도체", ["005935", "086520", "000660"]], ["기타", ["005930"]]]);
  expect(served(scenario).symbols).toContain("086520");
});

test("새로고침 뒤 메모 순서와 접힘을 복원한다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935"] },
    { id: "B", name: "2차전지", symbols: ["000660", "086520"] },
    { id: "C", name: "기타", symbols: ["005930"] },
  ]);
  await open(page);
  await toggleFold(page, "반도체");
  await pollSaved(() => scenario.documents.uiPrefs().collapsedWatchGroups).toEqual(["A"]);
  await page.reload();
  await expect(row(page, "086520")).toContainText("에코프로");
  await expect(fold(page, "반도체")).toHaveAttribute("aria-expanded", "false");
  expect(await codes(page)).toEqual(["000660", "086520", "005930"]);
});

test("휴대폰 관심종목도 메모를 보이고 편집에서 종목을 메모 너머로 옮긴다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "반도체", symbols: ["005935"] },
    { id: "B", name: "기타", symbols: ["005930", "086520", "000660"] },
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "관심종목" }).click();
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
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935", "086520"]], ["둘째", ["000660", "086520", "005935"]]]);
  await membershipAction(page, "둘째", "086520", "관심종목에서 빼기");
  await pollSaved(() => served(scenario).symbols).not.toContain("086520");
  expect(served(scenario).groups.every((group) => !group.symbols.includes("086520"))).toBe(true);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await pollSaved(() => served(scenario).groups[1]!.symbols).toEqual(["000660", "086520", "005935"]);
  await page.reload();
  await expect(membership(page, "첫째", "086520")).toBeVisible();
  await expect(membership(page, "둘째", "086520")).toBeVisible();
});

test("여기서만 빼면 접힌 묶음을 건너뛰어 남은 줄에 초점을 둔다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "첫째", symbols: ["086520", "005935"] },
    { id: "B", name: "둘째", symbols: ["086520"] },
    { id: "C", name: "기타", symbols: ["005930", "000660"] },
  ]);
  await page.goto("/?symbol=005930");
  await expect(membership(page, "둘째", "086520")).toContainText("에코프로");
  await toggleFold(page, "첫째");
  await expect(fold(page, "첫째")).toHaveAttribute("aria-expanded", "false");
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
  await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "관심종목" }).click();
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

test("메모 글자는 굵기 600이고 종목 줄은 들여쓰지 않고 창 여백에서 시작한다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  await open(page);
  await expect(memo(page, "반도체").getByText("반도체")).toHaveCSS("font-weight", "600");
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

test("접힌 메모 아래에 놓으면 그 묶음 맨 위로 옮기고 편다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["000660"] }]);
  await open(page);
  await toggleFold(page, "둘째");
  await expect(fold(page, "둘째")).toHaveAttribute("aria-expanded", "false");
  await membership(page, "첫째", "005935").dragTo(memo(page, "둘째"), LOWER_HALF);
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["086520"]], ["둘째", ["005935", "000660"]]]);
  await expect(membership(page, "둘째", "005935").locator("[data-main]")).toBeFocused();
  await pollSaved(() => scenario.documents.uiPrefs().collapsedWatchGroups).toEqual([]);
});

test("메모 줄을 끌어 종목 사이에 놓으면 메모만 옮겨지고 종목 순서는 그대로다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "A", name: "첫째", symbols: ["005935", "086520"] }, { id: "B", name: "둘째", symbols: ["000660", "005930"] }]);
  await open(page);
  await memo(page, "둘째").dragTo(membership(page, "첫째", "086520"), { targetPosition: { x: 40, y: 4 } });
  await pollSaved(() => servedGroups(scenario)).toEqual([["첫째", ["005935"]], ["둘째", ["086520", "000660", "005930"]]]);
  expect(await codes(page)).toEqual(["005935", "086520", "000660", "005930"]);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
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
  await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "관심종목" }).click();
  const sheet = page.getByRole("region", { name: "관심종목", exact: true });
  await expect(sheet.getByRole("button", { name: "관심종목에 넣기" })).toBeVisible();
  expect(await sheet.locator(".phone-watch-head").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("메모 글자는 --text-2로 보이고 종목 이름(--text-name)과 현재가(--text-price)는 본문색 하나다", async ({ scenario, page }) => {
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
      name: probe("--text-name"),
      price: probe("--text-price"),
      text: probe("--text"),
      rawName: root.getPropertyValue("--text-name").trim(),
      rawPrice: root.getPropertyValue("--text-price").trim(),
    };
  });
  expect(colors.rawName.toLowerCase()).toBe("#eceef1");
  expect(colors.rawPrice.toLowerCase()).toBe("#eceef1");
  await expect(memo(page, "첫째").getByText("첫째")).toHaveCSS("color", colors.text2);
  const name = row(page, "086520").locator("b");
  await expect(name).toHaveCSS("color", colors.name);
  const price = row(page, "086520").locator('[data-cell="price"] > span');
  await expect(price).toHaveCSS("color", colors.price);
  expect(colors.name).not.toBe(colors.text2);
  expect([colors.name, colors.price]).toEqual([colors.text, colors.text]);
});
