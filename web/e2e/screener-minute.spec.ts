import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerResult } from "../src/api/generated/ScreenerResult";
import { readyStatus, resultRows, runError } from "./fixtures/screener";
import { expect, test, cell } from "./screener-harness";
import { editor, openScreener, panel, pickPeriod, results, rows, runButton, savedTo, updateBand, waitForUpdateToFinish } from "./screener-page";
import { addCondition, expandEditor, fillNumber, renameScreen, savedEditor } from "./sentence-editor";
import { selectOption } from "./select-option";

const MINUTE_AT_0950 = Date.parse("2026-11-09T09:50:00+09:00") / 1000;
const MINUTE_AT_PREV = Date.parse("2026-11-06T15:30:00+09:00") / 1000;

function minuteResult(): ScreenerResult {
  const base = resultRows(
    [
      ["110030", "가상분할", "2026-11-09"],
      ["110035", "가상전자우", "2026-11-06"],
    ],
    {
      asOf: "2026-11-09",
      universe: 2600,
      excluded: { listedTooShort: 1, historyShort: 3, unconfirmed: 0, minuteUncovered: 1360 },
      minuteBasis: {
        session: "open",
        periods: [{ period: "5m", barStart: MINUTE_AT_0950, confirmed: true }],
      },
    },
  );
  return {
    ...base,
    rows: [
      { ...base.rows[0]!, matchedAt: MINUTE_AT_0950 },
      { ...base.rows[1]!, matchedAt: MINUTE_AT_PREV },
    ],
  };
}

test("기본 주기와 행 주기로 분봉 조건을 만들고 보관 봉 초과를 막으며 확정/현재 봉 옵션을 저장한다", async ({ scenario, screener, page }) => {
  screener.showStatus(readyStatus());
  await page.goto("/");
  await openScreener(page);

  await panel(page).getByRole("button", { name: "새 조건식" }).click();
  const dialog = editor(page, "새 조건식");
  await renameScreen(dialog, "5분봉 돌파");
  await selectOption(dialog.getByRole("combobox", { name: "기본 주기" }), "5m");
  await addCondition(dialog);

  await expect(dialog.getByRole("combobox", { name: "조건 1 봉 주기" })).toHaveAttribute("data-value", "5m");
  await expect(dialog.locator("[data-minute-retention]")).toHaveText("필요 60 / 보관 770봉");
  await expect(dialog.getByRole("group", { name: "분봉 기준" })).toBeVisible();

  await fillNumber(dialog.getByRole("button", { name: "조건 1 신고가 기간" }), "800");
  await expect(dialog.getByRole("alert")).toContainText("보관한 5분봉(약 770봉, 10거래일)보다 깁니다");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  expect(scenario.documents.screens().screens).toHaveLength(0);

  await fillNumber(dialog.getByRole("button", { name: "조건 1 신고가 기간" }), "60");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("group", { name: "분봉 기준" }).getByRole("button", { name: "현재 봉 포함", exact: true }).click();

  const saved = savedTo(page, "/api/screens");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await savedEditor(dialog);

  const stored = scenario.documents.screens().screens[0]!;
  expect(stored.minuteBars).toBe("current");
  expect(stored.conditions[0]).toMatchObject({ kind: "new_high", period: "5m", n: 60 });
});

test("분봉 실행 결과의 기준 배지·기준 봉 열·미수집 집계·차트 주기 따라가기와 새 봉 확정 띠를 표시한다", async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  const minuteScreen: Screen = {
    id: "min-5m",
    name: "5분봉 돌파",
    markets: [],
    exclude: [],
    conditions: [{ kind: "new_high", period: "5m", recentBars: 3, field: "high", n: 60 }],
  };
  scenario.documents.saveScreens({ screens: [minuteScreen], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(minuteResult());

  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await openScreener(page);

  let runCount = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/screener/live") runCount += 1;
  });

  await runButton(page).click();
  await expect(rows(page)).toHaveCount(2);
  expect(runCount).toBe(1);

  const basis = results(page).locator("[data-minute-basis]");
  await expect(basis).toContainText("장중");
  await expect(basis).toContainText("5분봉 09:50 확정");
  await expect(basis).toContainText("분봉 미수집 1,360종목");
  await expect(results(page).getByRole("columnheader")).toHaveText(["종목", "현재가", "등락률", "기준 봉"]);
  await expect(rows(page).nth(0)).toContainText("09:50");
  await expect(rows(page).nth(1)).toContainText("11/06 15:30");

  await rows(page).nth(0).getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할 통합 5분/);

  await panel(page).getByRole("button", { name: "스크리너 메뉴" }).click();
  const menu = page.getByRole("menu", { name: "스크리너 메뉴" });
  const follow = menu.getByRole("menuitemcheckbox", { name: "주기 따라가기", exact: true });
  await expect(follow).toHaveAttribute("aria-checked", "true");
  await follow.click();
  await expect(follow).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await pickPeriod(page, "일");
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할 통합 일/);
  await rows(page).nth(1).getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상전자우 통합 일/);

  await page.clock.fastForward(15_000);
  await expect(results(page)).toContainText("5분봉 09:55 봉이 확정됐습니다");
  expect(runCount).toBe(1);

  await results(page).getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect.poll(() => runCount).toBe(2);

  await basis.getByRole("group", { name: "결과 분봉 기준" }).getByRole("button", { name: "현재 봉 포함", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "저장", exact: true })).toBeVisible();
  await expandEditor(page);
  await expect(editor(page, "조건식 편집").getByRole("group", { name: "분봉 기준" }).getByRole("button", { name: "현재 봉 포함", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("공용 자료 없음과 수집 지연 오류를 분봉 전용 안내로 표시한다", async ({ scenario, screener, page }) => {
  const minuteScreen: Screen = {
    id: "min-err",
    name: "5분봉 오류 확인",
    markets: [],
    exclude: [],
    conditions: [{ kind: "new_high", period: "5m", recentBars: 1, field: "high", n: 20 }],
  };
  scenario.documents.saveScreens({ screens: [minuteScreen], revision: 1 });
  await page.goto("/");
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기" }).click();
  await waitForUpdateToFinish(page);

  screener.failRun(runError("분봉 조건은 수집 공용 자료가 있는 서버에서만 실행됩니다", "minute_unavailable"), 503);
  await runButton(page).click();
  await expect(panel(page).getByRole("alert")).toContainText("분봉 조건을 실행할 수 없습니다");
  await expect(panel(page).getByRole("alert")).toContainText("수집 공용 자료가 있는 서버에서만");

  screener.failRun(runError("분봉 수집이 60초 넘게 지연되었습니다", "stale_data"), 503);
  await runButton(page).click();
  await expect(panel(page).getByRole("alert")).toContainText("분봉 수집이 지연되고 있습니다");
  await expect(panel(page).getByRole("alert").getByRole("button", { name: "다시 시도" })).toBeVisible();
});

test("과거 분봉 매칭 행을 연 뒤 오늘 매칭 행을 열면 과거 날짜 보기가 해제되고 전년도 기준 봉 셀이 넘치지 않는다", async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  const minuteScreen: Screen = {
    id: "min-jump-reset",
    name: "60분봉 돌파",
    markets: [],
    exclude: [],
    conditions: [{ kind: "new_high", period: "60m", recentBars: 3, field: "high", n: 60 }],
  };
  scenario.documents.saveScreens({ screens: [minuteScreen], revision: 1 });
  screener.showStatus(readyStatus());
  const pastJumpAt = Date.parse("2026-10-28T15:30:00+09:00") / 1000;
  const prevYearAt = Date.parse("2025-11-06T15:30:00+09:00") / 1000;
  const base = resultRows(
    [
      ["110030", "가상분할", "2026-11-09"],
      ["110035", "가상전자우", "2026-10-28"],
      ["110040", "가상화학", "2025-11-06"],
    ],
    {
      asOf: "2026-11-09",
      universe: 2600,
      excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0, minuteUncovered: 0 },
      minuteBasis: {
        session: "open",
        periods: [{ period: "60m", barStart: MINUTE_AT_0950, confirmed: true }],
      },
    },
  );
  screener.showResult({
    ...base,
    rows: [
      { ...base.rows[0]!, matchedAt: MINUTE_AT_0950 },
      { ...base.rows[1]!, matchedAt: pastJumpAt },
      { ...base.rows[2]!, matchedAt: prevYearAt },
    ],
  });

  await page.goto("/");
  await openScreener(page);
  await runButton(page).click();
  await expect(rows(page)).toHaveCount(3);

  const prevYearCell = rows(page).nth(2).getByTitle("2025/11/06 15:30");
  await expect(prevYearCell).toBeVisible();
  const overflow = await prevYearCell.evaluate((td) => {
    const scroller = td.closest("[data-screener-scroll]") as HTMLElement;
    const cellRect = td.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    return { textOverflow: td.scrollWidth > td.clientWidth + 1, beyondRight: cellRect.right > scrollerRect.right + 1 };
  });
  expect(overflow).toEqual({ textOverflow: false, beyondRight: false });

  await rows(page).nth(1).getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상전자우 통합 60분/);
  await expect(page.locator("[data-jump-chip]")).toBeVisible();

  await rows(page).nth(0).getByRole("button").click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할 통합 60분/);
  await expect(page.locator("[data-jump-chip]")).toBeHidden();
});
