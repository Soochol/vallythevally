import type { Condition } from "../src/api/generated/Condition";
import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerStatus } from "../src/api/generated/ScreenerStatus";
import { emptyStatus, highResult, readyStatus, resultRows, runError, symbolInfo } from "./fixtures/screener";
import { expectKind, expectSentence, expectSentences, fillNumber, renameScreen, expandEditor, savedEditor, addCondition, toggleExclude, screenAction } from "./sentence-editor";
import { expectOverlayScrollbar } from "./overlay-scrollbar";
import { selectOption } from "./select-option";
import type { Locator, Page } from "@playwright/test";
import { openPhonePlace, phoneChoice } from "./phone";
import { maximizeWindow } from "./window-grab";
import { type Scenario, cell, chartOf, expect, SEARCH_BUTTON_TITLE, test } from "./screener-harness";
import { editor, expectCellOn, expectRows, openDataStorageSettings, openScreener, panel, pickPeriod, pickVenue, results, rows, savedTo, screenChooser, screenerHead, storageSection, systemSettingsDialog, updateBand, waitForUpdateToFinish, rerun, resultSummary, sortResults } from "./screener-page";

const SCREEN_NAME = "고가 60일 신고가";
const EDITED_NAME = "고가 60일 신고가 정지 제외";

const SEEDED_SCREEN: Screen = { id: "seeded", name: SCREEN_NAME, markets: [], exclude: ["etf"], conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 60 }] };
const openPhoneScreener = (page: Page) => openPhonePlace(page, "조건검색");

async function runSeededScreen(scenario: Scenario, page: Page, openPanel: (page: Page) => Promise<void>) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
  await page.goto("/chart");
  await openPanel(page);
  await expect(screenChooser(page)).toHaveText(SCREEN_NAME);
  await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(rows(page)).toHaveCount(4);
}

async function holdSymbolInfo(scenario: Scenario, page: Page, code: string) {
  const path = `/api/symbols/${code}`;
  const held = scenario.hold(path);
  const match = (request: { url(): string }) => new URL(request.url()).pathname === path;
  const settled = Promise.race([
    page.waitForEvent("requestfinished", match),
    page.waitForEvent("requestfailed", match),
  ]);
  return {
    requested: held.received,
    release: async () => {
      held.reply({ body: symbolInfo(code) });
      await settled;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    },
  };
}

test("업데이트 상태와 조건식 결과를 표시하고 종목을 칸의 거래소와 봉 주기대로 열며, 자료 부족을 안내하고 조건식을 고치고 지운다", async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  const barRequests: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars") barRequests.push(`${url.searchParams.get("symbol")}:${url.searchParams.get("venue")}:${url.searchParams.get("period")}`);
  });
  await page.goto("/chart");
  await openScreener(page);

  await test.step("빈 저장소에서 처음 받기", async () => {
    await expect(updateBand(page)).toContainText("아직 받은 KRX 일봉이 없습니다");
    await expect(panel(page).getByText("저장한 조건식이 없습니다")).toBeVisible();
    await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
    await waitForUpdateToFinish(page);
    await expect(panel(page).getByLabel("KRX 일봉 저장소")).toHaveCount(0);
    await openDataStorageSettings(page);
    await expect(storageSection(page)).toContainText("KRX 일봉 · 11-06(금)까지");
    await expect(storageSection(page)).toContainText("빠진 관측일 없음");
    await page.keyboard.press("Escape");
    await expect(systemSettingsDialog(page)).toBeHidden();
  });

  await test.step("조건식 만들기", async () => {
    await panel(page).getByRole("button", { name: "새 조건식" }).click();
    const dialog = editor(page, "새 조건식");
    await renameScreen(dialog, SCREEN_NAME);
    await addCondition(dialog);
    await fillNumber(dialog.getByRole("button", { name: "조건 1 신고가 기간" }), "60");
    await fillNumber(dialog.getByRole("button", { name: "조건 1 최근 기간" }), "20");
    await toggleExclude(dialog, "ETF");
    for (const label of ["ETN", "인프라", "뮤추얼펀드"]) await toggleExclude(dialog, label);
    const saved = savedTo(page, "/api/screens");
    await dialog.getByRole("button", { name: "저장" }).click();
    await saved;
    await savedEditor(dialog);
    await expect(screenChooser(page)).toHaveText(SCREEN_NAME);
    expect(scenario.documents.screens().screens[0]!.exclude).toEqual(["etf", "etn", "infrastructure", "mutual_fund"]);
    await expectSentences(panel(page), ["신고가 일봉 최근 20봉 이내에 고가가 60일 최고인 봉이 있다"]);
    await expect(panel(page).getByText("ETF", { exact: true })).toBeVisible();
    for (const label of ["ETN", "인프라", "뮤추얼펀드"]) await expect(panel(page).getByText(label, { exact: true })).toBeVisible();
    await expect(panel(page).locator("[data-screen-summary]")).toHaveCount(0);
  });

  await test.step("실행", async () => {
    await rerun(page);
    await expect(resultSummary(page)).toHaveText("4종목");
    await expect(results(page).getByRole("columnheader")).toHaveText(["종목", "현재가"]);
    await expectRows(page, [
      ["110030", "가상분할"],
      ["110035", "가상전자우"],
      ["110040", "가상정지"],
      ["110050", "가상관리"],
    ]);
    await expect(panel(page).getByTitle("이 조건까지 검색된 종목 수")).toHaveText("4종목");
  });

  await test.step("지수 칸에서 행을 누르면 그 종목을 통합으로 연다", async () => {
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 코스피 일");
    await rows(page).nth(0).getByRole("button").click();
    await expectCellOn(page, rows(page).nth(0), "가상분할 통합 일");
    expect(barRequests).toContain("110030:combined:D");
    expect(barRequests.filter((r) => r.endsWith(":krx:D"))).toEqual([]);
  });

  await test.step("↑↓로 결과를 차례로 열고, 빨리 두 번 누르면 두 칸 간다", async () => {
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expectCellOn(page, rows(page).nth(2), "가상정지 통합 일");
    await page.keyboard.press("ArrowUp");
    await expectCellOn(page, rows(page).nth(1), "가상전자우 통합 일");
  });

  await test.step("행을 열면 칸의 종목만 바뀌고, 봉 주기와 거래소는 그대로이며, NXT가 없는 종목이면 NXT 칸이 통합이 된다", async () => {
    await pickPeriod(page, "주");
    await rows(page).nth(0).getByRole("button").click();
    await expectCellOn(page, rows(page).nth(0), "가상분할 통합 주");
    await pickVenue(page, "NXT");
    await expectCellOn(page, rows(page).nth(0), "가상분할 NXT 주");
    await rows(page).nth(3).getByRole("button").click();
    await expectCellOn(page, rows(page).nth(3), "가상관리 NXT 주");
    expect(barRequests).toContain("110050:nxt:W");
    await rows(page).nth(1).getByRole("button").click();
    await expectCellOn(page, rows(page).nth(1), "가상전자우 통합 주");
    await pickVenue(page, "KRX");
    await rows(page).nth(0).getByRole("button").click();
    await expectCellOn(page, rows(page).nth(0), "가상분할 KRX 주");
  });

  await test.step("다음 날 아침에는 자료가 모자라 실행이 막히고, 업데이트하면 다시 실행된다", async () => {
    screener.showStatus({ ...readyStatus(), needDay: "2026-11-09", todayAvailable: false });
    screener.updateTo({ ...readyStatus(), lastDay: "2026-11-09", needDay: "2026-11-09" });
    screener.showResult({ ...highResult(), asOf: "2026-11-09", rows: highResult().rows.map(row => ({ ...row, matchedDate: row.matchedDate === "2026-11-06" ? "2026-11-09" : row.matchedDate })) });
    await page.reload();
    await openScreener(page);
    await expect(updateBand(page)).toContainText("자료가 모자랍니다");
    await expect(updateBand(page)).toContainText("11-06(금)까지 있습니다. 실행하려면 11-09(월) 자료가 있어야 합니다. 당일 봉은 20:00 뒤에 받습니다.");
    await expect(panel(page).getByText("자료가 준비되면 저절로 찾습니다")).toBeVisible();
    await expect(panel(page).getByText("새 자료가 필요합니다")).toBeVisible();

    await updateBand(page).getByRole("button", { name: "업데이트" }).click();
    await waitForUpdateToFinish(page);
    await page.reload();
    await openScreener(page);
    await rerun(page);
    await expect(resultSummary(page)).toHaveText("4종목");
  });

  await test.step("조건식을 고치면 고친 조건으로 실행된다", async () => {
    await expandEditor(page);
    const dialog = editor(page, "조건식 편집");
    await renameScreen(dialog, EDITED_NAME);
    await toggleExclude(dialog, "거래정지");
    screener.showResult(resultRows([["110030", "가상분할", "당일"], ["110035", "가상전자우", "당일"], ["110050", "가상관리", "10-19"]], { asOf: "2026-11-09", universe: 8, excluded: { listedTooShort: 1, historyShort: 0, unconfirmed: 0 } }));
    const saved = savedTo(page, "/api/screens");
    await dialog.getByRole("button", { name: "저장" }).click();
    await saved;
    await savedEditor(dialog);
    await expect(screenChooser(page)).toHaveText(EDITED_NAME);
    await expect(resultSummary(page)).toHaveText("3종목");
    await expectRows(page, [
      ["110030", "가상분할"],
      ["110035", "가상전자우"],
      ["110050", "가상관리"],
    ]);
  });

  await test.step("조건식을 확인받고 지운다", async () => {
    await page.reload();
    await openScreener(page);
    await expect(screenChooser(page)).toHaveText(EDITED_NAME);
    await expandEditor(page);
    const dialog = editor(page, "조건식 편집");
    const saved = savedTo(page, "/api/screens");
    await screenAction(dialog, "지우기");
    const confirmation = page.getByRole("alertdialog", { name: "조건식을 지울까요?" });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "조건식 지우기", exact: true }).click();
    await saved;
    await expect(dialog).toBeHidden();
    await expect(panel(page).getByText("저장한 조건식이 없습니다")).toBeVisible();
    await page.reload();
    await openScreener(page);
    await expect(panel(page).getByText("저장한 조건식이 없습니다")).toBeVisible();
  });
});

test("시가총액 줄이나 줄마다 다른 봉 주기가 든 조건식도 편집에서 그대로 열리고, 이름만 바꿔 저장해도 줄과 시장이 그대로 남으며, 거래대금 신고가 줄은 신고거래대금 항목으로 보인다", async ({ scenario, page }) => {
  const newHigh = (period: "D" | "W" | "M", field: "close" | "high" | "volume" | "traded_value", n: number, m: number): Condition => ({ kind: "new_high", period, recentBars: m, field, n });
  const capped: Screen = { id: "capped", name: "시가총액 섞임", markets: [], exclude: [], conditions: [newHigh("D", "high", 60, 1), { kind: "market_cap", min: 300_000_000_000, max: null }] };
  const mixed: Screen = { id: "mixed", name: "주봉 섞임", markets: ["kosdaq"], exclude: [], conditions: [newHigh("D", "high", 60, 1), newHigh("W", "close", 52, 1)] };
  const traded: Screen = { id: "traded", name: "신고거래대금", markets: [], exclude: [], conditions: [newHigh("D", "traded_value", 60, 1)] };
  scenario.documents.saveScreens({ screens: [capped, mixed, traded], revision: 1 });
  await page.goto("/chart");
  await openScreener(page);
  const edit = async (name: string) => {
    await screenChooser(page).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(screenChooser(page)).toHaveText(name);
    await expandEditor(page);
    const dialog = editor(page, "조건식 편집");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    return dialog;
  };
  const renameAndSave = async (dialog: Locator, name: string) => {
    await renameScreen(dialog, name);
    const saved = savedTo(page, "/api/screens");
    await dialog.getByRole("button", { name: "저장" }).click();
    await saved;
    await savedEditor(dialog);
  };

  await test.step("시가총액 줄은 봉 주기 없이 억 원으로 보이고, 이름만 바꿔 저장된다", async () => {
    const dialog = await edit(capped.name);
    await expectKind(dialog, 2, "market_cap");
    await expect(dialog.getByRole("combobox", { name: "조건 2 봉 주기" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "조건 2 최소" })).toHaveText("3,000");
    await expectSentence(dialog, 2, "시가총액 3,000억 원 이상이다");
    await renameAndSave(dialog, "시가총액 섞임 바꿈");
  });

  await test.step("줄마다 다른 봉 주기와 고른 시장이 보이고, 이름만 바꿔 저장된다", async () => {
    const dialog = await edit(mixed.name);
    await expect(dialog.getByRole("combobox", { name: "조건 1 봉 주기" })).toHaveAttribute("data-value", "D");
    await expect(dialog.getByRole("combobox", { name: "조건 2 봉 주기" })).toHaveAttribute("data-value", "W");
    await expectSentence(dialog, 2, "신고가 주봉 최근 1봉 이내에 종가가 52주 최고인 봉이 있다");
    await expect(dialog.getByRole("group", { name: "대상 시장" }).getByRole("button", { name: "코스닥" })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.getByRole("group", { name: "대상 시장" }).getByRole("button", { name: "코스피" })).toHaveAttribute("aria-pressed", "false");
    await renameAndSave(dialog, "주봉 섞임 바꿈");
  });

  await test.step("거래대금 신고가 줄은 종류 칸에 신고거래대금이 골라져 있고 기간이 그대로이며, 이름을 바꿔 저장해도 거래대금이다", async () => {
    const dialog = await edit(traded.name);
    await expectKind(dialog, 1, "traded_value_high");
    await expect(dialog.getByRole("button", { name: "조건 1 신고거래대금 기간" })).toHaveText("60");
    await expect(dialog.getByRole("button", { name: "조건 1 최근 기간" })).toHaveText("1");
    await expectSentence(dialog, 1, "신고거래대금 일봉 최근 1봉 이내에 거래대금이 60일 최고인 봉이 있다");
    await renameAndSave(dialog, "신고거래대금 바꿈");
  });

  const stored = scenario.documents.screens();
  expect(stored.screens).toEqual([
    { ...capped, name: "시가총액 섞임 바꿈" },
    { ...mixed, name: "주봉 섞임 바꿈" },
    { ...traded, name: "신고거래대금 바꿈" },
  ]);
});

test("패널 머리는 줄마다 그 줄의 봉 주기로 조건을 풀고, 시장 칩을 제외 칩과 함께 보이며, 조건식 메뉴에는 이름만 보인다", async ({ scenario, page }) => {
  const newHigh = (period: "D" | "W" | "M", field: "close" | "high" | "volume" | "traded_value", n: number, m: number): Condition => ({ kind: "new_high", period, recentBars: m, field, n });
  const mixed: Screen = { id: "mixed", name: "주봉 신고가와 일봉 신고거래량", markets: ["kosdaq"], exclude: ["managed", "etf"], conditions: [newHigh("W", "close", 52, 1), newHigh("D", "volume", 60, 5)] };
  const plain: Screen = { id: "plain", name: "전 종목 신고가", markets: [], exclude: [], conditions: [newHigh("M", "high", 12, 1)] };
  scenario.documents.saveScreens({ screens: [mixed, plain], revision: 1 });
  await page.goto("/chart");
  await openScreener(page);
  await expandEditor(page);

  const markets = panel(page).getByRole("group", { name: "대상 시장", exact: true });
  const selectedMarkets = markets.locator('button[aria-pressed="true"]');
  const exclusions = panel(page).getByRole("button", { name: / 제외 해제$/ });
  await expect(screenChooser(page)).toHaveText(mixed.name);
  await expectSentences(panel(page), ["신고가 주봉 최근 1봉 이내에 종가가 52주 최고인 봉이 있다", "신고거래량 일봉 최근 5봉 이내에 거래량이 60일 최고인 봉이 있다"]);
  await expect(selectedMarkets).toHaveText(["코스닥"]);
  await expect(exclusions).toHaveText(["ETF", "관리종목"]);
  await expect(markets.getByRole("button", { name: "코스닥", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel(page).getByRole("button", { name: "ETF 제외 해제", exact: true })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "관리종목 제외 해제", exact: true })).toBeVisible();

  await screenChooser(page).click();
  await expect(page.getByRole("menu", { name: "조건식 고르기" }).getByRole("menuitemradio")).toHaveText([mixed.name, plain.name]);
  await page.getByRole("menuitemradio", { name: plain.name, exact: true }).click();
  await expandEditor(page);
  await expectSentences(panel(page), ["신고가 월봉 최근 1봉 이내에 고가가 12개월 최고인 봉이 있다"]);
  await expect(markets.getByText("두 시장 모두", { exact: true })).toBeVisible();
  await expect(selectedMarkets).toHaveCount(0);
  await expect(exclusions).toHaveCount(0);
});

test("결과를 연 뒤 종목 정보를 기다리는 사이 검색으로 다른 종목을 열면, 늦게 온 정보는 그 선택을 덮지 않고 다음 열기는 그대로 된다", async ({ scenario, page }) => {
  await runSeededScreen(scenario, page, openScreener);
  const held = await holdSymbolInfo(scenario, page, "110030");
  await rows(page).nth(0).getByRole("button").click();
  await held.requested;

  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await search.getByRole("combobox", { name: "종목 검색" }).fill("110050");
  await search.getByRole("option").filter({ hasText: "110050" }).click();
  await expectCellOn(page, rows(page).nth(3), "가상관리 통합 일");

  await held.release();
  await expectCellOn(page, rows(page).nth(3), "가상관리 통합 일");
  await rows(page).nth(1).getByRole("button").click();
  await expectCellOn(page, rows(page).nth(1), "가상전자우 통합 일");
});

test.describe("20:00 뒤", () => {
  test("오늘 자료를 받는 안내와 완료 날짜를 보이고, 다음 관측일이 있으면 업데이트를 제안한다", async ({ screener, page }) => {
    const previous = { ...readyStatus(), lastDay: "2026-11-05", needDay: "2026-11-04", todayAvailable: false };
    screener.updateTo({ ...previous, update: { phase: "backfill", done: 2, total: 10, error: null, full: false, origin: "manual" } });
    await page.goto("/chart");
    await openScreener(page);
    await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
    await expect(panel(page).getByRole("status")).toContainText(/과거 이력 이어 받기[\s\S]*오늘 자료까지 받습니다\./);
    screener.showStatus(previous);
    await waitForUpdateToFinish(page);
    await openDataStorageSettings(page);
    await expect(storageSection(page)).toContainText("KRX 일봉 · 11-05(목)까지");
    await expect(storageSection(page)).toContainText("빠진 관측일 없음");
    screener.showStatus({ ...previous, needDay: "2026-11-05", todayAvailable: true });
    screener.updateTo(readyStatus());
    await page.reload();
    await openDataStorageSettings(page);
    await expect(storageSection(page)).toContainText("KRX 일봉 · 11-05(목)까지");
    await expect(storageSection(page)).toContainText("오늘 자료를 받을 수 있습니다");
    await storageSection(page).getByRole("button", { name: "업데이트" }).click();
    await expect(storageSection(page)).toContainText("KRX 일봉 · 11-06(금)까지");
    await expect(storageSection(page)).toContainText("빠진 관측일 없음");
  });
});

test("최근 관측일 수집 중 실행을 막고 이력 이어 받기 취소와 완료 상태의 제외 종목 안내와 결과를 표시한다", async ({ screener, page }) => {
  await page.goto("/chart");
  await openScreener(page);
  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  const dialog = editor(page, "새 조건식");
  await renameScreen(dialog, "고가 1000일 신고가");
  await addCondition(dialog);
  await fillNumber(dialog.getByRole("button", { name: "조건 1 신고가 기간" }), "1000");
  await fillNumber(dialog.getByRole("button", { name: "조건 1 최근 기간" }), "300");
  await dialog.getByRole("button", { name: "저장" }).click();
  await savedEditor(dialog);

  screener.updateTo({ ...emptyStatus(), update: { phase: "recent", done: 0, total: 10, error: null, full: false, origin: "manual" } });
  const partial = { ...readyStatus(), fullHistory: { done: 2, total: 10 } };
  screener.cancelTo(partial);
  await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
  await expect(updateBand(page)).toContainText("최근 관측일 채우기");
  await expect(panel(page).getByText("자료가 준비되면 저절로 찾습니다")).toBeVisible();

  screener.showResult(resultRows([], { universe: 10, excluded: { listedTooShort: 6, historyShort: 2, unconfirmed: 0 } }));
  screener.showStatus({ ...partial, update: { phase: "backfill", done: 2, total: 10, error: null, full: false, origin: "manual" } });
  await expect(updateBand(page)).toContainText("과거 이력 이어 받기");
  await updateBand(page).getByRole("button", { name: "취소" }).click();
  await expect(resultSummary(page)).toHaveText("0종목");
  await expect(updateBand(page)).toBeHidden();
  await expect(panel(page).getByLabel("KRX 일봉 저장소")).toHaveCount(0);
  await openDataStorageSettings(page);
  await expect(storageSection(page)).toContainText(/과거 이력 \d\/10종목/);

  screener.updateTo(readyStatus());
  screener.showResult(resultRows([["110060", "가상200", "09-30"], ["110010", "가상전자", "08-03"], ["110020", "가상화학", "07-14"]], { universe: 10, excluded: { listedTooShort: 6, historyShort: 0, unconfirmed: 0 } }));
  await storageSection(page).getByRole("button", { name: "업데이트" }).click();
  await expect(storageSection(page)).toContainText("KRX 일봉 · 11-06(금)까지");
  await expect(storageSection(page)).toContainText("전체 10종목 완료");
  await page.keyboard.press("Escape");
  await expect(systemSettingsDialog(page)).toBeHidden();
  await expectRows(page, [
    ["110060", "가상200"],
    ["110010", "가상전자"],
    ["110020", "가상화학"],
  ]);
});

test("운영자 확인이 필요한 업데이트 오류는 이유만 보이고 다시 시도를 숨기며 새 현황에서는 처음 받기를 표시한다", async ({ screener, page }) => {
  screener.updateTo({ ...emptyStatus(), update: { phase: "recent", done: 0, total: 10, full: false, origin: "manual", error: { ...runError("키움 응답 형식이 예상과 다릅니다. 운영자가 확인하고 서버를 다시 켤 때까지 요청을 멈춥니다", "protocol").error, manualActionRequired: true } } });
  await page.goto("/chart");
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
  const stopped = panel(page).getByRole("alert");
  await expect(stopped).toContainText("업데이트가 멈췄습니다");
  await expect(stopped).toContainText("최근 관측일 채우기 0/10종목에서 멈춤: 키움 응답 형식이 예상과 다릅니다");
  await expect(stopped).toContainText("운영자가 확인하고 서버를 다시 켤 때까지");
  await expect(stopped.getByRole("button", { name: "다시 시도" })).toHaveCount(0);

  screener.showStatus(emptyStatus());
  screener.updateTo(readyStatus());
  await page.reload();
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
  await waitForUpdateToFinish(page);
});

test.describe("서버와 시계가 어긋난 브라우저", () => {
  const kstClock = (unixSeconds: number) => new Date(unixSeconds * 1000).toLocaleTimeString("en-GB", { timeZone: "Asia/Seoul", hourCycle: "h23" });
  const retryButton = (page: Page) => panel(page).getByRole("alert").getByRole("button", { name: "다시 시도" });
  const stopped = (retryAt: number): ScreenerStatus => ({ ...emptyStatus(), update: { phase: "recent", done: 0, total: 10, full: false, origin: "manual", error: { ...runError("키움에 연결하지 못했습니다", "kiwoom_unreachable").error, retryAt } } });

  test("서버가 안내한 재시도 시각까지 브라우저 시계가 앞서거나 뒤처져도 다시 시도를 막는다", async ({ scenario, screener, page, browser }) => {
    const ahead = page;
    const retryAt = Math.floor(scenario.now / 1000) + 30;
    screener.updateTo(stopped(retryAt));
    await ahead.clock.install({ time: scenario.now + 60_000 });
    await ahead.goto("/chart");
    await openScreener(ahead);
    await updateBand(ahead).getByRole("button", { name: "처음 받기" }).click();
    const behindContext = await browser.newContext();
    await scenario.install(behindContext);
    const behind = await behindContext.newPage();
    await behind.clock.install({ time: scenario.now - 60_000 });
    await behind.goto(ahead.url());
    await openScreener(behind);
    const opensFrom = `${kstClock(retryAt + 1)}부터`;
    for (const p of [ahead, behind]) {
      await expect(retryButton(p)).toBeDisabled();
      await expect(retryButton(p)).toContainText(opensFrom);
      await expect(panel(p).getByRole("alert")).not.toContainText("다시 시도할 수 있습니다");
    }
    await ahead.clock.setSystemTime(scenario.now);
    const answered = ahead.waitForResponse(response => new URL(response.url()).pathname === "/api/symbols");
    await ahead.getByTitle(SEARCH_BUTTON_TITLE).click();
    await ahead.getByRole("dialog", { name: "종목 검색" }).getByRole("combobox", { name: "종목 검색" }).fill("삼성");
    await answered;
    await ahead.keyboard.press("Escape");
    for (const p of [ahead, behind]) {
      await p.clock.fastForward(20_000);
      await expect(retryButton(p)).toBeDisabled();
      await p.clock.fastForward(12_000);
      await expect(retryButton(p)).toBeEnabled();
      await expect(panel(p).getByRole("alert")).toContainText("다시 시도하면 남은 것만 받습니다.");
    }
    screener.updateTo(readyStatus());
    const requested = ahead.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === "/api/screener/update");
    await retryButton(ahead).click();
    expect((await requested).postDataJSON()).toEqual({ full: false });
    await waitForUpdateToFinish(ahead);
    await behindContext.close();
  });

  test("오래된 봉 응답이 늦게 와도 안내한 재시도 시각은 바뀌지 않는다", async ({ scenario, screener, page }) => {
    const retryAt = Math.floor(scenario.now / 1000) + 30;
    screener.updateTo(stopped(retryAt));
    let holding = true;
    const held = scenario.hold(url => url.pathname === "/api/bars" && holding);
    await page.clock.install({ time: scenario.now });
    await page.goto("/chart");
    const request = await held.received;
    holding = false;
    const query = new URL(request.url()).searchParams;
    const oldBars = scenario.market.page({ symbol: query.get("symbol") ?? "IDX:001" });
    await openScreener(page);
    await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
    await expect(retryButton(page)).toBeDisabled();
    await page.clock.fastForward(20_000);
    const delivered = page.waitForResponse(response => new URL(response.url()).pathname === "/api/bars");
    held.reply({ body: oldBars });
    await delivered;
    await expect(retryButton(page)).toBeDisabled();
    await page.clock.fastForward(12_000);
    await expect(retryButton(page)).toBeEnabled();
  });
});

test.describe("휴대폰 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("행을 누른 뒤 종목 정보를 기다리는 사이 다른 탭으로 가면 늦게 온 정보는 차트 탭으로 끌고 가지 않고 칸도 바꾸지 않으며, 다시 찾아 누른 행은 차트 탭으로 가서 칸의 종목만 바꾼다", async ({ scenario, page }) => {
    const layout = scenario.documents.layout();
    scenario.documents.saveLayout({
      ...layout,
      revision: layout.revision + 1,
      windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
    });
    scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
    await page.goto("/?screen=home");
    await openPhoneScreener(page);
    await expect(page.getByTestId("phone-header-title")).toHaveText(SCREEN_NAME);
    await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
    await waitForUpdateToFinish(page);
    const phoneRows = page.locator("[data-phone-screener-table] tr[data-row]");
    await expect(phoneRows).toHaveCount(4);

    const held = await holdSymbolInfo(scenario, page, "110030");
    await phoneRows.nth(0).click();
    await held.requested;
    await page.goBack();
    await openPhonePlace(page, "관심종목");
    await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();

    await held.release();
    await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
    await expect(page.locator('[data-phone-screen="stock"]')).toHaveCount(0);

    await openPhoneScreener(page);
    await phoneRows.nth(1).click();
    await expect(page.locator('[data-phone-screen="stock"]')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 가상전자우 통합 일");
    await expect(chartOf(cell(page))).not.toHaveAttribute("data-bar-count", "0");
  });
});

for (const width of [320, 360]) {
  test.describe(`좁은 휴대폰 ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test("편집 대화상자는 모든 종류와 판정에서 모든 칸이 가로 스크롤 없이 화면 안에 보인다", async ({ page }) => {
      await page.goto("/?screen=home");
      await openPhoneScreener(page);
      await phoneChoice(page, "조건검색 보기").getByRole("radio", { name: "내 조건식", exact: true }).click();
      await page.getByRole("button", { name: "새 조건식", exact: true }).click();
      const variants: readonly (readonly [kind: string, choices?: readonly (readonly [name: string, value: string])[], more?: number])[] = [
        ["new_high"],
        ["new_low"],
        ["value_range"],
        ["volume_range"],
        ["traded_value_range"],
        ["change"],
        ["near_extreme"],
        ["volume_high"],
        ["volume_pivot_breakout"],
        ["traded_value_high"],
        ["surge"],
        ["volume_percent"],
        ["ma_position"],
        ["ma_alignment", [], 1],
        ["ma_cross", [["짧은 선", "ma"]]],
        ["ma_cross", [["짧은 선", "close"]]],
        ["rsi", [["판정", "range"]]],
        ["rsi", [["판정", "breakout"]]],
        ["macd", [["판정", "signal_cross"]]],
        ["macd", [["판정", "zero_breakout"]]],
        ["macd", [["판정", "vs_signal"]]],
        ["stochastic", [["판정", "cross"]]],
        ["stochastic", [["판정", "range"]]],
        ["bollinger", [["판정", "outside"]]],
        ["bollinger", [["판정", "cross"]]],
        ["ichimoku", [["판정", "cloud"]]],
        ["ichimoku", [["판정", "cross"]]],
        ["market_cap"],
      ];
      for (const [kind, choices = [], more = 0] of variants) {
        await page.getByRole("button", { name: "조건 더하기" }).click();
        const addSheet = page.getByTestId("phone-screener-add-sheet");
        await expect(addSheet).toBeVisible();
        await addSheet.locator(`button[data-kind="${kind}"]`).click();
        const sheet = page.getByTestId("phone-screener-cond-sheet");
        await expect(sheet).toBeVisible();
        const periodSelect = sheet.getByRole("combobox", { name: "조건 1 봉 주기" });
        if (await periodSelect.count()) {
          await selectOption(periodSelect, "M");
        }
        for (const [name, value] of choices) {
          await selectOption(sheet.getByRole("combobox", { name: `조건 1 ${name}` }), value);
        }
        for (let i = 0; i < more; i++) {
          await sheet.getByRole("button", { name: "조건 1 이평 더하기" }).click();
        }
        const layout = await sheet.evaluate((d) => ({
          cut: [...d.querySelectorAll("input, select, button")]
            .filter((c) => {
              const box = c.getBoundingClientRect();
              return box.width > 0 && (box.left < 0 || box.right > window.innerWidth);
            })
            .map((c) => c.getAttribute("aria-label") ?? c.textContent),
          scrolling: [d, ...d.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth && ["auto", "scroll"].includes(getComputedStyle(e).overflowX)).length,
        }));
        expect({ kind, choices, ...layout }).toEqual({ kind, choices, cut: [], scrolling: 0 });
        await sheet.getByTestId("phone-screener-remove-cond").click();
        await expect(sheet).toBeHidden();
      }
    });
  });
}

test("연동 그룹이 꺼진 조건검색 창에서 줄 클릭과 방향키는 차트를 바꾸지 않고 창 안 선택을 옮긴다", async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "screener" ? { ...w, link: null } : w)),
  });
  scenario.documents.saveScreens({
    revision: 1,
    screens: [{ id: "unlinked", name: "연동 끔 확인", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }],
  });
  screener.showStatus(readyStatus());
  screener.showResult(resultRows([["110010", "가상전자", "11-06"], ["110020", "가상화학", "11-06"], ["110030", "가상바이오", "11-06"]]));

  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const initialChart = await cell(page).getAttribute("aria-label");
  await openScreener(page);
  await rerun(page);
  await expect(rows(page)).toHaveCount(3);

  await rows(page).nth(0).getByRole("button").click();
  await expect(rows(page).nth(0).getByRole("button")).toHaveAttribute("aria-current", "true");
  await expect(cell(page)).toHaveAttribute("aria-label", initialChart!);

  await page.keyboard.press("ArrowDown");
  await expect(rows(page).nth(1).getByRole("button")).toHaveAttribute("aria-current", "true");
  await expect(rows(page).nth(0).getByRole("button")).not.toHaveAttribute("aria-current", "true");
  await expect(cell(page)).toHaveAttribute("aria-label", initialChart!);
});

test("아래로 스크롤한 뒤 ↑로 위 줄을 고르면 고른 줄의 위쪽이 고정 표 머리 아래에 놓인다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  scenario.documents.saveScreens({
    revision: 1,
    screens: [{ id: "scroll-up", name: "위 이동 확인", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }],
  });
  screener.showStatus(readyStatus());
  const many = Array.from({ length: 30 }, (_, i) => [`1103${String(i).padStart(2, "0")}`, `가상종목${i}`, "11-06"] as const);
  scenario.on((url) => url.pathname.startsWith("/api/symbols/1103"), (request) => {
    const code = new URL(request.url()).pathname.split("/").pop()!;
    return { body: { code, name: `가상종목${code.slice(4)}`, kind: "common", market: "kospi", nxtEnabled: false } };
  });
  screener.showResult(resultRows(many));

  await page.goto("/chart");
  await openScreener(page);
  await rerun(page);
  await expect(rows(page).first()).toBeVisible();

  await results(page).locator("table").evaluate((table) => {
    let scroller = table.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });
  const lastCode = many[many.length - 1]![0];
  const lastRow = results(page).locator(`tr[data-code="${lastCode}"]`);
  await lastRow.getByRole("button").click();
  await expect(lastRow.getByRole("button")).toHaveAttribute("aria-current", "true");

  for (let step = 0; step < 15; step++) {
    await page.keyboard.press("ArrowUp");
  }
  const targetCode = many[many.length - 1 - 15]![0];
  const targetRow = results(page).locator(`tr[data-code="${targetCode}"]`);
  await expect(targetRow.getByRole("button")).toHaveAttribute("aria-current", "true");
  const gap = await targetRow.evaluate((tr) => {
    const thead = tr.closest("table")!.querySelector("thead")!.getBoundingClientRect();
    return tr.getBoundingClientRect().top - thead.bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(-0.5);
});

test("전체 다시 받기는 시스템 설정의 일봉 저장소에서 확인을 거쳐 시작한다", async ({ scenario, screener, page }) => {
  scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
  screener.showStatus(readyStatus());
  screener.updateTo(readyStatus());
  await page.goto("/chart");
  await openDataStorageSettings(page);
  await storageSection(page).getByRole("button", { name: "전체 다시 받기…", exact: true }).click();
  const requested = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/screener/update");
  await page.getByRole("button", { name: "전체 다시 받기", exact: true }).click();
  expect((await requested).postDataJSON()).toEqual({ full: true });
});

test("결과 목록을 아래로 스크롤해도 종목 수 줄이 그대로 보이고 날짜·검색·상승은 없다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  scenario.documents.saveScreens({
    revision: 1,
    screens: [{ id: "sticky-filter", name: "필터 고정 확인", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }],
  });
  screener.showStatus(readyStatus());
  const many = Array.from({ length: 40 }, (_, i) => [`1104${String(i).padStart(2, "0")}`, `가상종목${i}`, "11-06"] as const);
  screener.showResult(resultRows(many));

  await page.goto("/chart");
  await openScreener(page);
  await rerun(page);
  await expect(rows(page).first()).toBeVisible();

  const summary = resultSummary(page);
  await expect(summary).toHaveText("40종목");
  await expect(results(page).getByRole("searchbox")).toHaveCount(0);
  await expect(results(page).getByRole("button", { name: "상승", exact: true })).toHaveCount(0);
  const beforeTop = (await summary.boundingBox())!.y;

  await results(page).locator("[data-screener-scroll]").evaluate((box) => {
    box.scrollTop = box.scrollHeight;
  });

  await expect(summary).toBeVisible();
  expect((await summary.boundingBox())!.y).toBeCloseTo(beforeTop, 1);
});

test("결과 목록이 넘치면 마우스를 올릴 때만 막대가 겹쳐 뜨고 끌면 목록이 움직인다", async ({ scenario, screener, page }) => {
  scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(resultRows(Array.from({ length: 60 }, (_, i) => [`1104${String(i).padStart(2, "0")}`, `가상종목${i}`, "11-06"] as const)));
  await page.goto("/chart");
  await openScreener(page);
  await rerun(page);
  await expect(rows(page).first()).toBeVisible();
  await expectOverlayScrollbar(page, results(page).locator("[data-screener-scroll]"), results(page).locator("[data-overlay-scrollbar]"));
});

test("사본 모드에서 결과가 없으면 자료 업데이트 상태를 단추 없이 목록 자리에 보이고 정상이면 아무 줄도 없다", async ({ scenario, screener, page }) => {
  const base: ScreenerStatus = { ...readyStatus(), lastDay: "2026-11-05", needDay: "2026-11-06" };
  const writer = panel(page).locator("[data-writer-state]");
  scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
  screener.showStatus({ ...base, writer: { state: "updating", at: 1_762_420_000 } });

  await page.goto("/chart");
  await openScreener(page);
  await expect(writer).toHaveAttribute("data-writer-state", "updating");
  await expect(writer).toContainText("자료 업데이트 중");

  screener.showStatus({ ...base, writer: { state: "stale", at: 1_762_420_000 } });
  await expect(writer).toHaveAttribute("data-writer-state", "stale");
  await expect(writer).toContainText("자료 늦음");
  await expect(writer).toContainText("11-06(금) 자료가 필요합니다");
  await expect(panel(page).getByText("새 자료가 필요합니다")).toBeVisible();
  await expect(updateBand(page)).toHaveCount(0);

  screener.showStatus({ ...readyStatus(), writer: { state: "ready", at: 1_762_420_000 } });
  await page.reload();
  await openScreener(page);
  await expect(results(page)).toBeVisible();
  await expect(writer).toHaveCount(0);
  await expect(updateBand(page)).toHaveCount(0);
});

const WRITER_STATES = [
  { state: "updating", label: "자료 업데이트 중" },
  { state: "stale", label: "자료 늦음" },
  { state: "failed", label: "업데이트 멈춤" },
  { state: "not_running", label: "업데이트 응답 없음" },
] as const;

for (const { state, label } of WRITER_STATES) {
  test(`사본 모드에서 결과를 보는 중 업데이트 상태가 ${state}로 바뀌어도 목록은 밀리지 않고 상태 글자만 바뀐다`, async ({ scenario, screener, page }, info) => {
    scenario.documents.saveScreens({ screens: [SEEDED_SCREEN], revision: 1 });
    screener.showStatus({ ...readyStatus(), writer: { state: "ready", at: 1_762_420_000 } });
    screener.showResult(highResult());
    await page.goto("/chart");
    await openScreener(page);
    await rerun(page);
    await expect(rows(page)).toHaveCount(4);
    const writer = screenerHead(page).or(panel(page)).locator("[data-writer-state]");
    await expect(writer).toHaveCount(0);
    const before = (await rows(page).first().boundingBox())!.y;
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await panel(page).screenshot({ path: info.outputPath("ready.png") });

    screener.showStatus({ ...readyStatus(), lastDay: state === "stale" || state === "updating" ? "2026-11-05" : "2026-11-06", needDay: "2026-11-06", writer: { state, at: 1_762_420_000 } });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await expect(writer).toHaveText(label);
    await expect(writer).toHaveAttribute("title", /까지 받음 · .+ 확인$/);
    expect((await rows(page).first().boundingBox())!.y).toBe(before);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await panel(page).screenshot({ path: info.outputPath(`${state}.png`) });
  });
}

const RANK_SCREEN: Screen = { id: "rank", name: "순위 식", markets: [], exclude: [], conditions: [] };
const rankedRows = () => {
  const result = resultRows([["110010", "가상전자", "11-06"], ["110020", "가상화학", "11-06"], ["110030", "가상바이오", "11-06"], ["110040", "가상정지", "11-06"]]);
  const ranks: Record<string, { traded_value: number } | undefined> = { "110010": { traded_value: 3 }, "110020": { traded_value: 1 }, "110030": { traded_value: 2 } };
  return { ...result, rows: result.rows.map((row) => ({ ...row, ...(ranks[row.symbol] ? { ranks: ranks[row.symbol] } : {}) })) };
};

test("순위 조건을 메뉴에서 더하고 숫자를 바꿔 실행하면 순위 열이 나오고 정렬 메뉴로 정렬되며, 저장한 조건식은 새로고침 뒤에도 그대로 열린다", async ({ scenario, screener, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  scenario.documents.saveScreens({ screens: [RANK_SCREEN], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(rankedRows());
  const sentConditions: Condition[][] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !/^\/api\/screener\/(run|live)$/.test(new URL(request.url()).pathname)) return;
    const body = request.postDataJSON();
    sentConditions.push(("screen" in body ? body.screen : body).conditions);
  });
  await page.goto("/chart");
  await openScreener(page);
  await expandEditor(page);
  const dialog = editor(page, "조건식 편집");

  await test.step("조건 추가 목록 맨 위가 순위 묶음이고 거래대금으로 검색하면 거래대금 순위가 먼저다", async () => {
    await dialog.getByRole("button", { name: "조건 추가", exact: true }).click();
    const popup = page.getByRole("dialog", { name: "조건 추가", exact: true });
    await expect(popup.getByRole("group").first()).toHaveAccessibleName("순위");
    await expect(popup.getByRole("group").first().getByRole("button").locator("span:first-child")).toHaveText(["거래대금 순위", "거래량 순위", "상승률 순위", "하락률 순위"]);
    await popup.getByRole("textbox", { name: "조건 종류 검색", exact: true }).fill("거래대금");
    await expect(popup.getByRole("group").first()).toHaveAccessibleName("순위");
    await popup.getByRole("group").first().getByRole("button", { name: "거래대금 순위", exact: true }).click();
    await expect(popup).toBeHidden();
  });

  await test.step("50위 안이다 줄에는 봉 주기와 최근 기간이 없고 숫자는 자주 쓰는 값으로 바꾼다", async () => {
    await expectKind(dialog, 1, "traded_value_rank");
    await expectSentence(dialog, 1, "거래대금 순위 50위 안이다");
    await expect(dialog.getByRole("combobox", { name: "조건 1 봉 주기" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "조건 1 최근 기간" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "조건 1 종류", exact: true })).toHaveAttribute("title", "오늘 순위 · 대상 시장과 제외를 적용한 종목끼리 매깁니다");
    await dialog.getByRole("button", { name: "조건 1 순위", exact: true }).click();
    const presets = page.getByRole("dialog", { name: "조건 1 순위 자주 쓰는 값", exact: true });
    await expect(presets.getByRole("button")).toHaveText(["10", "20", "30", "50", "100", "200"]);
    await presets.getByRole("button", { name: "30", exact: true }).click();
    await expectSentence(dialog, 1, "거래대금 순위 30위 안이다");
    await fillNumber(dialog.getByRole("button", { name: "조건 1 순위", exact: true }), "20");
    await expectSentence(dialog, 1, "거래대금 순위 20위 안이다");
  });

  await test.step("0을 넣으면 줄 아래에 오류가 보이고 실행되지 않으며 고치면 풀린다", async () => {
    await fillNumber(dialog.getByRole("button", { name: "조건 1 순위", exact: true }), "0");
    await expect(dialog.getByRole("alert")).toHaveText("순위: 1 이상의 정수를 넣으세요");
    await expect(dialog.getByText("조건식의 잘못된 값을 고쳐 주세요")).toBeVisible();
    await fillNumber(dialog.getByRole("button", { name: "조건 1 순위", exact: true }), "20");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

  await test.step("저장하고 실행하면 순위 조건이 서버로 가고 순위 열이 2위 꼴로 나온다", async () => {
    const saved = savedTo(page, "/api/screens");
    await dialog.getByRole("button", { name: "저장" }).click();
    await saved;
    await savedEditor(dialog);
    expect(scenario.documents.screens().screens[0]!.conditions).toEqual([{ kind: "rank", by: "traded_value", within: 20 }]);
    await maximizeWindow(page, "조건검색");
    await expect(rows(page)).toHaveCount(4);
    expect(sentConditions.at(-1)).toEqual([{ kind: "rank", by: "traded_value", within: 20 }]);
    await expect(results(page).getByRole("columnheader")).toHaveText(["종목", "거래대금 순위", "현재가"]);
    await expect(rows(page).nth(0).locator("td").nth(3)).toHaveText("3위");
    await expect(rows(page).nth(1).locator("td").nth(3)).toHaveText("1위");
    await expect(rows(page).nth(3).locator("td").nth(3)).toHaveText("—");
  });

  await test.step("정렬 메뉴에서 순위를 고르면 작은 순으로 정렬되고 순위가 없는 줄은 끝에 두며, 다시 고르면 큰 순이다", async () => {
    await sortResults(page, "거래대금 순위");
    await expect(results(page).getByRole("columnheader", { name: /거래대금 순위/ })).toHaveAttribute("aria-sort", "ascending");
    await expectRows(page, [["110020", "가상화학"], ["110030", "가상바이오"], ["110010", "가상전자"], ["110040", "가상정지"]]);
    await sortResults(page, "거래대금 순위");
    await expectRows(page, [["110010", "가상전자"], ["110030", "가상바이오"], ["110020", "가상화학"], ["110040", "가상정지"]]);
  });

  await test.step("새로고침 뒤에도 저장한 순위 조건식이 그대로 열린다", async () => {
    await page.reload();
    await openScreener(page);
    await expect(screenChooser(page)).toHaveText("순위 식");
    await expandEditor(page);
    await expectKind(editor(page, "조건식 편집"), 1, "traded_value_rank");
    await expectSentence(editor(page, "조건식 편집"), 1, "거래대금 순위 20위 안이다");
    await expect(editor(page, "조건식 편집").getByRole("alert")).toHaveCount(0);
  });
});
