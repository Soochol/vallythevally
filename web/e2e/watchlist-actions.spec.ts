import { toasts, undoLatestToast } from "./fixtures/toasts";
import { parseChartSettings } from "../src/chart/settings";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expectMenuOpened, expectSaved, type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, firstChart, pollSaved, shellAlert, canvasWindow } from "./harness";
import { openPhonePlace } from "./phone";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
});

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const codes = (page: Page) => panel(page).locator("li[data-code]").evaluateAll((rows) => rows.map((el) => el.getAttribute("data-code")));

async function seed(scenario: Scenario, symbols = ["005930", "086520", "005935"]) {
  scenario.reply("/api/symbols/0205H0", { body: { code: "0205H0", name: "에스케이증권제14호기업인수목적", kind: "common", market: "kosdaq", nxtEnabled: false } });
  scenario.reply("/api/symbols/0000D0", { body: { code: "0000D0", name: "KODEX 미국배당다우존스타겟커버드콜액티브", kind: "etf", market: "kospi", nxtEnabled: false } });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "source", name: "기본", symbols }] });

}

async function action(page: Page, code: string, name: string) {
  await row(page, code).locator("[data-main]").click({ button: "right" });
  await page.getByRole("menu", { name: /행 동작$/ }).getByRole("menuitem", { name: new RegExp(`^${name}(?: |$)`) }).click();
}

test("13종목이 52px 두 줄로 세로 스크롤 없이 보인다", async ({ scenario, page }) => {
  const symbols = ["005930", "086520", "005935", "000020", "000810", "000815", "0030R0", "900110", "0004Y0", "021045", "03481K", "159910", "0205H0"];
  await seed(scenario, symbols);
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "0205H0")).toContainText("에스케이증권제14호기업인수목적");
  const list = panel(page).getByRole("list");
  await expect(list.locator("li")).toHaveCount(13);
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  for (const item of await list.locator("li").all()) {
    await expect(item).toHaveJSProperty("offsetHeight", 52);
  }
  await expect(panel(page).getByText("끌거나 Alt+↑↓로 순서를 바꿉니다", { exact: true })).toHaveCount(0);
  await mkdir(path.resolve("../target/ux-screens"), { recursive: true });
  for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight])).toEqual([0, 0]);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.resolve(`../target/ux-screens/watchlist-${size.width}x${size.height}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=home");
  await openPhonePlace(page, "관심종목");
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.resolve("../target/ux-screens/watchlist-390x844.png") });
});

test("찾을 수 없는 종목 줄의 접근성 이름에 찾을 수 없음이 남는다", async ({ scenario, page }) => {
  await seed(scenario, ["005930", "999999"]);
  scenario.reply("/api/symbols/999999", { status: 404, body: { error: { code: "unknown_symbol", message: "없는 종목입니다" } } });
  await page.goto("/chart?symbol=005930");
  const main = row(page, "999999").locator("[data-main]");
  await expect(main).toHaveAccessibleName("999999 찾을 수 없음");
});

test("그룹이 있는 넓은 패널에서도 열 머리와 값 칸의 오른쪽 끝이 같다", async ({ scenario, page }) => {
  await seed(scenario, ["005930", "086520"]);
  const lists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: lists.revision + 1, lists: lists.lists.map((l, i) => (i === 0 ? { ...l, groups: [{ id: "g1", name: "첫째", symbols: ["005930"] }] } : l)) });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, watchColumns: ["price", "changeRate", "program"], revision: ui.revision + 1 });
  await page.goto("/chart?symbol=005930");
  await expect(row(page, "005930")).toContainText("삼성전자");
  await panel(page).evaluate((el) => { el.style.flex = "none"; el.style.width = "600px"; });
  await expect(panel(page)).toHaveJSProperty("clientWidth", 600);
  const right = (locator: ReturnType<typeof row>) => locator.evaluate((el) => el.getBoundingClientRect().right);
  const head = panel(page).locator("[data-list-head] > span").last();
  expect(await right(row(page, "005930").locator('[data-cell="price"]'))).toBe(await right(head));
});

test("긴 종목명도 숫자 열을 밀지 않고 보통 이름은 1440px 화면의 기본 폭에서 모두 보인다", async ({ scenario, page }) => {
  const symbols = ["005930", "0205H0", "0000D0", "005490", "207940"];
  await seed(scenario, symbols);
  await page.route("**/api/symbols/005490", (route) => route.fulfill({ json: { code: "005490", name: "POSCO홀딩스", market: "kospi", kind: "common", nxtEnabled: false } }));
  await page.route("**/api/symbols/207940", (route) => route.fulfill({ json: { code: "207940", name: "삼성바이오로직스", market: "kospi", kind: "common", nxtEnabled: false } }));
  await page.route("**/api/quotes?*", (route) => route.fulfill({ json: symbols.map((symbol, i) => ({ symbol, price: i === 0 ? 1296000 : 50300, change: i % 2 ? -300 : 300, changeRate: i % 2 ? -29.99 : 1.5, volume: 1000, t: 1793952000, source: "polled" })) }));
  await page.goto("/chart?symbol=005930");
  await expect(row(page, "0000D0")).toContainText("50,300");
  await expect(row(page, "0205H0")).toContainText("에스케이증권제14호기업인수목적");
  await expect(row(page, "207940")).toContainText("삼성바이오로직스");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await mkdir(path.resolve("../target/ux-screens"), { recursive: true });
  for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(size);
    await expect(async () => {
      const metrics = await panel(page).evaluate((panel) => {
        const el = panel.querySelector("ul")!;
        const box = el.getBoundingClientRect();
        return { left: box.left, right: box.right, client: el.clientWidth, scroll: el.scrollWidth,
          rows: [...el.querySelectorAll<HTMLButtonElement>("[data-main]")].map((button) => ({
            cells: [...button.querySelectorAll('[data-cell="price"], [data-cell="changeRate"]')].map((cell) => { const rect = cell.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }; }),
          })),
        };
      });
      expect(metrics.scroll).toBeLessThanOrEqual(metrics.client);
      for (const item of metrics.rows) for (const [index, value] of item.cells.entries()) {
        expect(value.left).toBeGreaterThanOrEqual(metrics.left);
        expect(value.right).toBeLessThanOrEqual(Math.min(metrics.right, size.width));
        expect(value.top).toBeGreaterThanOrEqual(0);
        expect(value.bottom).toBeLessThanOrEqual(size.height);
        expect(value.right).toBeCloseTo(metrics.rows[0]!.cells[index]!.right, 1);
      }
    }).toPass();
    for (const code of size.width === 1440 ? ["005490", "207940"] : ["005490"]) {
      expect(await row(page, code).locator("b").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    for (const code of ["0205H0", "0000D0"]) {
      const name = row(page, code).locator("b");
      await expect(name).toHaveAttribute("title", (await name.textContent())!);
    }
    expect(await row(page, "0000D0").locator("b").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.resolve(`../target/ux-screens/watchlist-review-${size.width}x${size.height}.png`) });
  }
});

test("되돌리기 직전 최신 조회가 실패하면 서버 목록을 바꾸지 않고 알린다", async ({ scenario, page }) => {
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  await action(page, "086520", "빼기");
  await pollSaved(async () => scenario.documents.watchlists().lists[0]!.symbols).toEqual(["005930", "005935"]);
  const before = scenario.documents.watchlists();
  await page.route("**/api/watchlists", (route) => route.request().method() === "GET"
    ? route.fulfill({ status: 503, json: { error: { code: "internal", message: "연결 실패" } } })
    : route.fallback());
  await undoLatestToast(page);
  await expect(page.getByRole("status").getByText("관심종목을 확인하지 못해 되돌리지 않았습니다. 다시 불러와 주세요")).toBeVisible();
  expect(scenario.documents.watchlists()).toEqual(before);
});

test("빼기 저장이 처음 실패해도 되돌린 목록을 다시 저장한다", async ({ scenario, page }) => {
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  let failed = false;
  await page.route("**/api/watchlists", (route) => {
    if (route.request().method() === "PUT" && !failed) {
      failed = true;
      return route.fulfill({ status: 503, json: { error: { code: "internal", message: "저장 실패" } } });
    }
    return route.fallback();
  });
  await action(page, "086520", "빼기");
  await expect(shellAlert(page)).toHaveText("저장 실패");
  await undoLatestToast(page);
  await expect(row(page, "086520")).toBeVisible();
  await expectSaved(page);
  expect(scenario.documents.watchlists().lists[0]!.symbols).toEqual(["005930", "086520", "005935"]);
});

test("다른 탭이 메모를 더하면 되돌리기는 눌리지 않고 더한 메모도 남는다", async ({ scenario, page, context }) => {
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  await action(page, "086520", "빼기");
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.symbols).toEqual(["005930", "005935"]);
  const other = await context.newPage();
  await other.goto("/chart");
  await action(other, "005935", "메모 추가");
  await other.getByRole("textbox", { name: "메모 글자" }).press("Enter");
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.groups.length).toBe(2);
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await undoLatestToast(page);
  expect(scenario.documents.watchlists().lists[0]).toMatchObject({ symbols: ["005930", "005935"] });
  expect(scenario.documents.watchlists().lists[0]!.groups).toHaveLength(2);
});

test("다른 탭이 같은 목록을 바꾸면 빼기를 Ctrl+Z로 되돌리지 않는다", async ({ scenario, page, context }) => {
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  await action(page, "086520", "빼기");
  await pollSaved(async () => scenario.documents.watchlists().lists[0]!.symbols).toEqual(["005930", "005935"]);
  const other = await context.newPage();
  await other.goto("/chart");
  await expect(row(other, "005935")).toBeVisible();
  await row(other, "005935").locator("[data-main]").press("Alt+ArrowUp");
  await pollSaved(async () => scenario.documents.watchlists().lists[0]!.groups[0]!.symbols).toEqual(["005935", "005930"]);
  await page.bringToFront();
  await undoLatestToast(page);
  await expect(toasts(page).filter({ hasText: "다른 곳에서 바뀌어 되돌리지 못했습니다" })).toHaveCount(1);
  expect(scenario.documents.watchlists().lists[0]!.groups[0]!.symbols).toEqual(["005935", "005930"]);
});

test("우클릭 메뉴의 코드 복사는 코드를 클립보드에 넣고 알린다", async ({ scenario, page, context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  await action(page, "086520", "코드 복사");
  await expect(page.getByRole("status").getByText("종목코드를 복사했습니다: 086520")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("086520");
});

test("우클릭의 맨 위로·복사와 키보드 비교·이동·끌기를 지원한다", async ({ scenario, page }) => {
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  await row(page, "086520").locator("[data-main]").click({ button: "right" });
  const rowMenu = page.getByRole("menu", { name: /행 동작$/ });
  await expect(rowMenu.locator(".pop-frame-title")).toContainText("에코프로");
  await expect(rowMenu.getByRole("menuitem")).toHaveText([/^종목 추가/, /^메모 추가/, /^맨 위로/, /^목록으로 옮기기/, /^목록에 복사/, /^코드 복사/, /^빼기/]);
  await expect(rowMenu.getByRole("menuitem", { name: /^(이 칸에 열기|비교에 추가)/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await row(page, "086520").locator("[data-main]").press("Shift+Enter");
  await expect(page.getByRole("status").getByText("비교에 추가했습니다: 에코프로")).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(async () => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).compare).toEqual(["086520"]);
  await action(page, "086520", "맨 위로");
  await expect.poll(() => codes(page)).toEqual(["086520", "005930", "005935"]);
  await expect(row(page, "086520").locator("[data-main]")).toBeFocused();
  await row(page, "086520").locator("[data-main]").press("Alt+ArrowDown");
  await expect.poll(() => codes(page)).toEqual(["005930", "086520", "005935"]);
  await row(page, "005935").dragTo(row(page, "005930"));
  await expect.poll(() => codes(page)).toEqual(["005935", "005930", "086520"]);
  const button = row(page, "086520").locator("[data-main]");
  await button.focus();
  await button.press("Shift+F10");
  await expect(page.getByRole("menu", { name: /행 동작$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});

test("빼기 알림은 원래 위치를 복원하고 다른 편집 뒤에는 되돌리지 않는다", async ({ scenario, page }) => {
  await seed(scenario);
  await page.goto("/chart");
  await expect(row(page, "086520")).toContainText("에코프로");
  await action(page, "086520", "빼기");
  await expect.poll(() => codes(page)).toEqual(["005930", "005935"]);
  await undoLatestToast(page);
  await expect.poll(() => codes(page)).toEqual(["005930", "086520", "005935"]);
  await action(page, "086520", "빼기");
  await row(page, "005935").locator("[data-main]").press("Alt+ArrowUp");
  await undoLatestToast(page);
  await expect.poll(() => codes(page)).toEqual(["005935", "005930"]);
});

test("관심종목 줄에는 종목 코드가 보이지 않는다", async ({ scenario, page }) => {
  await seed(scenario);
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "005935")).toBeVisible();
  for (const code of ["005930", "086520", "005935"]) {
    await expect(row(page, code).getByText(code)).toHaveCount(0);
  }
});

const crowded = Array.from({ length: 26 }, (_, i) => `1${String(i).padStart(5, "0")}`);

async function seedCrowded(scenario: Scenario, grouped: boolean) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [
    { id: "source", name: "기본", symbols: crowded, groups: grouped ? [{ id: "g1", name: "반도체", symbols: crowded.slice(0, 3) }] : [] },
  ] });
}

const overflowOf = (page: Page) => panelOf(page).evaluate((el) => el.scrollHeight - el.clientHeight);
const panelOf = (page: Page) => panel(page).locator("xpath=ancestor::*[contains(@class,'dock-panel') or contains(@class,'window-panel')][1]");
const scrollerOf = (page: Page) => panel(page).locator("div.overflow-y-auto");

for (const height of [860, 360, 300, 240]) {
  for (const grouped of [false, true]) {
    test(`관심종목 창은 높이 ${height}px에서 ${grouped ? "그룹 있는" : "그룹 없는"} 목록이 많아도 목록 칸만 스크롤한다`, async ({ scenario, page }) => {
      await seedCrowded(scenario, grouped);
      await page.setViewportSize({ width: 1440, height });
      await page.goto("/chart?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await expect(row(page, crowded[0]!)).toBeVisible();
      expect(await overflowOf(page)).toBe(0);
      expect(await scrollerOf(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
      await expect(canvasWindow(page, "watchlist").getByRole("button", { name: "관심종목에 넣기" })).toBeInViewport();
    });
  }
}

test("관심종목 창이 낮아도 패널은 넘치지 않고 목록 칸만 줄어든다", async ({ scenario, page }) => {
  await seedCrowded(scenario, false);
  await page.setViewportSize({ width: 1440, height: 360 });
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator('[data-canvas-window="watchlist"]')).toBeVisible();
  expect(await overflowOf(page)).toBe(0);
  await expect(canvasWindow(page, "watchlist").getByRole("button", { name: "관심종목에 넣기" })).toBeInViewport();
});

test("목록 맨 위를 보다가 종목을 넣으면 넣은 줄이 보이도록 목록 칸만 스크롤한다", async ({ scenario, page }) => {
  await seedCrowded(scenario, false);
  await page.setViewportSize({ width: 1440, height: 360 });
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(scrollerOf(page)).toHaveJSProperty("scrollTop", 0);
  await canvasWindow(page, "watchlist").getByRole("button", { name: "관심종목에 넣기" }).click();
  const dialog = page.getByRole("dialog", { name: "관심종목에 넣을 종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("005930");
  await dialog.getByRole("option").filter({ hasText: "005930" }).first().click();
  await expect(row(page, "005930")).toBeAttached();
  await expect(row(page, "005930")).toBeInViewport();
  expect(await overflowOf(page)).toBe(0);
});

test("우클릭 행 메뉴에서 다른 목록으로 옮기기·복사가 옆에 목록을 열고 되돌릴 수 있다", async ({ scenario, page }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "semi", name: "반도체", symbols: ["005930", "000660"], groups: [{ id: "g1", name: "", symbols: ["005930", "000660"] }] },
      { id: "bat", name: "2차전지", symbols: ["086520", "005930"], groups: [{ id: "g2", name: "", symbols: ["086520", "005930"] }] },
      { id: "next", name: "내일 볼 것", symbols: ["035420"], groups: [{ id: "g3", name: "", symbols: ["035420"] }] },
    ],
  });
  await page.goto("/chart?symbol=005930");
  await expect(row(page, "005930")).toContainText("삼성전자");
  await row(page, "005930").locator("[data-main]").click({ button: "right" });
  const rowMenu = page.getByRole("menu", { name: "삼성전자 행 동작" });
  await expect(rowMenu).toBeVisible();
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await mkdir(path.resolve("../target/ux-screens"), { recursive: true });
    await page.screenshot({ path: path.resolve("../target/ux-screens/2229-desktop-row-menu.png") });
  }

  await rowMenu.getByRole("menuitem", { name: /^목록으로 옮기기/ }).click();
  const moveMenu = page.getByRole("menu", { name: "삼성전자 다른 목록으로 옮기기" });
  await expect(moveMenu).toBeVisible();
  await expectMenuOpened(moveMenu);
  await expect(rowMenu).toBeVisible();
  const rowMenuBox = (await rowMenu.boundingBox())!;
  const moveBox = (await moveMenu.boundingBox())!;
  const roomRight = page.viewportSize()!.width - rowMenuBox.x - rowMenuBox.width;
  if (roomRight < moveBox.width) expect(moveBox.x + moveBox.width).toBeLessThan(rowMenuBox.x);
  else expect(moveBox.x).toBeGreaterThan(rowMenuBox.x + rowMenuBox.width);
  await expect(moveMenu.getByRole("menuitem", { name: /^반도체/ })).toBeDisabled();
  await expect(moveMenu.getByRole("menuitem", { name: /^2차전지/ })).toContainText("이미 있음 · 여기서 빠짐");
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await page.screenshot({ path: path.resolve("../target/ux-screens/2229-desktop-move-picker.png") });
  }

  await rowMenu.getByRole("menuitem", { name: /^목록에 복사/ }).click();
  const copyMenu = page.getByRole("menu", { name: "삼성전자 다른 목록에 복사" });
  await expect(moveMenu).toHaveCount(0);
  await expect(copyMenu.getByRole("menuitem", { name: /^2차전지/ })).toBeDisabled();
  await expect(copyMenu.getByRole("menuitem", { name: /^2차전지/ })).toContainText("이미 있음");
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await page.screenshot({ path: path.resolve("../target/ux-screens/2229-desktop-copy-picker.png") });
  }

  await rowMenu.getByRole("menuitem", { name: /^목록으로 옮기기/ }).click();
  await moveMenu.getByRole("menuitem", { name: /^내일 볼 것/ }).click();
  await expect(page.getByRole("status").getByText("삼성전자 · 내일 볼 것으로 옮겼습니다")).toBeVisible();
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => l.symbols)).toEqual([["000660"], ["086520", "005930"], ["035420", "005930"]]);

  await undoLatestToast(page);
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => l.symbols)).toEqual([["005930", "000660"], ["086520", "005930"], ["035420"]]);
});
