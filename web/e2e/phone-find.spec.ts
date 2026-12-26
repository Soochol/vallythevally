import type { Page } from "@playwright/test";
import { expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneSearch, PHONE, phoneTab, phoneView } from "./phone";

test.use(PHONE);

const KEYBOARD_PX = 320;

const seedRecent = (scenario: Scenario, codes: readonly string[]) => {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, recentSymbols: [...codes], revision: state.revision + 1 });
};

const findScreen = (page: Page) => page.getByTestId("phone-find-screen");
const field = (page: Page) => findScreen(page).locator(".phone-find-field");
const input = (page: Page) => findScreen(page).getByRole("combobox", { name: "종목 검색" });
const option = (page: Page, code: string) => findScreen(page).locator(`[role="option"][data-symbol="${code}"]`);

const gapBelow = async (page: Page, floor: number) => {
  const box = (await field(page).boundingBox())!;
  return Math.round(floor - (box.y + box.height));
};

const tabBarTop = async (page: Page) => (await page.getByTestId("phone-tab-bar").boundingBox())!.y;

const coverWithKeyboard = (page: Page, covered: number) =>
  page.evaluate((pixels) => {
    const viewport = window.visualViewport!;
    if (pixels === 0) Reflect.deleteProperty(viewport, "height");
    else Object.defineProperty(viewport, "height", { configurable: true, get: () => window.innerHeight - pixels });
    viewport.dispatchEvent(new Event("resize"));
  }, covered);

test("찾기의 입력 칸은 하단 메뉴 바로 위에 있고 자판이 올라오면 자판 바로 위에 붙는다", async ({ page }) => {
  await page.goto("/?screen=find");
  await expect(input(page)).toBeVisible();
  await expect(input(page)).not.toBeFocused();
  const tabs = await tabBarTop(page);
  expect(await gapBelow(page, tabs)).toBeGreaterThanOrEqual(0);
  expect(await gapBelow(page, tabs)).toBeLessThanOrEqual(12);

  await input(page).click();
  await coverWithKeyboard(page, KEYBOARD_PX);
  const keyboardTop = PHONE.viewport.height - KEYBOARD_PX;
  await expect(page.getByTestId("phone-tab-bar")).toBeHidden();
  await expect.poll(() => gapBelow(page, keyboardTop)).toBeLessThanOrEqual(12);
  expect(await gapBelow(page, keyboardTop)).toBeGreaterThanOrEqual(0);
  await expect(input(page)).toBeFocused();

  await coverWithKeyboard(page, 0);
  await expect(page.getByTestId("phone-tab-bar")).toBeVisible();
  await expect.poll(() => gapBelow(page, tabs)).toBeLessThanOrEqual(12);
});

test("비었을 때는 최근 본 종목이고 초성을 치면 같은 화면에 결과가 나오며 열었다 닫아도 그대로다", async ({ page, scenario }) => {
  seedRecent(scenario, ["000660", "005930"]);
  await page.goto("/?screen=find");
  const recent = findScreen(page).locator("[data-recent-symbol]");
  await expect(recent).toHaveCount(2);
  await expect(recent.first()).toContainText("SK하이닉스");
  await expect(findScreen(page).getByRole("listbox")).toHaveCount(0);

  await input(page).fill("ㅅㅅㅈㅈ");
  await expect(option(page, "005930")).toContainText("삼성전자");
  await expect(option(page, "005930")).toHaveAttribute("aria-disabled", "false");
  await expect(recent).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);
  await expect(option(page, "005930")).toContainText("%");
  await expect(option(page, "005935")).toContainText("%");
  const results = await findScreen(page).getByRole("option").allTextContents();

  await option(page, "005930").click();
  await expect(page.getByTestId("phone-stock-sheet")).toBeVisible();
  await expect(page).toHaveURL(/screen=stock&code=005930/);
  await page.getByRole("button", { name: "종목 닫기", exact: true }).click();
  await expect(page.getByTestId("phone-stock-sheet")).toHaveCount(0);
  await expect(input(page)).toHaveValue("ㅅㅅㅈㅈ");
  await expect(findScreen(page).getByRole("option")).toHaveText(results);

  await findScreen(page).getByRole("button", { name: "검색어 지우기" }).click();
  await expect(input(page)).toHaveValue("");
  await expect(recent.first()).toContainText("삼성전자");
});

test("한글을 조합하는 중에도 입력 칸은 그대로이고 결과가 따라온다", async ({ page }) => {
  await page.goto("/?screen=find");
  await input(page).click();
  const session = await page.context().newCDPSession(page);
  const compose = (text: string) => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await compose("ㅅ");
  await compose("사");
  await compose("삼");
  await expect(input(page)).toHaveValue("삼");
  await expect(option(page, "005930")).toBeVisible();
  await session.send("Input.insertText", { text: "삼" });
  await compose("ㅅ");
  await compose("성");
  await session.send("Input.insertText", { text: "성" });
  await expect(input(page)).toHaveValue("삼성");
  await expect(input(page)).toBeFocused();
  await expect(option(page, "005930")).toBeVisible();
});

test("찾기에서도 ETF 거르기와 명령이 그대로 찾아진다", async ({ page }) => {
  await page.goto("/?screen=find");
  await input(page).fill("K");
  const filter = findScreen(page).getByRole("group", { name: "시장 필터" });
  await filter.getByRole("button", { name: "ETF", exact: true }).click();
  await expect(option(page, "069500")).toBeVisible();
  await expect(option(page, "035720")).toHaveCount(0);

  await input(page).fill(">매매 복기");
  await findScreen(page).getByRole("option", { name: /매매 복기 열기/ }).click();
  await expect(page).toHaveURL(/journal/);
});

test("찾기에는 머리의 돋보기가 없고 다른 화면의 돋보기는 검색 창을 연다", async ({ page }) => {
  await page.goto("/?screen=find");
  await expect(input(page)).toBeVisible();
  await expect(page.getByTestId("phone-site-header").getByRole("button", { name: "종목 검색" })).toHaveCount(0);

  await phoneView(page, "스크리너").click();
  await openPhoneSearch(page);
  await expect(page.getByRole("dialog", { name: "종목 검색" }).getByRole("combobox", { name: "종목 검색" })).toBeFocused();
  await page.keyboard.press("Escape");

  await phoneTab(page, "순위").click();
  await openPhoneSearch(page);
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
});

for (const width of [360, 390]) {
  for (const theme of ["dark", "light"]) {
    test(`${width}px ${theme} 찾기 결과는 가로로 넘치지 않고 누르는 자리가 44px 이상이다`, async ({ page, scenario }) => {
      seedRecent(scenario, ["005930"]);
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/?screen=find");
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await expectNoHorizontalScroll(page);
      await expectTouchTargets(page);
      await input(page).fill("삼성");
      await expect(option(page, "005930")).toBeVisible();
      await expectNoHorizontalScroll(page);
      await expectTouchTargets(page);
    });
  }
}
