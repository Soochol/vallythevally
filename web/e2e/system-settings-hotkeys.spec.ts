import type { Page } from "@playwright/test";
import { cell, expect, test } from "./harness";
import { expectTouchTargets, openPhoneMoreItem } from "./phone";
import { openSystemSettings } from "./system-menu";

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const tab = (page: Page, name: string) => dialog(page).getByRole("tab", { name: new RegExp(`^${name}`) });
const panel = (page: Page) => dialog(page).getByRole("tabpanel");
const keyboard = (page: Page) => page.getByRole("group", { name: "키보드 그림" });
const noHorizontalScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

async function openHotkeys(page: Page) {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await tab(page, "단축키").click();
  await expect(panel(page).getByRole("searchbox", { name: "단축키 찾기" })).toBeVisible();
}

async function expandAllKeyless(page: Page) {
  const folds = panel(page).getByRole("button", { name: /^키가 없는 동작 \d+개$/ });
  while ((await folds.count()) > 0) await folds.first().click();
}

const groupTabs = (page: Page) => panel(page).getByRole("radiogroup", { name: "단축키 묶음" });
const showGroup = (page: Page, name: string) => groupTabs(page).getByRole("radio", { name, exact: true }).click();

async function countNamesAcrossGroups(page: Page, prepare: () => Promise<void>) {
  let total = 0;
  for (const radio of await groupTabs(page).getByRole("radio").all()) {
    await radio.click();
    await prepare();
    expect(await clippedNames(page)).toEqual([]);
    total += await panel(page).locator("[data-hk-name]").count();
  }
  return total;
}

const clippedNames = (page: Page) =>
  panel(page)
    .locator("[data-hk-name]")
    .evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));

test("좁은 데스크톱 폭에서 키보드 그림이 넘치지 않고 안내 문구가 한 줄로 읽힌다", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 700 });
  await openHotkeys(page);
  const caption = panel(page).getByText("한 번에 누르는 키", { exact: true });
  for (const width of [768, 800, 853, 959, 960]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(keyboard(page)).toBeVisible();
    await expect.poll(() => dialog(page).locator(".sys-body").evaluate((body) => body.scrollWidth - body.clientWidth), { message: String(width) }).toBe(0);
    await expect.poll(() => caption.evaluate((node) => Math.round(node.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight))), { message: String(width) }).toBe(1);
  }
});

test.describe("1440px 폭", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("모든 동작 이름이 잘리지 않는다", async ({ page }) => {
    await openHotkeys(page);
    expect(await countNamesAcrossGroups(page, async () => {})).toBeGreaterThan(10);

    const expandedTotal = await countNamesAcrossGroups(page, async () => {
      await expandAllKeyless(page);
    });
    expect(expandedTotal).toBeGreaterThan(30);

    await panel(page).getByRole("searchbox", { name: "단축키 찾기" }).fill("분");
    expect(await clippedNames(page)).toEqual([]);
  });

  test("키보드 그림은 Alt 조합과 걸린 키의 동작 이름을 보이고 5줄이다", async ({ page }) => {
    await openHotkeys(page);
    await expect(keyboard(page).locator(".hk-kr")).toHaveCount(5);
    await expect(panel(page).getByRole("status")).toContainText("한 번에 누르는 키");
    await expect(keyboard(page).getByRole("button", { name: "D 일", exact: true })).toHaveAttribute("data-kind", "bound");
    await expect(keyboard(page).getByRole("button", { name: "Q 빈 키", exact: true })).toHaveAttribute("data-kind", "empty");

    await keyboard(page).getByRole("button", { name: "Alt 조합 보기" }).click();
    await expect(keyboard(page).getByRole("button", { name: "Alt+W 관심종목 창 보이기" })).toHaveAttribute("data-kind", "bound");
    await keyboard(page).getByRole("button", { name: "Alt+W 관심종목 창 보이기" }).click();
    await expect(panel(page).getByRole("status")).toContainText("관심종목 창 보이기");
  });

  test("키를 바꾸면 그림이 바뀌고 Tab 정지점은 그림에 하나뿐이다", async ({ page }) => {
    await openHotkeys(page);
    const stops = keyboard(page).locator("button:not([tabindex='-1'])");
    await expect(stops).toHaveCount(1);
    await showGroup(page, "봉 주기");
    await panel(page).getByRole("button", { name: "일에 키 추가", exact: true }).click();
    await page.keyboard.press("Q");
    await expect(keyboard(page).getByRole("button", { name: "Q 일" })).toHaveAttribute("data-kind", "bound");
    await panel(page).getByRole("button", { name: "일에서 D 빼기", exact: true }).click();
    await expect(keyboard(page).getByRole("button", { name: "D 빈 키", exact: true })).toHaveAttribute("data-kind", "empty");
  });

  test("모두 처음 값으로는 확인창을 거친다", async ({ page }) => {
    await openHotkeys(page);
    await showGroup(page, "봉 주기");
    await panel(page).getByRole("button", { name: "일에 키 추가", exact: true }).click();
    await page.keyboard.press("Q");
    await panel(page).getByRole("button", { name: "모두 처음 값으로" }).click();
    const confirm = page.getByRole("alertdialog", { name: "단축키를 모두 처음 값으로 되돌릴까요?" });
    await expect(confirm).toContainText("D, Q → D");
    await confirm.getByRole("button", { name: "되돌리기" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(keyboard(page).getByRole("button", { name: "Q 빈 키", exact: true })).toBeVisible();
  });

  test("행에 올리거나 초점을 두면 자리 이동 없이 빼기와 키 추가가 보이고 키 없는 줄은 키 추가를 유지한다", async ({ page }) => {
    await openHotkeys(page);
    await showGroup(page, "봉 주기");
    const row = panel(page).locator('li[data-action="period:D"]');
    const chip = row.locator(".hk-key").first();
    const removeBtn = chip.locator(".hk-key-remove");
    const addBtn = row.locator(".hk-key-add");

    await expect(removeBtn).toHaveCSS("opacity", "0");
    await expect(addBtn).toHaveCSS("opacity", "0");

    const rowBefore = await row.boundingBox();
    const chipBefore = await chip.boundingBox();
    expect(rowBefore).not.toBeNull();
    expect(chipBefore).not.toBeNull();

    await row.hover();
    await expect(removeBtn).toHaveCSS("opacity", "1");
    await expect(addBtn).toHaveCSS("opacity", "1");

    const rowAfter = await row.boundingBox();
    const chipAfter = await chip.boundingBox();
    expect(rowAfter?.height).toBe(rowBefore?.height);
    expect(chipAfter?.x).toBe(chipBefore?.x);

    await removeBtn.hover();
    await expect(chip.locator(".ui-kbd").first()).toHaveCSS("text-decoration-line", /line-through/);

    await page.mouse.move(0, 0);
    await expect(removeBtn).toHaveCSS("opacity", "0");
    await expect(addBtn).toHaveCSS("opacity", "0");

    await addBtn.focus();
    await expect(removeBtn).toHaveCSS("opacity", "1");
    await expect(addBtn).toHaveCSS("opacity", "1");

    await removeBtn.click();
    await page.mouse.move(0, 0);
    await expect(row).not.toContainText("없음");
    await expect(row.locator(".hk-key")).toHaveCount(0);
    await expect(addBtn).toHaveCSS("opacity", "1");
  });
});

test.describe("390px 폭", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("휴대폰 시스템 설정에는 단축키 메뉴가 없고 가로 스크롤과 터치 대상 기준을 지킨다", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await dialog(page).getByRole("button", { name: "시스템 설정 목록으로" }).click();
    await expect(tab(page, "증권사 · 계좌")).toBeVisible();
    await expect(tab(page, "화면")).toBeVisible();
    await expect(tab(page, "단축키")).toHaveCount(0);
    await expect(keyboard(page)).toHaveCount(0);
    await expect(panel(page).getByRole("searchbox", { name: "단축키 찾기" })).toHaveCount(0);
    await noHorizontalScroll(page);
    await expectTouchTargets(page);
  });
});
