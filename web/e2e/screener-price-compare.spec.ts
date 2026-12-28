import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { Condition } from "../src/api/generated/Condition";
import type { Screen } from "../src/api/generated/Screen";
import { openPhonePlace, phoneChoice } from "./phone";
import { type Scenario, expect, test } from "./screener-harness";
import { editButton, openScreener, panel, savedTo } from "./screener-page";
import { selectOption } from "./select-option";
import { closeEditorWindow, conditionAction, expectSentence, expectSentences, numberToken, renameScreen, savedEditor, sentenceEditor, setNumber } from "./sentence-editor";

const SAME_VALUE = "같은 값끼리는 견줄 수 없습니다. 다른 값이나 앞의 봉을 고르세요.";
const FULL = "조건은 10개까지 넣을 수 있습니다.";

const BULL: Condition = { kind: "price_compare", period: "D", recentBars: 1, left: "close", bar: { kind: "same" }, right: "open", test: { kind: "above" } };
const BEAR: Condition = { ...BULL, test: { kind: "below" } };
const GAP_UP: Condition = { ...BULL, left: "open", bar: { kind: "previous" }, right: "close", test: { kind: "above_by", pct: 3 } };

const sentenceOf = (claim: string) => `주가 비교 일봉 최근 1봉 이내에 ${claim} 봉이 있다`;
const screenOf = (conditions: Condition[]): Screen => ({ id: "price", name: "주가 비교 식", markets: [], exclude: [], conditions });
const newHighs = (count: number): Condition[] => Array.from({ length: count }, () => ({ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 200 }));
const stored = (scenario: Scenario) => scenario.documents.screens().screens[0]!.conditions;
const combo = (scope: Locator, name: string) => scope.getByRole("combobox", { name, exact: true });

function seed(scenario: Scenario, screen: Screen) {
  scenario.documents.saveScreens({ screens: [screen], revision: 1 });
}

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(resolve("../target/ux-screens"), { recursive: true });
  await page.screenshot({ path: resolve(`../target/ux-screens/${name}.png`) });
}

async function newScreen(page: Page) {
  await page.goto("/chart");
  await openScreener(page);
  await panel(page).getByRole("button", { name: "새 조건식", exact: true }).click();
  const editor = sentenceEditor(page);
  await renameScreen(editor, "주가 비교 식");
  return editor;
}

async function search(editor: Locator, opener: string, dialog: string, query: string) {
  await editor.getByRole("button", { name: opener, exact: true }).click();
  const popup = editor.page().getByRole("dialog", { name: dialog, exact: true });
  await popup.getByRole("textbox", { name: "조건 종류 검색", exact: true }).fill(query);
  return popup;
}

const searchAdd = (editor: Locator, query: string) => search(editor, "조건 추가", "조건 추가", query);

async function save(editor: Locator) {
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await savedEditor(editor);
}

test("주가 비교 문장의 칸을 바꿔 저장하고 다시 열면 같은 문장이다", async ({ scenario, page }) => {
  const editor = await newScreen(page);
  const popup = await searchAdd(editor, "주가 비교");
  await popup.getByRole("button", { name: /^주가 비교/ }).click();
  await expectSentence(editor, 1, sentenceOf("종가가 같은 봉 시가보다 높은"));
  await shot(page, "price-compare-dark");

  await selectOption(combo(editor, "조건 1 견주는 값"), "high");
  await selectOption(combo(editor, "조건 1 견줄 값"), "low");
  await combo(editor, "조건 1 견줄 봉").click();
  await page.getByRole("menuitemradio", { name: "N봉 전", exact: true }).click();
  await expect(combo(editor, "조건 1 견줄 봉")).toHaveText("봉 전");
  await setNumber(editor, "조건 1 몇 봉 전", "3");
  await selectOption(combo(editor, "조건 1 견주는 방법"), "equal");
  await expectSentence(editor, 1, sentenceOf("고가가 3봉 전 저가와 같은"));
  await expect(numberToken(editor, "조건 1 차이")).toHaveCount(0);

  await combo(editor, "조건 1 견주는 방법").click();
  await page.getByRole("menuitemradio", { name: "N% 이상 낮은", exact: true }).click();
  await setNumber(editor, "조건 1 차이", "2.5");
  const changed = sentenceOf("고가가 3봉 전 저가보다 2.5% 이상 낮은");
  await expectSentence(editor, 1, changed);
  await save(editor);
  expect(stored(scenario)).toEqual([{ ...BULL, left: "high", bar: { kind: "ago", bars: 3 }, right: "low", test: { kind: "below_by", pct: 2.5 } }]);

  await page.reload();
  await openScreener(page);
  await editButton(page).click();
  await expectSentence(sentenceEditor(page), 1, changed);
});

test("밝은 테마에서도 주가 비교 문장이 보인다", async ({ scenario, page }) => {
  seed(scenario, screenOf([BULL]));
  await page.addInitScript(() => localStorage.setItem("vally.theme", "editorial-light"));
  await page.goto("/chart");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await openScreener(page);
  await editButton(page).click();
  await expectSentence(sentenceEditor(page), 1, sentenceOf("종가가 같은 봉 시가보다 높은"));
  await shot(page, "price-compare-light");
});

test("가격 묶음의 양봉·음봉은 채운 주가 비교 문장을 넣는다", async ({ scenario, page }) => {
  const editor = await newScreen(page);
  const popup = await searchAdd(editor, "가격");
  await expect(popup.getByRole("group", { name: "가격", exact: true }).getByRole("button")).toHaveText([/^신고가/, /^신저가/, /^값 범위/, /^등락률/, /^고점·저점 거리/, /^주가 비교/, /^양봉/, /^음봉/]);
  await popup.getByRole("button", { name: /^양봉/ }).click();
  await (await searchAdd(editor, "음봉")).getByRole("textbox", { name: "조건 종류 검색", exact: true }).press("Enter");
  await expectSentences(editor, [sentenceOf("종가가 같은 봉 시가보다 높은"), sentenceOf("종가가 같은 봉 시가보다 낮은")]);
  await save(editor);
  expect(stored(scenario)).toEqual([BULL, BEAR]);
});

const SEARCHED = [
  { group: "장대양봉과 도지", names: [["장대양봉", ["종가가 같은 봉 시가보다 5% 이상 높은"]], ["도지", ["종가가 같은 봉 시가와 같은"]]] },
  { group: "갭", names: [["갭상승", ["시가가 직전 봉 종가보다 3% 이상 높은"]], ["갭하락", ["시가가 직전 봉 종가보다 3% 이상 낮은"]]] },
  { group: "전일 고가와 저가", names: [["전일고가돌파", ["종가가 직전 봉 고가보다 높은"]], ["전일 저가 이탈", ["종가가 직전 봉 저가보다 낮은"]]] },
  {
    group: "두 줄",
    names: [
      ["윗꼬리 없는 양봉", ["종가가 같은 봉 고가와 같은", "종가가 같은 봉 시가보다 높은"]],
      ["갭상승 뒤 음봉", ["시가가 직전 봉 종가보다 3% 이상 높은", "종가가 같은 봉 시가보다 낮은"]],
    ],
  },
] as const;

for (const { group, names } of SEARCHED) {
  test(`검색 이름 ${group}은 채운 문장을 넣는다`, async ({ page }) => {
    const editor = await newScreen(page);
    for (const [query, claims] of names) {
      const popup = await searchAdd(editor, query);
      await shot(page, `price-compare-search-${query}`);
      await popup.getByRole("textbox", { name: "조건 종류 검색", exact: true }).press("Enter");
      await expectSentences(editor, claims.map(sentenceOf));
      for (let line = claims.length; line > 0; line -= 1) await conditionAction(editor, line, "조건 지우기");
    }
  });
}

test("조건이 10개를 넘는 바로가기는 넣지 않고 알리며 다음 변경에 안내가 사라진다", async ({ scenario, page }) => {
  seed(scenario, screenOf(newHighs(9)));
  await page.goto("/chart");
  await openScreener(page);
  await editButton(page).click();
  const editor = sentenceEditor(page);
  const lines = editor.getByRole("list", { name: "조건", exact: true }).getByRole("listitem");

  await (await searchAdd(editor, "갭상승 뒤 음봉")).getByRole("button", { name: /^갭상승 뒤 음봉/ }).click();
  await expect(editor.getByRole("alert").filter({ hasText: FULL })).toBeVisible();
  await expect(lines).toHaveCount(9);
  await setNumber(editor, "조건 1 최근 기간", "2");
  await expect(editor.getByText(FULL, { exact: true })).toHaveCount(0);

  await (await search(editor, "조건 1 종류", "조건 1 종류 바꾸기", "갭상승 뒤 음봉")).getByRole("button", { name: /^갭상승 뒤 음봉/ }).click();
  await expect(lines).toHaveCount(10);
  await (await search(editor, "조건 3 종류", "조건 3 종류 바꾸기", "윗꼬리 없는 양봉")).getByRole("button", { name: /^윗꼬리 없는 양봉/ }).click();
  await expect(editor.getByRole("alert").filter({ hasText: FULL })).toBeVisible();
  await expect(editor.getByText(FULL, { exact: true })).toHaveCount(1);
  await expect(lines).toHaveCount(10);
});

test("같은 봉의 같은 값은 오류를 보이고 저장과 찾기를 막는다", async ({ scenario, page }) => {
  const searched: unknown[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== "/api/screener/live") return;
    const conditions = (request.postDataJSON() as { screen: Screen }).screen.conditions;
    if (conditions.some((condition) => condition.kind === "price_compare" && condition.left === condition.right)) searched.push(conditions);
  });
  const editor = await newScreen(page);
  await (await searchAdd(editor, "주가 비교")).getByRole("button", { name: /^주가 비교/ }).click();
  await selectOption(combo(editor, "조건 1 견줄 값"), "close");
  await expect(editor.getByRole("alert")).toHaveText(SAME_VALUE);
  await shot(page, "price-compare-same-value");

  await page.keyboard.press("Control+Enter");
  await closeEditorWindow(page);
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await expect(combo(editor, "조건 1 견줄 값")).toBeFocused();
  await expect(combo(editor, "조건 1 견줄 값")).toHaveAttribute("aria-invalid", "true");
  expect(scenario.documents.screens().screens).toEqual([]);
  expect(searched).toEqual([]);
});

test("과거 탭은 분봉 주가 비교를 분봉 이유로 거절한다", async ({ scenario, page }) => {
  seed(scenario, screenOf([{ ...BULL, period: "5m" }]));
  await page.goto("/chart");
  await openScreener(page);
  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await editButton(page).click();
  await expect(sentenceEditor(page).getByRole("alert").filter({ hasText: "분봉 조건은 지난 날짜에는 실행할 수 없습니다" })).toBeVisible();
});

test.describe("휴대폰", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  async function openConditions(page: Page) {
    await page.goto("/chart?screen=home");
    await openPhonePlace(page, "조건검색");
    await phoneChoice(page, "조건검색 보기").getByRole("radio", { name: "조건", exact: true }).click();
  }

  test("양봉을 넣고 칸을 고쳐 저장한다", async ({ scenario, page }) => {
    seed(scenario, screenOf([]));
    await openConditions(page);
    await page.getByTestId("phone-screener-add-cond").click();
    await page.getByTestId("phone-screener-add-sheet").getByRole("button", { name: /^양봉/ }).click();
    const sheet = page.getByTestId("phone-screener-cond-sheet");
    await expect(combo(sheet, "조건 1 견줄 값")).toHaveText("시가");
    await shot(page, "price-compare-phone");
    await selectOption(combo(sheet, "조건 1 견줄 봉"), "previous");
    await selectOption(combo(sheet, "조건 1 견줄 값"), "high");
    await sheet.getByTestId("phone-screener-sheet-done").click();
    await expect(page.getByTestId("phone-screener-cond-item")).toContainText("종가가 직전 봉 고가보다 높은");
    const saved = savedTo(page, "/api/screens");
    await page.getByTestId("phone-screener-apply-btn").click();
    await saved;
    expect(stored(scenario)).toEqual([{ ...BULL, bar: { kind: "previous" }, right: "high" }]);
  });

  for (const width of [320, 360, 390]) {
    test(`폭 ${width}px 조건 목록에서 높은지 낮은지까지 보인다`, async ({ scenario, page }) => {
      await page.setViewportSize({ width, height: 844 });
      const gapDown: Condition = { ...GAP_UP, test: { kind: "below_by", pct: 3 } };
      seed(scenario, screenOf([BULL, BEAR, GAP_UP, gapDown]));
      await openConditions(page);
      const values = page.getByTestId("phone-screener-cond-item").locator(".phone-scr-li-val-text");
      await expect(values).toHaveText([/높은$/, /낮은$/, /높은$/, /낮은$/]);
      expect(await values.evaluateAll((texts) => texts.filter((text) => text.scrollWidth > text.clientWidth).map((text) => text.textContent))).toEqual([]);
      await shot(page, `price-compare-phone-list-${width}`);
    });
  }

  test("두 줄 바로가기가 10개를 넘으면 시트 안에서 알린다", async ({ scenario, page }) => {
    seed(scenario, screenOf([...newHighs(8), GAP_UP]));
    await openConditions(page);
    await page.getByTestId("phone-screener-add-cond").click();
    const sheet = page.getByTestId("phone-screener-add-sheet");
    await sheet.getByRole("searchbox", { name: "조건 종류 검색", exact: true }).fill("갭상승 뒤 음봉");
    await sheet.getByRole("button", { name: /^갭상승 뒤 음봉/ }).click();
    await expect(sheet.getByRole("alert")).toHaveText(FULL);
    await expect(page.getByTestId("phone-screener-cond-item")).toHaveCount(9);
  });
});
