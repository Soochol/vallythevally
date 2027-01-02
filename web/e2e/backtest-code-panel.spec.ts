import type { Page } from "@playwright/test";
import { expect, test } from "./harness";
import { serveBacktest } from "./fixtures/backtest-data";

const strategyBar = (page: Page) => page.getByRole("group", { name: "전략", exact: true });
const topToggle = (page: Page) => strategyBar(page).getByRole("button", { name: "전략 코드" });
const rail = (page: Page) => page.getByRole("navigation", { name: "옆 막대" });
const railToggle = (page: Page) => rail(page).getByRole("button", { name: "전략 코드" });
const panel = (page: Page) => page.getByRole("complementary", { name: "전략 코드 판" });
const code = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const results = (page: Page) => page.getByRole("region", { name: "백테스트 결과" });
const boundary = (page: Page) => page.getByRole("separator", { name: "결과와 코드 경계" });
const codeText = (page: Page) => code(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
const expectCode = (page: Page) => expect.poll(() => codeText(page));
const widthOf = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!.width;

test.beforeEach(async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.locator(".bt-headline-title")).toBeVisible();
});

test("위쪽 단추와 옆 막대 단추는 누가 열고 닫아도 눌린 상태가 같고, 닫기 단추와 Esc와 Ctrl+\\로 닫힌다", async ({ page }) => {
  const bothPressed = async (pressed: boolean) => {
    await expect(topToggle(page)).toHaveAttribute("aria-pressed", String(pressed));
    await expect(railToggle(page)).toHaveAttribute("aria-pressed", String(pressed));
    await expect(panel(page)).toHaveCount(pressed ? 1 : 0);
  };
  await bothPressed(false);
  const faceOf = (toggle: ReturnType<typeof topToggle>) => toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.mouse.move(0, 0);
  const off = await faceOf(topToggle(page));
  await railToggle(page).click();
  await bothPressed(true);
  await expect.poll(() => faceOf(topToggle(page))).not.toBe(off);
  await railToggle(page).click();
  await bothPressed(false);
  await expect.poll(() => faceOf(topToggle(page))).toBe(off);
  await topToggle(page).click();
  await bothPressed(true);
  await railToggle(page).click();
  await bothPressed(false);
  await railToggle(page).click();
  await bothPressed(true);
  await topToggle(page).click();
  await bothPressed(false);

  await railToggle(page).click();
  await panel(page).getByRole("button", { name: "닫기" }).click();
  await bothPressed(false);
  await railToggle(page).click();
  await bothPressed(true);
  await page.keyboard.press("Escape");
  await bothPressed(false);
  await page.keyboard.press("Control+Backslash");
  await bothPressed(true);
  await code(page).click();
  await page.keyboard.press("Escape");
  await bothPressed(false);
  await page.keyboard.press("Control+Backslash");
  await bothPressed(true);
  await page.keyboard.press("Control+Backslash");
  await bothPressed(false);
});

test("차트를 거쳐 온 백테스트에서도 Esc가 판을 닫고, 페이지를 떠나면 닫혀 돌아오면 닫혀 있다", async ({ page }) => {
  await rail(page).getByRole("link", { name: "차트", exact: true }).click();
  await expect(page.locator(".page-stage")).toHaveCount(0);
  await rail(page).getByRole("link", { name: "백테스트", exact: true }).click();
  await railToggle(page).click();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);

  await railToggle(page).click();
  await expect(panel(page)).toBeVisible();
  await rail(page).getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await rail(page).getByRole("link", { name: "백테스트", exact: true }).click();
  await expect(topToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(panel(page)).toHaveCount(0);
});

test("닫았다 열어도 코드와 되돌리기 기록이 남아 Ctrl+Z와 되돌리기가 먹는다", async ({ page }) => {
  await topToggle(page).click();
  const before = await codeText(page);
  await code(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("# 메모");
  await expectCode(page).toBe(`${before}# 메모`);
  await topToggle(page).click();
  await expect(panel(page)).toHaveCount(0);
  await topToggle(page).click();
  await expectCode(page).toBe(`${before}# 메모`);
  await code(page).focus();
  await page.keyboard.press("Control+z");
  await expectCode(page).toBe(before);

  await page.getByRole("group", { name: "예시 문장" }).getByRole("button", { name: "손절 10%로 바꿔줘" }).click();
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(10)"));
  await topToggle(page).click();
  await topToggle(page).click();
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(10)"));
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
  await expect(panel(page).getByRole("button", { name: "되돌리기" })).toBeDisabled();
});

test("함수 사전을 열 수 있고, 되돌리기와 다시 하기가 머리 단추와 같은 이력을 쓴다", async ({ page }) => {
  await topToggle(page).click();
  const before = await codeText(page);
  await panel(page).getByRole("button", { name: "함수 사전" }).click();
  const dictionary = panel(page).getByRole("region", { name: "함수 사전" });
  await expect(dictionary).toBeVisible();
  await code(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("x = 1");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("y = 2");
  const after = await codeText(page);
  await page.keyboard.press("Control+z");
  await expectCode(page).not.toBe(after);
  await page.keyboard.press("Control+Shift+z");
  await expectCode(page).toBe(after);
  const undo = panel(page).getByRole("button", { name: "되돌리기" });
  for (let step = 0; step < 6 && (await undo.isEnabled()); step += 1) await undo.click();
  await expectCode(page).toBe(before);
});

test("틀린 줄을 누르면 그 줄로 가고 고치기로 바로잡는다", async ({ page }) => {
  await topToggle(page).click();
  const before = await codeText(page);
  await code(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("x = smaa(close, 5)");
  const errors = page.getByRole("list", { name: "코드 오류" });
  await expect(errors).toBeVisible();
  await page.keyboard.press("Control+Home");
  await errors.getByRole("button").first().click();
  await expect(page.locator(".cm-activeLine")).toContainText("smaa");
  await errors.getByRole("button", { name: /^고치기/ }).click();
  await expectCode(page).toBe(`${before}x = sma(close, 5)`);
  await expect(errors).toHaveCount(0);
});

test("Esc는 이름 칸, 팝오버, 자동 완성 목록을 먼저 닫고 판은 그대로 둔다", async ({ page }) => {
  await topToggle(page).click();
  const name = page.getByRole("textbox", { name: "전략 이름" });
  await name.fill("바꾸다 만 이름");
  await name.press("Escape");
  await expect(name).toHaveValue("60일 신고가 돌파");
  await expect(panel(page)).toBeVisible();

  await page.getByRole("button", { name: "계산 조건" }).click();
  const conditions = page.getByRole("dialog", { name: "계산 조건" });
  await expect(conditions).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(conditions).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  await code(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("x = sm");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("닫은 동안 오류가 있는 더 긴 코드로 되돌려도 다시 열어 고칠 수 있다", async ({ page }) => {
  await topToggle(page).click();
  await code(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(`${"# 메모\n".repeat(120)}import os`);
  await expect(page.getByRole("list", { name: "코드 오류" })).toBeVisible();
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  await page.getByRole("dialog", { name: "새 전략" }).getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(page.getByRole("list", { name: "코드 오류" })).toHaveCount(0);
  await topToggle(page).click();
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(page.getByRole("note")).toBeVisible();
  await topToggle(page).click();
  await expect(code(page)).toBeVisible();
  await expect(page.getByRole("list", { name: "코드 오류" })).toBeVisible();
  await expect(page.locator(".bt-headline-title")).toBeVisible();
});

test("고치러 가기는 판을 열고 문제가 난 줄에 커서를 둔다", async ({ page }) => {
  await topToggle(page).click();
  await code(page).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.insertText("import os\n");
  await expect(page.getByRole("list", { name: "코드 오류" }).getByRole("listitem")).toHaveAttribute("data-line", "3");
  await page.keyboard.press("Control+Home");
  await topToggle(page).click();
  await page.getByRole("note").getByRole("button", { name: "고치러 가기" }).click();
  await expect(code(page)).toBeFocused();
  await page.keyboard.insertText("Z");
  await expect.poll(async () => (await codeText(page)).split("\n").findIndex((line) => line.includes("Z"))).toBe(2);
});

for (const { width, narrowest } of [{ width: 1440, narrowest: 439 }, { width: 1024, narrowest: 439 }, { width: 768, narrowest: 320 }]) {
  test(`${width}px에서 판을 열면 결과가 왼쪽에 남아 가로로 넘치지 않고 누르고 굴릴 수 있다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await topToggle(page).click();
    await expect(panel(page)).toBeVisible();
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".page-stage, .bt-report")].map((el) => el.scrollWidth - el.clientWidth));
    expect(Math.max(...overflow)).toBeLessThanOrEqual(1);
    const left = (await results(page).boundingBox())!;
    const sheet = (await panel(page).boundingBox())!;
    expect(left.x + left.width).toBeLessThanOrEqual(sheet.x);
    expect(sheet.width).toBeGreaterThanOrEqual(narrowest);
    await expect(panel(page).locator(".ci-title")).toBeVisible();
    for (const action of await panel(page).getByRole("button", { disabled: false }).all()) await action.click({ trial: true });

    await page.getByRole("button", { name: "전체 지표" }).click();
    const metrics = page.getByRole("dialog", { name: "전체 지표" });
    await expect(metrics).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(metrics).toHaveCount(0);
    await expect(panel(page)).toBeVisible();

    const headline = page.locator(".bt-headline-title");
    const top = (await headline.boundingBox())!.y;
    await page.mouse.move(left.x + left.width / 2, 600);
    await page.mouse.wheel(0, 400);
    await expect.poll(async () => (await headline.boundingBox())!.y).toBeLessThan(top);
  });
}

test("판 머리는 고치는 전략의 이름을 보이고 코드에서 이름을 바꾸면 따라 바뀐다", async ({ page }) => {
  await topToggle(page).click();
  const title = panel(page).locator(".ci-title");
  const written = /strategy\("([^"]+)"/.exec(await codeText(page))![1]!;
  await expect(title).toHaveText(written);
  await code(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('strategy("거래대금이 두 배로 늘어난 날 종가에 사서 닷새 뒤에 파는 전략")\nbuy(when=close > open)\n');
  await expect(title).toHaveText("거래대금이 두 배로 늘어난 날 종가에 사서 닷새 뒤에 파는 전략");
  await page.setViewportSize({ width: 768, height: 900 });
  const name = (await title.boundingBox())!;
  const close = (await panel(page).getByRole("button", { name: "닫기" }).boundingBox())!;
  expect(name.x + name.width).toBeLessThanOrEqual(close.x);
});

test("경계를 끌면 결과와 판의 폭이 함께 바뀌고 다시 열어도 남는다", async ({ page }) => {
  await topToggle(page).click();
  await expect(panel(page)).toBeVisible();
  const before = { results: await widthOf(results(page)), panel: await widthOf(panel(page)) };
  const handle = (await boundary(page).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - 120, handle.y + handle.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => widthOf(panel(page))).toBeCloseTo(before.panel + 120, -1);
  await expect.poll(() => widthOf(results(page))).toBeLessThan(before.results - 80);
  const dragged = await widthOf(panel(page));
  await topToggle(page).click();
  await topToggle(page).click();
  await expect.poll(() => widthOf(panel(page))).toBeCloseTo(dragged, 0);
});
