import type { Locator, Page, TestInfo } from "@playwright/test";
import type { Condition } from "../src/api/generated/Condition";
import type { Screen } from "../src/api/generated/Screen";
import { openPhonePlace, phoneChoice } from "./phone";
import { defaultHistoryResult, highResult, readyStatus, type ScreenerScenario } from "./fixtures/screener";
import { type Scenario, expect, test } from "./screener-harness";
import { editButton, openScreener, panel, results, rows, savedTo } from "./screener-page";
import { savedEditor, sentenceEditor } from "./sentence-editor";

const high = (n: number): Condition => ({ kind: "new_high", period: "D", recentBars: 1, field: "high", n });
const screenOf = (ns: number[], orWithPrevious?: number[]): Screen => ({ id: "either", name: "또는 조건식", markets: [], exclude: [], conditions: ns.map(high), ...(orWithPrevious ? { orWithPrevious } : {}) });

const stored = (scenario: Scenario) => scenario.documents.screens().screens[0]!;
const storedShape = (scenario: Scenario) => ({
  values: stored(scenario).conditions.map((condition) => (condition.kind === "new_high" ? condition.n : null)),
  orWithPrevious: stored(scenario).orWithPrevious,
});

function seed(scenario: Scenario, screen: Screen) {
  scenario.documents.saveScreens({ screens: [screen], revision: 1 });
}

function answer(screener: ScreenerScenario, matched: readonly number[][]) {
  screener.showStatus(readyStatus());
  const base = highResult();
  screener.showResult({ ...base, rows: base.rows.slice(0, matched.length).map((row, i) => ({ ...row, matchedConditions: matched[i]! })) });
}

async function openEditor(page: Page) {
  await page.goto("/chart");
  await openScreener(page);
  await editButton(page).click();
  return sentenceEditor(page);
}

const conditionLines = (editor: Locator) => editor.getByRole("list", { name: "조건", exact: true }).getByRole("listitem");
const lineBody = (editor: Locator, line: number) => conditionLines(editor).nth(line - 1).locator(".sentence-line");
const joinButtons = (editor: Locator) => editor.locator(".sentence-join-button");
const grip = (editor: Locator, line: number) => editor.getByRole("button", { name: `조건 ${line} 순서 끌어서 바꾸기`, exact: true });
const blocks = (editor: Locator) => conditionLines(editor).evaluateAll((items) => items.map((item) => item.getAttribute("data-block") ?? "solo"));
const backgroundOf = (target: Locator) => target.evaluate((element) => getComputedStyle(element).backgroundColor);

async function dragTo(page: Page, from: Locator, to: Locator) {
  await from.hover();
  await page.mouse.down();
  await to.hover();
  await to.hover();
}

async function save(editor: Locator) {
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await savedEditor(editor);
}

const shot = (page: Page, testInfo: TestInfo, name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });

test("사이 단추를 누르면 또는으로 바뀌고 두 줄이 한 바탕에 묶이며 저장해 다시 열어도 같다", async ({ scenario, page }, testInfo) => {
  seed(scenario, screenOf([20, 60, 120]));
  const editor = await openEditor(page);
  await expect(joinButtons(editor)).toHaveText(["그리고", "그리고"]);

  await editor.getByRole("button", { name: "조건 1과 2 사이: 그리고", exact: true }).click();

  const or = editor.getByRole("button", { name: "조건 1과 2 사이: 또는", exact: true });
  await expect(or).toBeFocused();
  expect(await blocks(editor)).toEqual(["first", "last", "solo"]);
  await page.mouse.move(0, 0);
  const blockBackground = await backgroundOf(lineBody(editor, 1));
  expect(await backgroundOf(lineBody(editor, 2))).toBe(blockBackground);
  expect(await backgroundOf(lineBody(editor, 3))).not.toBe(blockBackground);
  await shot(page, testInfo, "editor-toggle-dark");
  await save(editor);
  expect(storedShape(scenario)).toEqual({ values: [20, 60, 120], orWithPrevious: [1] });

  await page.reload();
  await openScreener(page);
  await editButton(page).click();
  await expect(joinButtons(sentenceEditor(page))).toHaveText(["또는", "그리고"]);
});

test("묶음의 줄에 끌어 놓으면 들어가고 놓기 전에 놓일 자리가 보인다", async ({ scenario, page }, testInfo) => {
  seed(scenario, screenOf([20, 60, 120], [1]));
  const editor = await openEditor(page);

  await dragTo(page, grip(editor, 3), lineBody(editor, 1));
  await expect(lineBody(editor, 1)).toHaveAttribute("data-drop", "before");
  await expect(lineBody(editor, 1)).toHaveAttribute("data-drop-word", "또는");
  await shot(page, testInfo, "editor-drag-preview");
  await page.mouse.up();

  await expect(joinButtons(editor)).toHaveText(["또는", "또는"]);
  await expect(editor.locator("[data-drop]")).toHaveCount(0);
  await save(editor);
  expect(storedShape(scenario)).toEqual({ values: [120, 20, 60], orWithPrevious: [1, 2] });
});

test("묶음 하나뿐인 조건식에서도 끌어서 밖으로 뺀다", async ({ scenario, page }) => {
  seed(scenario, screenOf([20, 60], [1]));
  const editor = await openEditor(page);

  await dragTo(page, grip(editor, 2), editor.locator('[data-drop-edge="bottom"]'));
  await expect(editor.locator('[data-drop-edge="bottom"]')).toHaveAttribute("data-drop-word", "그리고");
  await page.mouse.up();

  await expect(joinButtons(editor)).toHaveText(["그리고"]);
  await save(editor);
  expect(storedShape(scenario)).toEqual({ values: [20, 60], orWithPrevious: undefined });
});

for (const theme of ["dark", "light"] as const) {
  test(`${theme} 테마에서 편집 창과 맞은 조건 열이 함께 보인다`, async ({ scenario, screener, page }, testInfo) => {
    seed(scenario, screenOf([20, 60, 120], [1]));
    answer(screener, [[0, 2], [1, 2], [0, 1, 2]]);
    if (theme === "light") await page.addInitScript(() => localStorage.setItem("vally.theme", "editorial-light"));
    const editor = await openEditor(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    await expect(results(page).getByRole("columnheader", { name: "맞은 조건" })).toBeVisible();
    const marks = results(page).locator("[data-matched-conditions]").first().locator("[data-hit]");
    await expect(marks).toHaveText(["1", "2", "3"]);
    expect(await marks.evaluateAll((all) => all.map((mark) => mark.getAttribute("data-hit")))).toEqual(["true", "false", "true"]);
    await expect(editor.getByRole("button", { name: "조건 1과 2 사이: 또는", exact: true })).toBeVisible();
    await shot(page, testInfo, `editor-and-results-${theme}`);
  });
}

test("조건이 10개여도 맞은 조건 번호가 열 안에 두 줄로 들어간다", async ({ scenario, screener, page }, testInfo) => {
  seed(scenario, screenOf([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], [1, 2, 3, 4, 5, 6, 7, 8, 9]));
  answer(screener, [[0, 9], [1, 2, 3], [4]]);
  await page.goto("/chart");
  await openScreener(page);

  const cell = results(page).locator('[data-cell="matchedConditions"]').first();
  await expect(cell.locator("[data-hit]")).toHaveCount(10);
  const overflow = await cell.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [...element.querySelectorAll("[data-hit]")].filter((mark) => {
      const at = mark.getBoundingClientRect();
      return at.left < box.left - 0.5 || at.right > box.right + 0.5;
    }).length;
  });
  expect(overflow).toBe(0);
  await expect(rows(page).first().locator("b")).toBeVisible();
  await shot(page, testInfo, "results-ten-conditions");
});

test("과거 탭 결과에도 맞은 조건 열이 보인다", async ({ scenario, screener, page }, testInfo) => {
  seed(scenario, screenOf([20, 60, 120], [1]));
  screener.showStatus(readyStatus());
  screener.showHistory(defaultHistoryResult([
    { symbol: "110030", name: "가상신고가", day: "2026-10-02", close: 71_000, changeRate: 3.5, tradedMillionWon: 85_000, matchedConditions: [0, 2] },
    { symbol: "110050", name: "가상돌파", day: "2026-09-18", close: 45_000, changeRate: -1.2, tradedMillionWon: 21_000, matchedConditions: [1, 2] },
  ]));
  await page.goto("/chart");
  await openScreener(page);
  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();

  await expect(results(page).getByRole("columnheader", { name: "맞은 조건" })).toBeVisible();
  await expect(results(page).getByText("맞은 조건 1, 3")).toHaveCount(1);
  await shot(page, testInfo, "past-results");
});

const PAST_ROWS = [
  { symbol: "110030", name: "가상신고가", day: "2026-10-02", close: 71_000, changeRate: 3.5, tradedMillionWon: 85_000, matchedConditions: [0, 1] },
  { symbol: "110050", name: "가상돌파", day: "2025-12-02", close: 1_245_000, changeRate: -12.34, tradedMillionWon: 21_000, matchedConditions: [1] },
];
const TEN = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

async function searchPastAt(page: Page, screener: ScreenerScenario, width: number) {
  screener.showStatus(readyStatus());
  screener.showHistory(defaultHistoryResult(PAST_ROWS));
  await page.goto("/chart");
  await openScreener(page);
  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await panel(page).locator("xpath=ancestor::*[@data-canvas-window]").evaluate((frame, px) => {
    frame.style.left = "0px";
    frame.style.width = `${px}px`;
  }, width);
  await expect(results(page).locator("tbody tr[data-row-key]")).toHaveCount(PAST_ROWS.length);
  await panel(page).getByRole("button", { name: "정렬: 매칭일 내림차순" }).click();
  await page.getByRole("menu", { name: "과거 결과 정렬", exact: true }).getByRole("menuitemradio", { name: "등락률" }).click();
}

const pastLayout = (page: Page) =>
  results(page).locator("table").evaluate((table) => {
    const scroller = table.parentElement!;
    const cells = [...table.querySelectorAll("tbody tr[data-row-key] > td")];
    const names = [...table.querySelectorAll("tbody tr[data-row-key] b")];
    return {
      panel: scroller.clientWidth,
      table: Math.round(table.getBoundingClientRect().width),
      narrowestName: Math.min(...names.map((name) => Math.round(name.getBoundingClientRect().width))),
      cellsOutside: cells.filter((cell) => cell.getBoundingClientRect().right > scroller.getBoundingClientRect().right + 0.5).length,
    };
  });

for (const count of [2, 10]) {
  for (const width of [280, 320]) {
    test(`과거 탭 ${width}px에서 조건 ${count}개짜리 또는 조건식도 이름이 보이고 표가 창을 넘지 않는다`, async ({ scenario, screener, page }, testInfo) => {
      const ns = TEN.slice(0, count);
      seed(scenario, screenOf(ns, ns.slice(1).map((_, i) => i + 1)));
      await searchPastAt(page, screener, width);

      const layout = await pastLayout(page);
      await panel(page).screenshot({ path: testInfo.outputPath(`past-${count}-${width}.png`) });
      expect(layout.narrowestName, JSON.stringify(layout)).toBeGreaterThanOrEqual(32);
      expect(layout.table, JSON.stringify(layout)).toBeLessThanOrEqual(layout.panel);
      expect(layout.cellsOutside, JSON.stringify(layout)).toBe(0);
      const dated = results(page).locator('tbody tr[data-row-key] [data-cell="day"]');
      await expect(dated).toHaveText([/10-02$/, /12-02$/]);
      const fit = await dated.evaluateAll((cells) => cells.map((cell) => ({
        cut: cell.scrollWidth - cell.clientWidth,
        clear: cell.closest("tr")!.querySelector("[data-direction]")!.getBoundingClientRect().left - cell.getBoundingClientRect().right,
      })));
      expect(fit.map((day) => day.cut), JSON.stringify(fit)).toEqual([0, 0]);
      expect(Math.min(...fit.map((day) => day.clear)), JSON.stringify(fit)).toBeGreaterThanOrEqual(4);
    });
  }
}

test("과거 탭에서 등락률로 정렬한 또는 없는 조건식은 매칭일 열과 거래대금을 그대로 둔다", async ({ scenario, screener, page }) => {
  seed(scenario, screenOf([20, 60]));
  await searchPastAt(page, screener, 280);

  await expect(results(page).getByRole("columnheader", { name: "매칭일" })).toHaveCount(1);
  await expect(results(page).locator('tbody tr[data-row-key] [data-cell="tradedMillionWon"]')).toHaveCount(PAST_ROWS.length);
});

test.describe("휴대폰", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  async function openConditions(page: Page) {
    await page.goto("/chart?screen=home");
    await openPhonePlace(page, "조건검색");
    await phoneChoice(page, "조건검색 보기").getByRole("radio", { name: "조건", exact: true }).click();
  }

  const items = (page: Page) => page.getByTestId("phone-screener-cond-item");

  test("목록은 묶음을 한 바탕에 두고 또는만 적는다", async ({ scenario, page }, testInfo) => {
    seed(scenario, screenOf([20, 60, 120], [1]));
    await openConditions(page);

    const pane = page.getByTestId("phone-screener-conditions-pane");
    await expect(items(page)).toHaveCount(3);
    await expect(pane.locator(".phone-scr-line[data-block]").getByTestId("phone-screener-cond-item")).toHaveCount(2);
    await expect(pane.getByText("또는", { exact: true })).toHaveCount(1);
    await expect(pane.getByText("그리고", { exact: true })).toHaveCount(0);
    await shot(page, testInfo, "phone-conditions");
  });

  for (const joinedBefore of [undefined, [1]]) {
    test(`조건 창에서 ${joinedBefore ? "그리고로 풀고" : "또는으로 묶고"} 닫으면 누른 조건으로 초점이 돌아온다`, async ({ scenario, page }) => {
      seed(scenario, screenOf([20, 60, 120], joinedBefore));
      await openConditions(page);
      await items(page).nth(1).focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByTestId("phone-screener-cond-sheet");
      const choice = sheet.getByRole("group", { name: "위 조건과", exact: true }).getByRole("button", { name: joinedBefore ? "그리고" : "또는", exact: true });

      await choice.click();
      await expect(choice).toHaveAttribute("aria-pressed", "true");
      await sheet.getByTestId("phone-screener-sheet-done").click();

      await expect(sheet).toBeHidden();
      await expect(items(page).nth(1)).toBeFocused();
    });
  }

  test("조건 창에서 위·아래와의 이음을 고르고 저장하면 결과 요약에 괄호로 적힌다", async ({ scenario, screener, page }, testInfo) => {
    seed(scenario, screenOf([20, 60, 120]));
    answer(screener, [[0, 1, 2]]);
    await openConditions(page);
    await items(page).nth(1).click();
    const sheet = page.getByTestId("phone-screener-cond-sheet");
    const above = sheet.getByRole("group", { name: "위 조건과", exact: true });
    await expect(sheet.getByRole("group", { name: "아래 조건과", exact: true })).toBeVisible();

    await above.getByRole("button", { name: "또는", exact: true }).click();

    await expect(above.getByRole("button", { name: "또는", exact: true })).toHaveAttribute("aria-pressed", "true");
    for (const button of await above.getByRole("button").all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await shot(page, testInfo, "phone-condition-sheet");
    await sheet.getByTestId("phone-screener-sheet-done").click();
    const saved = savedTo(page, "/api/screens");
    await page.getByTestId("phone-screener-apply-btn").click();
    await saved;
    expect(storedShape(scenario)).toEqual({ values: [20, 60, 120], orWithPrevious: [1] });
    await expect(page.getByTestId("phone-screener-condition-summary").locator(".phone-scr-cond-line")).toHaveText("(20일 고가 돌파 또는 60일 고가 돌파) 그리고 120일 고가 돌파");
    await shot(page, testInfo, "phone-summary");
  });

  test("첫 조건의 창에는 아래 조건과만 있다", async ({ scenario, page }) => {
    seed(scenario, screenOf([20, 60]));
    await openConditions(page);
    await items(page).first().click();
    const sheet = page.getByTestId("phone-screener-cond-sheet");

    await expect(sheet.getByRole("group", { name: "아래 조건과", exact: true })).toBeVisible();
    await expect(sheet.getByRole("group", { name: "위 조건과", exact: true })).toHaveCount(0);
  });
});
