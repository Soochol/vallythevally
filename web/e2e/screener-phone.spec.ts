import type { Locator, Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { Screens } from "../src/api/generated/Screens";
import { expectNoHorizontalScroll, expectTouchTargets, openPhonePlace, phoneChoice } from "./phone";
import { type Scenario, expect, test } from "./screener-harness";
import { openScreener, panel, results, rows, savedTo, resultSummary } from "./screener-page";
import { allResult, readyStatus } from "./fixtures/screener";
import { fillNumber, renameScreen, screenName, sentenceEditor } from "./sentence-editor";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const STALE = "다른 탭이나 기기에서 조건식 목록이 바뀌어 덮어쓰지 않았습니다";
const CHANGED = "변경됨";

test.use({ viewport: PHONE });

const screenOf = (id: string, name: string): Screen => ({ id, name, markets: [], exclude: [], conditions: [] });
const stored = async (scenario: Scenario): Promise<Screens> => scenario.documents.screens();
const headerTitle = (page: Page) => page.getByTestId("phone-header-title");
const bottomTabs = (page: Page) => phoneChoice(page, "조건검색 보기");
const phoneRows = (page: Page) => results(page).locator("[data-phone-screener-table] tr[data-row]");
const unavailable = JSON.stringify({ error: { code: "unavailable", message: "시험용 저장 실패" } });

async function store(scenario: Scenario, screens: Screen[]) {
  const { revision } = await stored(scenario);
  scenario.documents.saveScreens({ screens, revision: revision + 1 });
}

async function openPhone(page: Page) {
  await openPhonePlace(page, "조건검색");
  await expect(panel(page)).toBeVisible();
  await expect(bottomTabs(page)).toBeVisible();
}

async function startPhone(scenario: Scenario, page: Page, screens: Screen[]) {
  await store(scenario, screens);
  await page.goto("/chart?screen=home");
  await openPhone(page);
}

async function switchTab(page: Page, name: "결과" | "조건" | "내 조건식") {
  await bottomTabs(page).getByRole("radio", { name, exact: true }).click();
}

async function openMetaSheet(page: Page): Promise<Locator> {
  await switchTab(page, "조건");
  await page.getByTestId("phone-screener-name-btn").click();
  const sheet = page.getByTestId("phone-screener-meta-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}

async function editName(page: Page, nextName: string) {
  const sheet = await openMetaSheet(page);
  await sheet.getByRole("textbox", { name: "조건식 이름", exact: true }).fill(nextName);
  await sheet.getByRole("button", { name: "확인", exact: true }).click();
  await expect(sheet).toBeHidden();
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

test("휴대폰 조건검색 결과 위에 조건 한 줄이 보이고 내 조건식·조건 보기로 전환한다", async ({ scenario, page }) => {
  const mixed: Screen = {
    id: "m",
    name: "요약 식",
    markets: ["kosdaq"],
    exclude: ["etf"],
    conditions: [{ kind: "new_high", period: "W", recentBars: 5, field: "close", n: 52 }],
  };
  await startPhone(scenario, page, [mixed, screenOf("plain", "전 종목 식")]);
  await expect(bottomTabs(page).getByRole("radio")).toHaveText(["결과", "조건", "내 조건식"]);
  await expect(headerTitle(page)).toHaveText("요약 식");
  await expect(page.getByTestId("phone-screener-condition-summary")).toContainText("52주");

  await switchTab(page, "내 조건식");
  await expect(headerTitle(page)).toHaveText("내 조건식");
  await page.getByTestId("phone-screener-saved-item").filter({ hasText: "전 종목 식" }).click();
  await expect(headerTitle(page)).toHaveText("전 종목 식");

  await switchTab(page, "조건");
  await expect(page.getByTestId("phone-screener-markets-btn")).toBeVisible();
  await expect(page.getByTestId("phone-screener-exclude-btn")).toBeVisible();
});

test("휴대폰에서 새 조건식을 만들고 시장과 이름을 고쳐 저장하면 결과 탭으로 돌아온다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "기존 식")]);
  await switchTab(page, "내 조건식");
  await page.getByTestId("phone-screener-new-btn").click();
  await expect(page.getByTestId("phone-screener-conditions-pane")).toBeVisible();

  await editName(page, "휴대폰 식");
  await page.getByTestId("phone-screener-markets-btn").click();
  const marketsSheet = page.getByTestId("phone-screener-markets-sheet");
  await marketsSheet.getByRole("button", { name: "코스피", exact: true }).click();
  await marketsSheet.locator(".phone-scr-sheet-cta").click();

  const saved = savedTo(page, "/api/screens");
  await page.getByTestId("phone-screener-apply-btn").click();
  await saved;
  await expect(headerTitle(page)).toHaveText("휴대폰 식");
  expect((await stored(scenario)).screens).toMatchObject([
    { id: "a", name: "기존 식" },
    { name: "휴대폰 식", markets: ["kospi"], conditions: [] },
  ]);
});

test("휴대폰에서 저장이 충돌하거나 서버 오류로 실패하면 문구와 초안을 남기고 다시 누르면 저장한다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "기존 식")]);
  await editName(page, "휴대폰 수정");
  await store(scenario, [screenOf("a", "다른 기기 수정"), screenOf("b", "다른 기기 식")]);
  await page.getByTestId("phone-screener-apply-btn").click();
  await expect(panel(page).getByRole("alert")).toContainText(STALE);
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["다른 기기 수정", "다른 기기 식"]);

  const overwritten = savedTo(page, "/api/screens");
  await page.getByTestId("phone-screener-apply-btn").click();
  await overwritten;
  await expect(headerTitle(page)).toHaveText("휴대폰 수정");
  expect((await stored(scenario)).screens.map((screen) => [screen.id, screen.name])).toEqual([
    ["a", "휴대폰 수정"],
    ["b", "다른 기기 식"],
  ]);

  await editName(page, "실패 뒤 저장");
  await failNextPut(page);
  await page.getByTestId("phone-screener-apply-btn").click();
  await expect(panel(page).getByRole("alert")).toContainText("저장하지 못했습니다");
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["휴대폰 수정", "다른 기기 식"]);

  const retried = savedTo(page, "/api/screens");
  await page.getByTestId("phone-screener-apply-btn").click();
  await retried;
  await expect(headerTitle(page)).toHaveText("실패 뒤 저장");
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["실패 뒤 저장", "다른 기기 식"]);
});

test("휴대폰에서 50개가 찬 목록의 새 조건식은 오류를 보이고 요청을 보내지 않는다", async ({ scenario, page }) => {
  await startPhone(scenario, page, Array.from({ length: 50 }, (_, index) => screenOf(`s${index}`, `식 ${index + 1}`)));
  const puts = countPuts(page);
  await switchTab(page, "내 조건식");
  await page.getByTestId("phone-screener-new-btn").click();
  await editName(page, "51번째");
  await page.getByTestId("phone-screener-apply-btn").click();
  await expect(panel(page).getByRole("alert")).toHaveText("조건식은 50개까지 저장할 수 있습니다. 하나를 지운 뒤 만드세요.");
  expect(puts).toEqual([]);
  expect((await stored(scenario)).screens).toHaveLength(50);
});

test("휴대폰에서 조건식을 지우면 다음 조건식을 고르고 저장 전 초안은 요청 없이 지운다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "첫째"), screenOf("b", "둘째")]);
  await editName(page, "지울 초안");
  const metaSheet = await openMetaSheet(page);
  await metaSheet.getByRole("button", { name: "조건식 삭제", exact: true }).click();
  const saved = savedTo(page, "/api/screens");
  await page.getByRole("alertdialog", { name: "조건식을 지울까요?" }).getByRole("button", { name: "조건식 지우기", exact: true }).click();
  await saved;
  await expect(metaSheet).toBeHidden();
  await expect(headerTitle(page)).toHaveText("둘째");
  expect((await stored(scenario)).screens.map((screen) => screen.id)).toEqual(["b"]);

  const puts = countPuts(page);
  await switchTab(page, "내 조건식");
  await page.getByTestId("phone-screener-new-btn").click();
  await editName(page, "임시");
  const draftMeta = await openMetaSheet(page);
  await draftMeta.getByRole("button", { name: "조건식 삭제", exact: true }).click();
  await page.getByRole("alertdialog", { name: "조건식을 지울까요?" }).getByRole("button", { name: "조건식 지우기", exact: true }).click();
  await expect(draftMeta).toBeHidden();
  await expect(headerTitle(page)).toHaveText("둘째");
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
  await editName(page, "휴대폰 초안");
  await switchTab(page, "결과");
  await expect(headerTitle(page)).toHaveText("휴대폰 초안");
  await expect(panel(page).getByText(CHANGED, { exact: true })).toBeVisible();

  await page.setViewportSize(DESKTOP);
  await page.getByRole("navigation", { name: "상단 메뉴" }).getByRole("link", { name: "차트", exact: true }).click();
  await openScreener(page);
  const editor = sentenceEditor(page);
  await expect(screenName(editor)).toHaveText("휴대폰 초안");
  await expect(editor.getByRole("button", { name: "저장", exact: true })).toBeEnabled();
  await renameScreen(editor, "데스크톱 초안");

  await page.goBack();
  await page.setViewportSize(PHONE);
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(headerTitle(page)).toHaveText("데스크톱 초안");
  await expect(panel(page).getByText(CHANGED, { exact: true })).toBeVisible();
  expect((await stored(scenario)).screens.map((screen) => screen.name)).toEqual(["첫째"]);
});

test("휴대폰에서 삭제가 서버 오류로 실패하면 시트에 문구가 남고 다시 지우면 다음 조건식을 고른다", async ({ scenario, page }) => {
  await startPhone(scenario, page, [screenOf("a", "첫째"), screenOf("b", "둘째")]);
  const sheet = await openMetaSheet(page);
  await failNextPut(page);
  const confirm = page.getByRole("alertdialog", { name: "조건식을 지울까요?" }).getByRole("button", { name: "조건식 지우기", exact: true });
  await sheet.getByRole("button", { name: "조건식 삭제", exact: true }).click();
  await confirm.click();
  await expect(sheet.getByRole("alert")).toContainText("삭제하지 못했습니다");
  expect((await stored(scenario)).screens.map((screen) => screen.id)).toEqual(["a", "b"]);

  const saved = savedTo(page, "/api/screens");
  await sheet.getByRole("button", { name: "조건식 삭제", exact: true }).click();
  await confirm.click();
  await saved;
  await expect(sheet).toBeHidden();
  await expect(headerTitle(page)).toHaveText("둘째");
  expect((await stored(scenario)).screens.map((screen) => screen.id)).toEqual(["b"]);
});

test("휴대폰 결과 줄은 44px 한 줄 표이고 누르면 종목 화면으로 열리며 키보드 초점을 지원한다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  screener.showResult(allResult());
  await startPhone(scenario, page, [{ id: "r", name: "결과", markets: [], exclude: [], conditions: [] }]);
  await expect(phoneRows(page).first()).toBeVisible();
  expect(Math.round((await phoneRows(page).first().boundingBox())!.height)).toBe(44);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);

  await phoneRows(page).nth(0).getByRole("button").focus();
  await page.keyboard.press("Tab");
  await expect(phoneRows(page).nth(1).getByRole("button")).toBeFocused();

  const firstCode = await phoneRows(page).first().getAttribute("data-row");
  expect(firstCode).toBeTruthy();
  await phoneRows(page).first().click();
  await expect(page).toHaveURL(new RegExp(`screen=stock.*code=${firstCode}`));
  await expect(panel(page)).toBeHidden();
});

test("긴 조건검색 결과는 폰에서 30줄 안쪽으로만 그리고 PC 조건검색 표는 바뀌지 않는다", async ({ scenario, screener, page }) => {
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

  const listHost = results(page).locator("[data-phone-screener-table='true']");
  await expect(listHost).toBeVisible();
  const renderedRows = await phoneRows(page).count();
  expect(renderedRows).toBeGreaterThan(0);
  expect(renderedRows).toBeLessThanOrEqual(30);

  await expect
    .poll(() =>
      listHost.evaluate((root) => {
        const scroller = root.querySelector<HTMLElement>(".phone-scr-rows")!;
        scroller.scrollTop = scroller.scrollHeight;
        const last = [...scroller.querySelectorAll("tr[data-row]")].at(-1)!.getBoundingClientRect().bottom;
        return last - document.querySelector(".phone-tab-bar")!.getBoundingClientRect().top;
      }),
    )
    .toBeLessThanOrEqual(0.5);

  await page.setViewportSize(DESKTOP);
  await page.getByRole("navigation", { name: "상단 메뉴" }).getByRole("link", { name: "차트", exact: true }).click();
  await openScreener(page);
  await expect(rows(page).first()).toBeVisible();
  await expect(results(page).locator("[data-phone-screener-table='true']")).toHaveCount(0);
});

test("60행 스크롤 뒤 양매수만 보기로 2행으로 줄였다가 해제하고 다시 스크롤해도 행이 정상 갱신된다", async ({ scenario, screener, page }) => {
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

  const listHost = results(page).locator("[data-phone-screener-table='true']");
  const toggleBothBuy = async () => {
    await page.getByTestId("phone-screener-options-btn").click();
    const sheet = page.getByTestId("phone-screener-options-sheet");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("switch", { name: "양매수만 보기" }).click();
    await sheet.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(sheet).toBeHidden();
  };
  await expect(listHost).toBeVisible();
  await expect(phoneRows(page).first()).toBeVisible();

  await listHost.evaluate((root) => {
    const scroller = root.querySelector<HTMLElement>(".phone-scr-rows");
    if (!scroller) throw new Error("phone table scroller missing");
    scroller.scrollTop = 2400;
  });
  await expect(listHost.locator('tr[data-row="200045"]')).toBeVisible();

  await toggleBothBuy();
  await expect(resultSummary(page)).toHaveText("2 / 60종목");
  await expect(phoneRows(page)).toHaveCount(2);
  await expect(listHost.locator('tr[data-row="200000"]')).toBeVisible();
  await expect(listHost.locator('tr[data-row="200001"]')).toBeVisible();

  await toggleBothBuy();
  await expect(resultSummary(page)).toHaveText("60종목");
  await expect(listHost.locator('tr[data-row="200000"]')).toBeVisible();

  await listHost.evaluate((root) => {
    const scroller = root.querySelector<HTMLElement>(".phone-scr-rows");
    if (!scroller) throw new Error("phone table scroller missing after filter reset");
    scroller.scrollTop = 2400;
  });
  await expect(listHost.locator('tr[data-row="200045"]')).toBeVisible();
});

test("휴대폰에서 조건 하나만 골라 고치는 동안 맞는 종목 수가 단추에 나오고 저장하면 결과 줄에 순위가 보인다", async ({ scenario, screener, page }) => {
  const result = allResult();
  screener.showStatus(readyStatus());
  screener.showResult({ ...result, rows: result.rows.map((row, index) => ({ ...row, ranks: { gain: index + 2 } })) });
  await startPhone(scenario, page, [screenOf("rank", "순위 식")]);

  await switchTab(page, "조건");
  await page.getByTestId("phone-screener-add-cond").click();
  const addSheet = page.getByTestId("phone-screener-add-sheet");
  await expect(addSheet).toBeVisible();
  await addSheet.getByRole("button", { name: /^상승률 순위/ }).click();

  const condSheet = page.getByTestId("phone-screener-cond-sheet");
  await expect(condSheet).toBeVisible();
  await expect(condSheet.getByTestId("phone-screener-sheet-done")).toContainText("10종목 보기");
  const token = condSheet.getByRole("button", { name: "조건 1 순위", exact: true });
  expect((await token.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await fillNumber(token, "100");
  await expect(condSheet.getByTestId("phone-screener-sheet-done")).toContainText("10종목 보기");
  await expectNoHorizontalScroll(page);
  await condSheet.getByTestId("phone-screener-sheet-done").click();

  const saved = savedTo(page, "/api/screens");
  await page.getByTestId("phone-screener-apply-btn").click();
  await saved;
  expect((await stored(scenario)).screens[0]!.conditions).toEqual([{ kind: "rank", by: "gain", within: 100 }]);
  await expect(phoneRows(page).first()).toBeVisible();
  await expect(phoneRows(page).first()).toContainText("2위");
});

test("종목 한 장이 덮는 동안 조건검색 주기 조회가 없고 닫으면 다시 잇는다", async ({ scenario, screener, page }) => {
  const start = Date.parse("2026-11-09T10:00:00+09:00");
  await page.clock.install({ time: start });
  screener.showStatus(readyStatus());
  await store(scenario, [{ ...screenOf("live", "실시간 식"), conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 }] }]);
  let polls = 0;
  scenario.on("/api/screener/live", () => {
    polls += 1;
    return { body: { token: "0000000000000001.000000000000000a", cadence: "snapshot", nextCheckAt: start / 1000 + 31 * polls, result: allResult() } };
  });
  await page.goto("/?screen=find&section=screener");
  await expect(phoneRows(page).first()).toBeVisible();
  const elapse = async () => {
    for (let i = 0; i < 4; i += 1) {
      await page.clock.runFor(32_000);
      await page.waitForLoadState("networkidle");
    }
  };
  await elapse();
  await phoneRows(page).first().click();
  await expect(page.getByTestId("phone-stock-sheet")).toHaveAttribute("data-phase", "open");
  const covered = polls;
  expect(covered).toBeGreaterThan(1);
  await elapse();
  expect(polls).toBe(covered);
  await page.getByRole("button", { name: "종목 닫기", exact: true }).click();
  await expect(page.getByTestId("phone-stock-sheet")).toHaveCount(0);
  await expect.poll(() => polls).toBeGreaterThan(covered);
});
