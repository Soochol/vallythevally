import type { Locator, Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerResult } from "../src/api/generated/ScreenerResult";
import type { Screens } from "../src/api/generated/Screens";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneMoreItem } from "./phone";
import { type Scenario, expect, test } from "./screener-harness";
import { openScreener, panel, results, rows, savedTo, screenChooser, rerun, resultSummary } from "./screener-page";
import { allResult, readyStatus } from "./fixtures/screener";
import { addCondition, expectSentence, fillNumber, renameScreen, sentenceEditor } from "./sentence-editor";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const STALE = "다른 탭이나 기기에서 조건식 목록이 바뀌어 덮어쓰지 않았습니다";
const CHANGED = "변경됨";

test.use({ viewport: PHONE });

const screenOf = (id: string, name: string): Screen => ({ id, name, markets: [], exclude: [], conditions: [] });
const stored = async (scenario: Scenario): Promise<Screens> => scenario.documents.screens();
const dialogOf = (page: Page, title: string) => page.getByRole("dialog", { name: title, exact: true });
const nameField = (dialog: Locator) => dialog.getByRole("textbox", { name: "이름", exact: true });
const unsaved = (page: Page) => panel(page).getByText(CHANGED, { exact: true });
const unavailable = JSON.stringify({ error: { code: "unavailable", message: "시험용 저장 실패" } });

async function store(scenario: Scenario, screens: Screen[]) {
  const { revision } = await stored(scenario);
  scenario.documents.saveScreens({ screens, revision: revision + 1 });
}

async function openPhone(page: Page) {
  await openPhoneMoreItem(page, "스크리너");
  await expect(screenChooser(page).or(panel(page).getByText("저장한 조건식이 없습니다"))).toBeVisible();
}

async function startPhone(scenario: Scenario, page: Page, screens: Screen[]) {
  await store(scenario, screens);
  await page.goto("/");
  await openPhone(page);
}

async function editChosen(page: Page, title = "조건식 편집") {
  await panel(page).getByRole("button", { name: /^조건 \d+개 편집$/ }).click();
  const dialog = dialogOf(page, title);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function createScreen(page: Page) {
  await expect(panel(page).getByRole("button", { name: "새 조건식", exact: true })).toHaveCount(0);
  await screenChooser(page).click();
  await page.getByRole("menu", { name: "조건식 고르기", exact: true }).getByRole("menuitem", { name: "새 조건식…", exact: true }).click();
  const dialog = dialogOf(page, "새 조건식");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function closeDialog(dialog: Locator) {
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function expectPicker(page: Page, expected: readonly string[]) {
  await screenChooser(page).click();
  const menu = page.getByRole("menu", { name: "조건식 고르기", exact: true });
  await expect.poll(() => menu.getByRole("menuitemradio").allTextContents()).toEqual(expected);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

async function failNextPut(page: Page) {
  let failed = false;
  await page.route("**/api/screens", async (route) => {
    if (route.request().method() !== "PUT" || failed) return route.fallback();
    failed = true;
    await route.fulfill({ status: 503, contentType: "application/json", body: unavailable });
  });
}

function countPuts(page: Page) {
  const puts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/screens") puts.push(request.url());
  });
  return puts;
}

test("휴대폰 스크리너 머리에는 조건 목록과 대상·제외 줄이 없다", async ({ scenario, page }) => {
  const mixed: Screen = { id: "m", name: "요약 없는 식", markets: ["kosdaq"], exclude: ["etf"], conditions: [{ kind: "new_high", period: "W", recentBars: 5, field: "close", n: 52 }] };
  await startPhone(scenario, page, [mixed, screenOf("plain", "전 종목 식")]);
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 요약 없는 식");
  await expect(panel(page).getByRole("list", { name: "조건" })).toHaveCount(0);
  await expect(panel(page).getByText("대상", { exact: true })).toHaveCount(0);
  await expect(panel(page).getByText("제외", { exact: true })).toHaveCount(0);
  await screenChooser(page).click();
  await page.getByRole("menuitemradio", { name: "전 종목 식" }).click();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 전 종목 식");
  await expect(panel(page).getByText("전 종목 대상")).toHaveCount(0);
  const editing = await editChosen(page);
  await expect(editing.getByRole("group", { name: "시장" })).toBeVisible();
});

test("휴대폰에서 고친 것이 있을 때만 저장하고, 저장하면 그 조건식을 고른 채 대화상자를 닫는다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "기존 식")]);
  const editing = await editChosen(page);
  await expect(editing.getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  await closeDialog(editing);
  const dialog = await createScreen(page);
  await nameField(dialog).fill("휴대폰 식");
  await dialog.getByRole("group", { name: "시장" }).getByRole("button", { name: "코스피", exact: true }).click();
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await expect(dialog).toBeHidden();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 휴대폰 식");
  await expect(unsaved(page)).toHaveCount(0);
  expect((await stored(scenario)).screens).toMatchObject([{ id: "a", name: "기존 식" }, { name: "휴대폰 식", markets: ["kospi"], conditions: [] }]);
});

test("휴대폰에서 저장이 충돌하면 문구와 초안을 남기고 다시 저장하면 덮어쓰며, 이어 서버 오류로 실패해도 대화상자와 초안과 문구가 남고 다시 저장하면 성공한다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "기존 식")]);
  const dialog = await editChosen(page);
  await nameField(dialog).fill("휴대폰 수정");
  await store(scenario, [screenOf("a", "다른 기기 수정"), screenOf("b", "다른 기기 식")]);
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(STALE);
  await expect(nameField(dialog)).toHaveValue("휴대폰 수정");
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["다른 기기 수정", "다른 기기 식"]);
  const overwritten = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await overwritten;
  await expect(dialog).toBeHidden();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 휴대폰 수정");
  expect((await stored(scenario)).screens.map((screen) => [screen.id, screen.name])).toEqual([["a", "휴대폰 수정"], ["b", "다른 기기 식"]]);

  const failing = await editChosen(page);
  await nameField(failing).fill("실패 뒤 저장");
  await failNextPut(page);
  await failing.getByRole("button", { name: "저장", exact: true }).click();
  await expect(failing.getByRole("alert")).toContainText("저장하지 못했습니다");
  await expect(nameField(failing)).toHaveValue("실패 뒤 저장");
  await expect(failing.getByRole("button", { name: "저장", exact: true })).toBeEnabled();
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["휴대폰 수정", "다른 기기 식"]);
  const retried = savedTo(page, "/api/screens");
  await failing.getByRole("button", { name: "저장", exact: true }).click();
  await retried;
  await expect(failing).toBeHidden();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 실패 뒤 저장");
  await expect(unsaved(page)).toHaveCount(0);
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["실패 뒤 저장", "다른 기기 식"]);
});

test("휴대폰에서 50개가 찬 목록의 새 조건식은 저장을 시도한 뒤 오류를 보이고 보내지 않으며, 닫아도 변경됨으로 남는다", async ({ scenario, page }) => {
  await startPhone(scenario, page, Array.from({ length: 50 }, (_, index) => screenOf(`s${index}`, `식 ${index + 1}`)));
  const puts = countPuts(page);
  const dialog = await createScreen(page);
  await nameField(dialog).fill("51번째");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("조건식은 50개까지 저장할 수 있습니다. 하나를 지운 뒤 만드세요.");
  await expect(dialog).toBeVisible();
  await closeDialog(dialog);
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 51번째");
  await expect(unsaved(page)).toBeVisible();
  await expectPicker(page, [...Array.from({ length: 50 }, (_, index) => `식 ${index + 1}`), `51번째${CHANGED}`]);
  const reopened = await editChosen(page, "새 조건식");
  await expect(nameField(reopened)).toHaveValue("51번째");
  expect(puts).toEqual([]);
  expect((await stored(scenario)).screens).toHaveLength(50);
});

test("휴대폰에서 지우면 다음 조건식을 고르고 지운 식의 초안을 버리며, 저장하지 않은 초안은 요청 없이 지운다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "첫째"), screenOf("b", "둘째")]);
  const dialog = await editChosen(page);
  await nameField(dialog).fill("지울 초안");
  await dialog.getByRole("button", { name: "삭제", exact: true }).click();
  const saved = savedTo(page, "/api/screens");
  await page.getByRole("alertdialog", { name: '"지울 초안" 조건식을 삭제할까요? 되돌릴 수 없습니다.' }).getByRole("button", { name: "조건식 지우기", exact: true }).click();
  await saved;
  await expect(dialog).toBeHidden();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 둘째");
  await expectPicker(page, ["둘째"]);
  expect((await stored(scenario)).screens.map((screen) => screen.id)).toEqual(["b"]);

  const puts = countPuts(page);
  const draft = await createScreen(page);
  await nameField(draft).fill("임시");
  await closeDialog(draft);
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 임시");
  const reopened = await editChosen(page, "새 조건식");
  await reopened.getByRole("button", { name: "삭제", exact: true }).click();
  await page.getByRole("alertdialog", { name: '"임시" 조건식을 삭제할까요? 되돌릴 수 없습니다.' }).getByRole("button", { name: "조건식 지우기", exact: true }).click();
  await expect(reopened).toBeHidden();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 둘째");
  await expectPicker(page, ["둘째"]);
  expect(puts).toEqual([]);
});

test("휴대폰 머리줄은 실행할 수 있으면 안내가 없고 막히면 그 이유를 보인다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  await startPhone(scenario, page, [screenOf("a", "첫째")]);
  await expect(results(page)).toBeVisible();
  await expect(panel(page).getByText("수집합니다")).toHaveCount(0);

  screener.showStatus({ ...readyStatus(), lastDay: "2026-11-05", needDay: "2026-11-06" });
  await page.reload();
  await openPhone(page);
  await expect(panel(page).getByText("자료가 모자라 실행할 수 없습니다", { exact: true })).toBeVisible();
});

test("조건식 초안은 휴대폰과 데스크톱 폭을 넘나들어도 남는다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "첫째")]);
  const dialog = await editChosen(page);
  await nameField(dialog).fill("휴대폰 초안");
  await closeDialog(dialog);
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 휴대폰 초안");
  await expect(unsaved(page)).toBeVisible();

  await page.setViewportSize(DESKTOP);
  await openScreener(page);
  const editor = sentenceEditor(page);
  await expect(editor.getByRole("button", { name: "조건식 고르기", exact: true })).toHaveText("휴대폰 초안");
  await expect(editor.getByRole("button", { name: "저장", exact: true })).toBeEnabled();
  await renameScreen(editor, "데스크톱 초안");

  await page.setViewportSize(PHONE);
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeVisible();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 데스크톱 초안");
  await expect(unsaved(page)).toBeVisible();
  await expectPicker(page, [`데스크톱 초안${CHANGED}`]);
  const reopened = await editChosen(page);
  await expect(nameField(reopened)).toHaveValue("데스크톱 초안");
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["첫째"]);
});

test("휴대폰에서 삭제가 서버 오류로 실패하면 대화상자와 문구가 남고, 다시 지우면 다음 조건식을 고른다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "첫째"), screenOf("b", "둘째")]);
  const dialog = await editChosen(page);
  await failNextPut(page);
  const confirm = page.getByRole("alertdialog", { name: '"첫째" 조건식을 삭제할까요? 되돌릴 수 없습니다.' }).getByRole("button", { name: "조건식 지우기", exact: true });
  await dialog.getByRole("button", { name: "삭제", exact: true }).click();
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("삭제하지 못했습니다");
  await expect(nameField(dialog)).toHaveValue("첫째");
  expect((await stored(scenario)).screens.map((screen) => screen.id)).toEqual(["a", "b"]);
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "삭제", exact: true }).click();
  await confirm.click();
  await saved;
  await expect(dialog).toBeHidden();
  await expect(screenChooser(page)).toHaveAccessibleName("조건식: 둘째");
  expect((await stored(scenario)).screens.map((screen) => screen.id)).toEqual(["b"]);
});

test("휴대폰 대화상자의 조건은 문장 한 줄로 120px 안에 들고 토큰은 44px이다", async ({ scenario, page }) => {
  const screen: Screen = { id: "h", name: "문장 조건", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 60 }] };
  await startPhone(scenario, page, [screen]);
  const dialog = await editChosen(page);
  const line = dialog.getByRole("list", { name: "조건", exact: true }).getByRole("listitem");
  await expect(line).toHaveCount(1);
  expect((await line.boundingBox())!.height).toBeLessThanOrEqual(120);
  expect((await dialog.getByRole("button", { name: "조건 1 신고가 기간", exact: true }).boundingBox())!.height).toBe(44);
  await expect(dialog.getByText("1봉은 최신 봉입니다", { exact: false })).toHaveCount(1);
  const name = (await dialog.getByText("이름", { exact: true }).boundingBox())!;
  const field = (await nameField(dialog).boundingBox())!;
  expect(field.y).toBeGreaterThan(name.y + name.height - 1);
});

const phoneRows = (page: Page) => results(page).locator("tr[data-row]");

test("휴대폰 결과 줄은 48px 이상이고 실행 버튼에 키 안내가 없다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  screener.showResult(allResult());
  await startPhone(scenario, page, [{ id: "r", name: "결과", markets: [], exclude: [], conditions: [] }]);
  await rerun(page);
  await expect(phoneRows(page).first()).toBeVisible();
  expect((await phoneRows(page).first().boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await phoneRows(page).nth(0).getByRole("button").focus();
  await page.keyboard.press("Tab");
  await expect(phoneRows(page).nth(1).getByRole("button")).toBeFocused();
  expect(await phoneRows(page).nth(1).getByRole("button").evaluate((el) => el.matches(":focus-visible"))).toBe(true);
});

test("휴대폰 스크리너 결과는 열을 숨기지 않고 첫 열 고정 가로 스크롤 표로 그리며 줄을 누르면 종목 허브로 연다", async ({ scenario, screener, page }) => {
  const base = allResult();
  const microResult: ScreenerResult = {
    ...base,
    rows: base.rows.map((row, index) => ({
      ...row,
      name: index === 0 ? "한화에어로스페이스긴이름" : row.name,
      tradedMillionWon: 120_000 - index * 5_000,
      programNetMillionWon: index % 2 === 0 ? 1_800 : -900,
      whaleNetMillionWon: index % 2 === 0 ? 2_400 : -1_100,
      viCount: index + 1,
    })),
  };
  screener.showStatus(readyStatus());
  screener.showResult(microResult);
  const microScreen: Screen = {
    id: "micro",
    name: "교차 수급 식",
    markets: [],
    exclude: [],
    conditions: [
      { kind: "program_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "whale_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "vi_triggered", days: 1, minCount: 1 },
    ],
  };
  await startPhone(scenario, page, [microScreen]);
  await rerun(page);

  const tableHost = results(page).locator("[data-phone-screener-table='true']");
  await expect(tableHost).toBeVisible();
  await expect(tableHost.locator("thead th")).toHaveCount(6);
  await expect(tableHost).toContainText("프로그램");
  await expect(tableHost).toContainText("고래");
  await expect(tableHost).toContainText("VI");

  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);

  const stickyCheck = await tableHost.evaluate((root) => {
    const wrap = root.querySelector<HTMLElement>(".phone-table-wrap");
    const firstCell = root.querySelector<HTMLElement>("tbody tr th:first-child");
    const lastCell = root.querySelector<HTMLElement>("tbody tr td:last-child");
    if (!wrap || !firstCell || !lastCell) {
      throw new Error("phone screener table elements missing");
    }
    const beforeFirstLeft = firstCell.getBoundingClientRect().left;
    const beforeLastLeft = lastCell.getBoundingClientRect().left;
    wrap.scrollLeft = Math.max(80, wrap.scrollWidth - wrap.clientWidth);
    const afterFirstLeft = firstCell.getBoundingClientRect().left;
    const afterLastLeft = lastCell.getBoundingClientRect().left;
    return {
      overflows: wrap.scrollWidth > wrap.clientWidth,
      firstDelta: Math.abs(afterFirstLeft - beforeFirstLeft),
      lastMoved: beforeLastLeft - afterLastLeft,
      firstWidth: Math.round(firstCell.getBoundingClientRect().width),
    };
  });

  expect(stickyCheck.overflows).toBe(true);
  expect(stickyCheck.firstDelta).toBeLessThanOrEqual(1);
  expect(stickyCheck.lastMoved).toBeGreaterThan(20);
  expect(stickyCheck.firstWidth).toBeLessThanOrEqual(150);

  const firstCode = await phoneRows(page).first().getAttribute("data-row");
  expect(firstCode).toBeTruthy();
  await phoneRows(page).first().getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`screen=stock.*code=${firstCode}`));
  await expect(panel(page)).toBeHidden();

  await page.getByRole("button", { name: "뒤로" }).click();
  await openPhone(page);
  await phoneRows(page).first().getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`screen=stock.*code=${firstCode}`));
  await expect(panel(page)).toBeHidden();
});

test("긴 스크리너 결과는 폰에서 30줄 안쪽으로만 그리고 PC 스크리너 표는 바뀌지 않는다", async ({ scenario, screener, page }) => {
  const base = allResult();
  const manyRows = Array.from({ length: 60 }, (_, index) => ({
    symbol: String(200_000 + index),
    name: `테스트종목 ${index + 1}`,
    close: 50_000 + index * 100,
    changeRate: index % 2 === 0 ? 1.5 : -0.8,
    matchedDate: base.asOf,
    latestBarDate: base.asOf,
    provisional: false,
  }));
  screener.showStatus(readyStatus());
  screener.showResult({ ...base, rows: manyRows });
  await startPhone(scenario, page, [screenOf("many", "긴 결과 식")]);
  await rerun(page);

  const tableHost = results(page).locator("[data-phone-screener-table='true']");
  await expect(tableHost).toBeVisible();
  const renderedRows = await phoneRows(page).count();
  expect(renderedRows).toBeGreaterThan(0);
  expect(renderedRows).toBeLessThanOrEqual(30);

  const stickyHeader = await tableHost.evaluate((root) => {
    const wrap = root.querySelector<HTMLElement>(".phone-table-wrap");
    const th = root.querySelector<HTMLElement>("thead th");
    if (!wrap || !th) throw new Error("phone screener sticky elements missing");
    wrap.scrollTop = 420;
    const wrapTop = wrap.getBoundingClientRect().top;
    const thTop = th.getBoundingClientRect().top;
    return { scrollTop: wrap.scrollTop, delta: Math.abs(thTop - wrapTop) };
  });
  expect(stickyHeader.scrollTop).toBeGreaterThan(100);
  expect(stickyHeader.delta).toBeLessThanOrEqual(2);

  await page.setViewportSize(DESKTOP);
  await openScreener(page);
  await expect(rows(page).first()).toBeVisible();
  await expect(results(page).locator("[data-phone-screener-table='true']")).toHaveCount(0);
});

test("60행 스크롤 뒤 양매수로 2행으로 줄였다가 해제하고 다시 스크롤해도 행이 정상 갱신된다", async ({ scenario, screener, page }) => {
  const base = allResult();
  const manyRows = Array.from({ length: 60 }, (_, index) => ({
    symbol: String(200_000 + index),
    name: `테스트종목 ${index + 1}`,
    close: 50_000 + index * 100,
    changeRate: index < 2 ? 2.5 - index * 0.5 : -0.5 - index * 0.05,
    programNetMillionWon: index < 2 ? 100 : -100,
    whaleNetMillionWon: 100,
    matchedDate: base.asOf,
    latestBarDate: base.asOf,
    provisional: false,
  }));
  screener.showStatus(readyStatus());
  screener.showResult({ ...base, rows: manyRows });
  await startPhone(scenario, page, [screenOf("many-filter", "필터 스크롤 식")]);
  await rerun(page);

  const tableHost = results(page).locator("[data-phone-screener-table='true']");
  const toggleBothBuy = async () => {
    await screenChooser(page).click();
    await page.getByRole("menuitemcheckbox", { name: "양매수만 보기", exact: true }).click();
    await page.keyboard.press("Escape");
  };
  await expect(tableHost).toBeVisible();
  await expect(phoneRows(page).first()).toBeVisible();

  await tableHost.evaluate((root) => {
    const wrap = root.querySelector<HTMLElement>(".phone-table-wrap");
    if (!wrap) throw new Error("phone table wrap missing");
    wrap.scrollTop = 2400;
  });
  await expect(tableHost.locator('tr[data-row="200045"]')).toBeVisible();

  await toggleBothBuy();
  await expect(resultSummary(page)).toHaveText("2 / 60종목");
  await expect(phoneRows(page)).toHaveCount(2);
  await expect(tableHost.locator('tr[data-row="200000"]')).toBeVisible();
  await expect(tableHost.locator('tr[data-row="200001"]')).toBeVisible();

  await toggleBothBuy();
  await expect(resultSummary(page)).toHaveText("60종목");
  await expect(tableHost.locator('tr[data-row="200000"]')).toBeVisible();

  await tableHost.evaluate((root) => {
    const wrap = root.querySelector<HTMLElement>(".phone-table-wrap");
    if (!wrap) throw new Error("phone table wrap missing after filter reset");
    wrap.scrollTop = 2400;
  });
  await expect(tableHost.locator('tr[data-row="200045"]')).toBeVisible();
});

test("휴대폰에서 순위 조건을 더하고 숫자를 바꾸면 저장하고 실행해 순위 열을 본다", async ({ scenario, screener, page }) => {
  const result = allResult();
  screener.showStatus(readyStatus());
  screener.showResult({ ...result, rows: result.rows.map((row, index) => ({ ...row, ranks: { gain: index + 2 } })) });
  await startPhone(scenario, page, [screenOf("rank", "순위 식")]);
  const dialog = await editChosen(page);
  await addCondition(dialog, "상승률 순위");
  await expectSentence(dialog, 1, "상승률 순위 50위 안이다");
  await expect(dialog.getByRole("combobox", { name: "조건 1 봉 주기" })).toHaveCount(0);
  const token = dialog.getByRole("button", { name: "조건 1 순위", exact: true });
  expect((await token.boundingBox())!.height).toBe(44);
  await fillNumber(token, "100");
  await expectSentence(dialog, 1, "상승률 순위 100위 안이다");
  await expectNoHorizontalScroll(page);
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await expect(dialog).toBeHidden();
  expect((await stored(scenario)).screens[0]!.conditions).toEqual([{ kind: "rank", by: "gain", within: 100 }]);
  await rerun(page);
  await expect(phoneRows(page).first()).toBeVisible();
  await expect(results(page).getByRole("columnheader", { name: /상승률 순위/ })).toBeVisible();
  await expect(phoneRows(page).first()).toContainText("2위");
});
