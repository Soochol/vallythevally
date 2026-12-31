import { currentResult, readyStatus, runError, type ScreenerScenario } from "./fixtures/screener";
import { fillNumber, expandEditor, savedEditor, addCondition, chooseKind } from "./sentence-editor";
import type { Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerResult } from "../src/api/generated/ScreenerResult";
import { activateWindow } from "./harness";
import { maximizeWindow } from "./window-grab";
import { openPhonePlace } from "./phone";
import { type Scenario, expect, test } from "./screener-harness";
import { selectOption } from "./select-option";
import { expectOpensUnderButton, expectSettingsPopoverFits } from "./settings-popover";
import { editor, openScreener, panel, resultSummary, results, rowOf, rows, savedTo, updateBand, waitForUpdateToFinish, rerun } from "./screener-page";


const screen: Screen = { id: "current", name: "최신 자료 확인", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] };
test.beforeEach(({ screener }) => { screener.showResult(currentResult()); });

async function prepare(scenario: Scenario, page: Page, open = openScreener) {
  scenario.documents.saveScreens({ screens: [screen], revision: 1 });
  await page.goto((page.viewportSize()?.width ?? 1440) < 600 ? "/?screen=home" : "/chart");
  await open(page);
  await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
  await waitForUpdateToFinish(page);
}

async function startRun(page: Page): Promise<void> {
  await expect(panel(page).locator('[aria-busy="true"]')).toHaveCount(0);
  await rerun(page);
}

async function execute(page: Page): Promise<void> {
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/screener/live");
  await startRun(page);
  const answer = await response;
  expect(answer.status()).toBe(200);
  await expect(results(page)).toHaveAttribute("aria-busy", "false");
}

function intradayResult(baseline: ScreenerResult, price: number, matchedDate = "2026-11-09"): ScreenerResult {
  return { ...baseline, asOf: "2026-11-09", collectionStartedAt: 1794186000, collectionCompletedAt: 1794186001, rows: baseline.rows.map(row => ({ ...row, close: row.symbol === "110010" ? price : row.close, latestBarDate: "2026-11-09", matchedDate, provisional: true })) };
}

async function intraday(screener: ScreenerScenario, page: Page, baseline: ScreenerResult, price: number) {
  screener.showResult(intradayResult(baseline, price));
  await page.reload();
  await openScreener(page);
}

async function editRecent(page: Page, period: string, recent: number) {
  await expandEditor(page);
  const dialog = editor(page, "조건식 편집");
  await selectOption(dialog.getByRole("combobox", { name: "조건 1 봉 주기" }), period);
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최근 기간" }), String(recent));
  const save = dialog.getByRole("button", { name: "저장", exact: true });
  if (await save.isEnabled()) {
    const saved = savedTo(page, "/api/screens");
    await save.click();
    await saved;
  }
  await savedEditor(dialog);
}

test("장이 닫혀 있으면 새 결과는 다시 실행할 때 반영하고 D/W/M 범위 편집·저장 뒤 가격과 잠정을 표시한다", async ({ scenario, screener, page }) => {
  await prepare(scenario, page);
  const baseline = currentResult();
  await execute(page);
  const old = baseline.rows.find((r) => r.symbol === "110010")!;
  await intraday(screener, page, baseline, old.close + 100);
  await execute(page);
  await expect(rowOf(page, "110010")).toContainText((old.close + 100).toLocaleString("ko-KR"));
  await expect(rowOf(page, "110010").locator('[title*="당일 요약 잠정"]')).toBeVisible();
  const before = await rowOf(page, "110010").textContent();
  screener.showResult(intradayResult(baseline, old.close + 200));
  await expect(rowOf(page, "110010")).toHaveText(before!);
  await execute(page);
  await expect(rowOf(page, "110010")).toContainText((old.close + 200).toLocaleString("ko-KR"));
  for (const [period, recent] of [["D", 1], ["W", 2], ["M", 3]] as const) {
    await editRecent(page, period, recent);
    await expect(results(page)).toBeVisible();
    screener.showResult(intradayResult(baseline, old.close + 200, period === "M" ? "2026-11-01" : "2026-11-09"));
    await execute(page);
    await expect(rowOf(page, "110010")).toContainText((old.close + 200).toLocaleString("ko-KR"));
    await expect(rowOf(page, "110010").locator('[title*="당일 요약 잠정"]')).toBeVisible();
    await expect(rowOf(page, "110010").getByRole("cell")).toHaveCount(3);
  }
  await editRecent(page, "D", 2);
  await expandEditor(page);
  const dialog = editor(page, "조건식 편집");
  await chooseKind(dialog, 1, "value_range");
  await selectOption(dialog.getByRole("combobox", { name: "조건 1 값" }), "close");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최소" }), String(old.close));
  await selectOption(dialog.getByRole("combobox", { name: "조건 1 비교" }), "range");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최대" }), String(old.close));
  await addCondition(dialog);
  await fillNumber(dialog.getByRole("button", { name: "조건 2 신고가 기간" }), "1");
  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  screener.showResult(intradayResult(baseline, old.close + 200, "2026-11-06"));
  await execute(page);
  await expect(rowOf(page, "110010")).toContainText((old.close + 200).toLocaleString("ko-KR"));
  await expect(rowOf(page, "110010").locator('[title*="당일 요약 잠정"]')).toBeVisible();
  await expect(resultSummary(page)).toHaveAttribute("title", "기준일 11-09(월)");
});

test("처음 수집 실패는 빈 상태이며 실행 중과 실패 뒤에는 이전 결과와 원래 요약을 보존한다", async ({ scenario, screener, page }) => {
  screener.failRun();
  await prepare(scenario, page);
  await expect(panel(page).getByRole("alert")).toContainText("결과 없음");
  await expect(results(page)).toHaveCount(0);
  screener.showResult(currentResult());
  await execute(page);
  const original = await resultSummary(page).textContent();
  const originalRows = await rows(page).allTextContents();
  const held = scenario.hold("/api/screener/live");
  await startRun(page);
  await held.received;
  await expect(results(page)).toHaveAttribute("aria-busy", "true");
  await expect(resultSummary(page)).toHaveText(original!);
  expect(await rows(page).allTextContents()).toEqual(originalRows);
  held.reply({ status: 503, body: runError() });
  await expect(panel(page).getByRole("alert")).toContainText("이전 결과를 그대로 보입니다");
  await expect(resultSummary(page)).toHaveText(original!);
  expect(await rows(page).allTextContents()).toEqual(originalRows);
});

test("개별 누락으로 판정할 수 없는 빈 결과는 조건 불일치와 구분하고 복구 후 다시 실행한다", async ({ scenario, screener, page }) => {
  await prepare(scenario, page);
  const baseline = currentResult();
  await execute(page);
  await intraday(screener, page, baseline, baseline.rows[0]!.close);
  screener.showResult({ ...baseline, missingSummary: 2, rows: baseline.rows.slice(2) });
  await execute(page);
  await expect(results(page).locator('tr[data-code]:not([data-diff="exited"])')).toHaveCount(8);
  screener.showResult({ ...baseline, missingSummary: 10, rows: [] });
  await execute(page);
  await expect(results(page)).toContainText("자료 누락 10종목은 판정할 수 없습니다");
  screener.showResult(baseline);
  await execute(page);
  await expect(rows(page)).toHaveCount(10);
});

for (const width of [1440, 1024, 390, 360, 320]) {
  test(`결과 요약과 오래된 최신 봉 날짜가 ${width}px 화면에서 유지된다`, async ({ scenario, page }, info) => {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    const open = width < 600 ? (p: Page) => openPhonePlace(p, "조건검색") : openScreener;
    await prepare(scenario, page, open);
    await execute(page);
    const halted = currentResult().rows.find((r) => r.symbol === "110040")!;
    await expect(rowOf(page, "110040").locator('[title*="당일 요약 잠정"]')).toHaveCount(0);
    await expect(rowOf(page, "110040").locator(`[title*="최신 일봉 ${halted.latestBarDate}"]`)).toBeVisible();
    await expect(resultSummary(page)).toContainText("10종목");
    expect(await panel(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await rowOf(page, "110040").scrollIntoViewIfNeeded();
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: info.outputPath(`result-${width}.png`), fullPage: true });
  });
}

test("이전된 조건식은 안내 없이 열리고 편집·저장·새로 고침 뒤에도 범위를 유지한다", async ({ scenario, page }) => {
  scenario.documents.saveScreens({ revision: 12, screens: [{ ...screen, conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 3 }] }] });
  await page.goto("/chart");
  await openScreener(page);
  await expandEditor(page);
  await expect(panel(page).getByRole("list", { name: "조건", exact: true })).toContainText(/최근\s*3봉\s*이내에/);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText(/변환|이전되었습니다|새 규칙으로/)).toHaveCount(0);
  await editRecent(page, "M", 2);
  await page.reload();
  await openScreener(page);
  await expandEditor(page);
  await expect(panel(page).getByRole("list", { name: "조건", exact: true })).toContainText(/월봉\s*최근\s*2봉\s*이내에/);
  expect(scenario.documents.screens().revision).toBe(13);
  await expect(page.getByText(/변환|이전되었습니다|새 규칙으로/)).toHaveCount(0);
});

test("서버가 반환한 오래된 관측일과 확정 표시는 유지하고 자료 변경 오류 뒤에는 이전 결과를 보존한다", async ({ scenario, screener, page }) => {
  await prepare(scenario, page);
  await execute(page);
  screener.showStatus(readyStatus());
  await page.reload();
  await openScreener(page);
  await execute(page);
  await expect(resultSummary(page)).toHaveAttribute("title", "기준일 11-06(금)");
  await expect(rows(page).locator('[title*="당일 요약 잠정"]')).toHaveCount(0);
  const original = await resultSummary(page).textContent();
  screener.failRun(runError("자료가 바뀌었습니다", "data_changed"), 409);
  const rejected = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/screener/live");
  await startRun(page);
  const response = await rejected;
  expect(response.status()).toBe(409);
  expect((await response.json()).error.reason).toBe("data_changed");
  await expect(panel(page).getByRole("alert")).toContainText("자료가 바뀌었습니다");
  await expect(resultSummary(page)).toHaveText(original!);
});

test("범위를 바꾸고 다른 화면을 다녀온 최신 결과는 뒤늦은 실패로 바뀌지 않는다", async ({ scenario, screener, page }) => {
  await prepare(scenario, page);
  let holding = true;
  const held = scenario.hold((url) => url.pathname === "/api/screener/live" && holding);
  await rerun(page);
  await held.received;
  holding = false;
  screener.showResult(intradayResult(currentResult(), 61_500, "2026-11-01"));
  const aborted = page.waitForEvent("requestfailed", (r) => new URL(r.url()).pathname === "/api/screener/live");
  await editRecent(page, "M", 2);
  await aborted;
  await execute(page);
  const newestPrice = rowOf(page, "110010").locator('[data-cell="close"]');
  await expect(newestPrice).toHaveText("61,500");
  const original = await resultSummary(page).textContent();
  await activateWindow(page, "관심종목");
  await openScreener(page);
  held.reply({ status: 503, body: runError() });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await expect(resultSummary(page)).toHaveText(original!);
  await expect(newestPrice).toHaveText("61,500");
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
});

test("폭 280px에서 추가 열이 있어도 가로 스크롤이 생기지 않고 빠진 열은 열 팝오버에 숨김으로 표시한다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const microScreen: Screen = {
    ...screen,
    conditions: [
      ...screen.conditions,
      { kind: "program_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "whale_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "vi_triggered", days: 1, minCount: 1 },
    ],
  };
  scenario.documents.saveScreens({ screens: [microScreen], revision: 1 });
  screener.showStatus(readyStatus());
  const baseline = currentResult();
  screener.showResult({
    ...baseline,
    rows: baseline.rows.map((r, index) => ({
      ...r,
      programNetMillionWon: 1200 + index * 50,
      whaleNetMillionWon: 800 + index * 30,
      viCount: 2,
    })),
  });

  await page.goto("/chart");
  await openScreener(page);
  await rerun(page);
  await expect(rows(page)).toHaveCount(baseline.rows.length);

  await panel(page).evaluate((aside) => {
    const target = aside as HTMLElement;
    target.style.width = "280px";
    target.style.maxWidth = "280px";
  });

  await expect.poll(async () => results(page).locator("[data-screener-scroll]").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel(page).getByRole("button", { name: "조건검색 열 설정" }).click();
  const pop = page.getByRole("dialog", { name: "조건검색 열 설정" });
  await expect(pop).toContainText("창이 좁아 숨김");
});

test("폭 384px에서 프로그램·고래·VI 열이 함께 보이고 큰 금액과 네 글자 종목명이 잘리지 않는다", async ({ scenario, screener, page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const flowScreen: Screen = {
    ...screen,
    conditions: [
      ...screen.conditions,
      { kind: "program_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "whale_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "vi_triggered", days: 1, minCount: 1 },
    ],
  };
  scenario.documents.saveScreens({ screens: [flowScreen], revision: 1 });
  screener.showStatus(readyStatus());
  const baseline = currentResult();
  screener.showResult({ ...baseline, rows: baseline.rows.map((row) => ({ ...row, name: "삼성전자", programNetMillionWon: -888_800, whaleNetMillionWon: 888_800, viCount: 12 })) });
  await page.goto("/chart");
  await openScreener(page);
  await rerun(page);
  await expect(rows(page)).toHaveCount(baseline.rows.length);
  await panel(page).locator("xpath=ancestor::*[@data-canvas-window]").evaluate((frame) => {
    frame.style.left = "0px";
    frame.style.width = "384px";
  });
  for (const name of ["프로그램", "고래", "VI"]) await expect(results(page).getByRole("columnheader", { name, exact: true })).toBeVisible();
  const table = results(page).locator("[data-screener-scroll]");
  await info.attach("narrow-columns", { body: await table.screenshot({ path: info.outputPath("columns.png") }), contentType: "image/png" });
  expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const clipped = await rowOf(page, "110010").evaluate((row) => [...row.querySelectorAll<HTMLElement>("td b, td span.overflow-hidden > span:last-child")].filter((element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    const drawn = text.getBoundingClientRect();
    const room = (element.tagName === "B" ? element : element.parentElement!).getBoundingClientRect();
    return drawn.left < room.left - 0.5 || drawn.right > room.right + 0.5 || text.getClientRects().length > 1;
  }).map((element) => element.textContent));
  expect(clipped).toEqual([]);
});

test("일반 조건식은 프로그램 열을 자동 표시하지 않고 열 설정에서 켜면 숫자를 바로 보여 준다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  scenario.documents.saveScreens({ screens: [screen], revision: 1 });
  screener.showStatus(readyStatus());
  const baseline = currentResult();
  screener.showResult({
    ...baseline,
    rows: baseline.rows.map((r, index) => ({
      ...r,
      programNetMillionWon: 1200 + index * 50,
      whaleNetMillionWon: 800 + index * 30,
      viCount: 2,
    })),
  });

  await page.goto("/chart");
  await openScreener(page);
  await maximizeWindow(page, "조건검색");
  await expect(rows(page)).toHaveCount(baseline.rows.length);
  await expect(rowOf(page, "110010").getByRole("cell")).toHaveCount(3);
  await expect(results(page).getByRole("columnheader", { name: /프로그램/ })).toHaveCount(0);

  await panel(page).getByRole("button", { name: "조건검색 열 설정" }).click();
  const pop = page.getByRole("dialog", { name: "조건검색 열 설정" });
  const programCheck = pop.getByRole("switch", { name: "프로그램" });
  await expect(programCheck).toHaveAttribute("aria-checked", "false");
  await expect(programCheck).not.toContainText("조건");
  await programCheck.click();
  await expect(results(page).getByRole("columnheader", { name: /프로그램/ })).toBeVisible();
  await expect(rowOf(page, "110010")).toContainText("+12.0억");
});

test("조건검색 열 설정 팝오버는 정한 폭이고 안쪽이 넘치지 않으며 휴대폰 폭에서 단추 높이가 44px 이상이다", async ({ scenario, page }, testInfo) => {
  await prepare(scenario, page);
  await execute(page);
  await panel(page).getByRole("button", { name: "조건검색 열 설정" }).click();
  await expectSettingsPopoverFits(page, page.getByRole("dialog", { name: "조건검색 열 설정" }), testInfo);
});

test("조건검색 열 설정은 누른 단추 바로 아래에 열린다", async ({ scenario, page }) => {
  await prepare(scenario, page);
  await execute(page);
  await expectOpensUnderButton(page, "조건검색 열 설정");
});
