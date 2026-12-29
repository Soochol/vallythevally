import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { serveBacktest } from "./fixtures/backtest-data";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { expect, type Scenario, test } from "./harness";
import { openPhoneSearch, PHONE, openPhoneSettings, phoneView } from "./phone";

const SHOTS_DIR = process.env.VALLY_2449_SHOTS_DIR ?? "";

async function maybeShot(page: Page, filename: string): Promise<void> {
  if (!SHOTS_DIR) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, filename) });
}

const BOARD_SAMPLE_POSTS = () => [
  makeSamplePost({
    id: "p-hynix",
    title: "SK하이닉스 HBM 증설 일정 정리",
    body: "분기 출하량 추정치와 단가 흐름을 정리했습니다.",
    category: "analysis",
    symbols: ["000660", "005930"],
    voteCount: 31,
    commentCount: 4,
    editorPick: true,
  }),
  makeSamplePost({
    id: "p-samsung",
    title: "삼성전자 실적과 수급 점검",
    body: "외국인 순매수 추이와 거래대금 변화를 봅니다.",
    category: "strategy",
    symbols: ["005930"],
    voteCount: 14,
    commentCount: 2,
  }),
  makeSamplePost({
    id: "p-notice",
    kind: "notice",
    category: "notice",
    title: "커뮤니티 운영 안내",
    body: "공지 사항을 확인해 주세요.",
    symbols: [],
    voteCount: 5,
    commentCount: 0,
  }),
];

function seedBoardWithQuotes(scenario: Scenario): void {
  new CommunityFixture(scenario, { posts: BOARD_SAMPLE_POSTS() });
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({
      body: [
        { symbol: "000660", price: 210_500, change: 7_500, changeRate: 3.69, volume: 3_210_000, updatedAt: 1_762_650_000 },
        { symbol: "005930", price: 72_400, change: -1_500, changeRate: -2.03, volume: 12_450_000, updatedAt: 1_762_650_000 },
      ],
    }),
  );
  scenario.on(
    (url) => url.pathname === "/api/symbols/000660",
    () => ({ body: { code: "000660", name: "SK하이닉스", kind: "common", market: "kospi", nxtEnabled: true } }),
  );
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930",
    () => ({ body: { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } }),
  );
}

async function openJournalDemo(page: Page): Promise<void> {
  await page.goto("/journal");
  const demoBtn = page.getByRole("button", { name: "예시 데이터 보기", exact: true });
  await expect(demoBtn).toBeVisible();
  await demoBtn.click();
  await expect(page.getByTestId("phone-journal-trade-row").first()).toBeVisible();
}

const MATRIX_SCREENS = ["journal", "backtest", "board", "me", "search", "login"] as const;
type MatrixScreen = (typeof MATRIX_SCREENS)[number];

interface MatrixCombo {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly theme: "dark" | "light";
}

const MATRIX_COMBOS: readonly MatrixCombo[] = [
  { id: "360-dark", width: 360, height: 844, theme: "dark" },
  { id: "360-light", width: 360, height: 844, theme: "light" },
  { id: "390-dark", width: 390, height: 844, theme: "dark" },
  { id: "390-light", width: 390, height: 844, theme: "light" },
];

const MATRIX_SLICES: readonly { readonly screen: MatrixScreen; readonly combos: readonly MatrixCombo[] }[] =
  MATRIX_SCREENS.map((screen) => ({ screen, combos: MATRIX_COMBOS }));

const INTERACTIVE_QUERY = [
  "button",
  "input",
  "select",
  "textarea",
  "[role='tab']",
  "[role='option']",
  "[role='switch']",
  "a[href]",
].join(",");

async function checkLayoutAndTargetHeights(page: Page, label: string): Promise<{
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly checkedCount: number;
  readonly minHeight: number;
}> {
  const result = await page.evaluate(
    ({ selector }) => {
      const scrollWidth = document.documentElement.scrollWidth;
      const clientWidth = document.documentElement.clientWidth;
      const violations: string[] = [];
      let checkedCount = 0;
      let minHeight = Infinity;

      const hitsElement = (x: number, y: number, el: Element): boolean => {
        const cx = Math.max(0, Math.min(window.innerWidth - 1, x));
        const cy = Math.max(0, Math.min(window.innerHeight - 1, y));
        const top = document.elementsFromPoint(cx, cy)[0];
        return Boolean(top && (el.contains(top) || top.contains(el)));
      };

      for (const el of document.querySelectorAll(selector)) {
        if (el.closest("[inert]")) continue;
        if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") continue;
        if (el.tagName === "A" && el.closest(".board-detail-body") !== null) continue;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none" || Number(style.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
        const cx = Math.max(0, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
        const cy = Math.max(0, Math.min(window.innerHeight - 1, rect.top + rect.height / 2));
        if (!hitsElement(cx, cy, el)) continue;
        checkedCount += 1;
        minHeight = Math.min(minHeight, rect.height);
        if (rect.height < 43.5) {
          const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
          const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
          violations.push(`${el.tagName.toLowerCase()}${cls}("${text}") ${Math.round(rect.width)}x${Math.round(rect.height)}`);
        }
      }

      return {
        scrollWidth,
        clientWidth,
        checkedCount,
        minHeight: Number.isFinite(minHeight) ? Math.round(minHeight * 10) / 10 : 44,
        violations,
      };
    },
    { selector: INTERACTIVE_QUERY },
  );

  expect(result.scrollWidth, `${label}: horizontal overflow`).toBeLessThanOrEqual(result.clientWidth);
  expect(result.violations, `${label}: interactive height < 44px`).toEqual([]);
  return {
    scrollWidth: result.scrollWidth,
    clientWidth: result.clientWidth,
    checkedCount: result.checkedCount,
    minHeight: result.minHeight,
  };
}

async function openMatrixScreen(page: Page, scenario: Scenario, screen: MatrixScreen): Promise<void> {
  switch (screen) {
    case "journal":
      await openJournalDemo(page);
      return;
    case "backtest":
      serveBacktest(scenario);
      await page.goto("/backtest");
      await expect(page.getByTestId("phone-bt-verdict")).toBeVisible();
      return;
    case "board":
      seedBoardWithQuotes(scenario);
      await page.goto("/board");
      await expect(page.getByTestId("phone-board-post").first()).toBeVisible();
      return;
    case "me":
      await page.goto("/?screen=me");
      await expect(page.getByTestId("phone-me-screen")).toBeVisible();
      return;
    case "search":
      await page.goto("/?screen=stock&code=005930");
      await openPhoneSearch(page);
      await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
      return;
    case "login":
      scenario.publicMode.enable(null);
      await page.goto("/");
      await expect(page.getByTestId("logged-in-home")).toBeVisible();
      await page.getByRole("button", { name: "로그인", exact: true }).click();
      await expect(page.getByTestId("phone-login-sheet")).toBeVisible();
      return;
  }
}

test.use(PHONE);

test("AC1: 매매 복기·백테스트·게시판의 보기는 위 이름 줄에 있고 글 상세·내 것·설정에는 이름 줄이 없다", async ({ page, scenario }) => {
  serveBacktest(scenario);

  await page.goto("/journal");
  const journalBar = page.getByTestId("phone-view-row");
  await expect(journalBar.getByRole("tab")).toHaveText(["거래", "분석"]);
  await expect(journalBar.getByRole("tab", { name: "거래", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.goto("/backtest");
  const backtestBar = page.getByTestId("phone-view-row");
  await expect(backtestBar.getByRole("tab")).toHaveText(["결과", "거래", "조건"]);
  await expect(backtestBar.getByRole("tab", { name: "결과", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.goto("/?screen=me");
  await expect(page.getByTestId("phone-me-screen")).toBeVisible();
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);
  await expect(page.getByTestId("phone-me-screen").getByRole("tablist")).toHaveCount(0);

  seedBoardWithQuotes(scenario);
  await page.goto("/board");
  const boardBar = page.getByTestId("phone-view-row");
  await expect(boardBar.getByRole("tab")).toHaveText(["인기", "최신"]);
  await expect(boardBar.getByRole("tab", { name: "인기", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("phone-board-category-btn")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /모든 글/ })).toHaveCount(0);

  await page.goto("/board?feed=picks&cat=analysis");
  await expect(boardBar.getByRole("tab")).toHaveText(["인기", "최신"]);
  await expect(boardBar.getByRole("tab", { name: "인기", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("phone-board-post")).toHaveCount(2);

  await page.goto("/board?cat=notice");
  await expect(page.getByTestId("phone-board-notice-chip")).toBeVisible();
  await expect(page.getByTestId("phone-board-post")).toHaveCount(1);
  await expect(page.getByTestId("phone-board-post").first()).toContainText("커뮤니티 운영 안내");

  await page.goto("/board");
  await page.getByTestId("phone-board-post").first().click();
  await expect(page.getByTestId("phone-board-detail-screen")).toBeVisible();
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);
  await expect(page.getByTestId("phone-board-comment-bar")).toBeVisible();
});

test("AC2·AC3: 매매 복기 첫 거래가 이름 줄 아래 212px 안에서 시작하고 일별 막대·기간·종목·태그·당일/스윙·정렬 필터가 동작한다", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-18T10:00:00+09:00"));
  await openJournalDemo(page);
  await maybeShot(page, "journal.png");

  const firstTradeBox = await page.getByTestId("phone-journal-trade-row").first().boundingBox();
  expect(firstTradeBox).not.toBeNull();
  const measuredY = Math.round(firstTradeBox!.y * 10) / 10;
  console.log(`MEASURE_JOURNAL_FIRST_TRADE_Y=${measuredY}`);
  const views = (await page.getByTestId("phone-view-row").boundingBox())!;
  expect(views.y + views.height).toBeLessThanOrEqual(104);
  expect(measuredY - (views.y + views.height)).toBeLessThanOrEqual(212);

  const periodTrigger = page.getByTestId("phone-journal-period-trigger");
  const periodSheet = page.getByTestId("phone-journal-period-sheet");
  await expect(periodTrigger).toContainText("2026.11.18");
  await periodTrigger.click();
  await periodSheet.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "월", exact: true }).click();
  await periodSheet.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(periodTrigger).toContainText("11월");

  const totalBefore = await page.getByTestId("phone-journal-trade-row").count();
  expect(totalBefore).toBeGreaterThan(1);

  const dayButtons = page.locator("[data-journal-day]");
  const dayCount = await dayButtons.count();
  expect(dayCount).toBeGreaterThan(1);

  const targetDayBtn = dayButtons.first();
  const targetDay = (await targetDayBtn.getAttribute("data-journal-day"))!;
  await targetDayBtn.click();
  await expect(targetDayBtn).toHaveAttribute("aria-pressed", "true");
  const monthNum = Number(targetDay.slice(5, 7));
  const dayNum = Number(targetDay.slice(8, 10));
  await expect(page.getByTestId("phone-journal-list-heading")).toContainText(`${monthNum}월 ${dayNum}일`);
  const filteredDayCount = await page.getByTestId("phone-journal-trade-row").count();
  expect(filteredDayCount).toBeGreaterThan(0);
  expect(filteredDayCount).toBeLessThan(totalBefore);

  await targetDayBtn.click();
  await expect(targetDayBtn).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("phone-journal-trade-row")).toHaveCount(totalBefore);

  await periodTrigger.click();
  await expect(periodSheet).toBeVisible();
  await periodSheet.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "전체", exact: true }).click();
  await periodSheet.getByRole("button", { name: "닫기", exact: true }).click();
  const allPeriodCount = await page.getByTestId("phone-journal-trade-row").count();
  expect(allPeriodCount).toBeGreaterThan(totalBefore);

  await page.getByTestId("phone-journal-filter-trigger").click();
  const filterSheet = page.getByTestId("phone-journal-filter-sheet");
  await expect(filterSheet).toBeVisible();

  const symbolBtn = filterSheet.getByRole("group", { name: "종목 필터" }).locator("button").nth(1);
  const symbolName = (await symbolBtn.innerText()).trim();
  await symbolBtn.click();
  await filterSheet.getByRole("button", { name: "닫기", exact: true }).click();
  const symRows = page.getByTestId("phone-journal-trade-row");
  const symCount = await symRows.count();
  expect(symCount).toBeGreaterThan(0);
  expect(symCount).toBeLessThan(allPeriodCount);
  await expect(symRows.first()).toContainText(symbolName);

  await page.getByTestId("phone-journal-filter-trigger").click();
  await filterSheet.getByTestId("phone-journal-filter-reset").click();
  await filterSheet.getByRole("group", { name: "태그 필터" }).getByRole("button", { name: "#돌파매매", exact: true }).click();
  await filterSheet.getByRole("button", { name: "닫기", exact: true }).click();
  const tagCount = await page.getByTestId("phone-journal-trade-row").count();
  expect(tagCount).toBeGreaterThan(0);
  expect(tagCount).toBeLessThan(allPeriodCount);

  await page.getByTestId("phone-journal-filter-trigger").click();
  await filterSheet.getByTestId("phone-journal-filter-reset").click();
  await filterSheet.getByRole("group", { name: "당일과 스윙 구분" }).getByRole("button", { name: "스윙", exact: true }).click();
  await filterSheet.getByRole("button", { name: "닫기", exact: true }).click();
  const swingCount = await page.getByTestId("phone-journal-trade-row").count();
  expect(swingCount).toBeGreaterThan(0);
  expect(swingCount).toBeLessThan(allPeriodCount);

  await page.getByTestId("phone-journal-filter-trigger").click();
  await filterSheet.getByRole("group", { name: "당일과 스윙 구분" }).getByRole("button", { name: "당일", exact: true }).click();
  await filterSheet.getByRole("button", { name: "닫기", exact: true }).click();
  const intradayCount = await page.getByTestId("phone-journal-trade-row").count();
  expect(intradayCount).toBeGreaterThan(0);
  expect(intradayCount).toBeLessThan(allPeriodCount);
  expect(intradayCount).not.toBe(swingCount);

  const firstIdBeforeSort = await page.getByTestId("phone-journal-trade-row").first().getAttribute("data-trade-id");
  await page.getByTestId("phone-journal-filter-trigger").click();
  await filterSheet.getByTestId("phone-journal-filter-reset").click();
  await filterSheet.getByRole("group", { name: "정렬 기준" }).getByRole("button", { name: /^손익/ }).click();
  await filterSheet.getByRole("button", { name: "닫기", exact: true }).click();
  const firstIdAfterSort = await page.getByTestId("phone-journal-trade-row").first().getAttribute("data-trade-id");
  expect(firstIdAfterSort).not.toBe(firstIdBeforeSort);

  await phoneView(page, "분석").click();
  await expect(page.getByTestId("phone-journal-analytics")).toBeVisible();
  await expect(page.getByTestId("phone-journal-kpis")).toContainText(/평균 손실\s*−/);
  await maybeShot(page, "journal-analytics.png");
});

test("AC4: 백테스트 첫 화면에 판정·핵심 KPI 4개·수익곡선이 보이고 조건 탭에서 파라미터를 바꿔 다시 돌린다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");

  const verdict = page.getByTestId("phone-bt-verdict");
  const kpis = page.getByTestId("phone-bt-kpis");
  const equity = page.getByTestId("phone-bt-equity");
  await expect(verdict).toBeVisible();
  await expect(kpis).toBeVisible();
  await expect(equity.locator("svg").first()).toBeVisible();
  await maybeShot(page, "backtest.png");

  await expect(kpis.locator("dt")).toHaveText(["총수익률", "최대 낙폭", "승률", "수익 팩터"]);
  const equityBox = (await equity.boundingBox())!;
  expect(equityBox.y + equityBox.height).toBeLessThanOrEqual(844);

  const checkRows = page.getByTestId("phone-bt-checks").locator("button");
  await expect(checkRows).toHaveCount(6);
  for (let i = 0; i < 6; i += 1) {
    const box = (await checkRows.nth(i).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  const runsBefore = seen.length;
  await phoneView(page, "조건").click();
  const readonlyCode = page.getByTestId("phone-bt-readonly-code");
  await expect(readonlyCode).toBeVisible();
  expect(await readonlyCode.evaluate((el) => el.tagName)).toBe("PRE");
  await expect(page.locator("textarea, .cm-content")).toHaveCount(0);
  await maybeShot(page, "backtest-params.png");

  const slider = page.getByTestId("phone-bt-params").locator("input[type='range']").first();
  await expect(slider).toBeVisible();
  const minVal = Number(await slider.getAttribute("min"));
  const maxVal = Number(await slider.getAttribute("max"));
  const curVal = Number(await slider.inputValue());
  const nextVal = curVal === minVal ? maxVal : minVal;
  await slider.fill(String(nextVal));
  await expect(readonlyCode).toContainText(`param(${nextVal}`);

  await page.getByTestId("phone-bt-rerun").click();
  await expect.poll(() => seen.length).toBeGreaterThan(runsBefore);
  expect(seen.at(-1)).toContain(`param(${nextVal}`);
  await expect(page.getByTestId("phone-bt-verdict")).toBeVisible();
  await expect(phoneView(page, "결과")).toHaveAttribute("aria-selected", "true");
});

test("AC5: 커뮤니티 목록과 글 상세의 종목 태그가 종목 이름과 등락률을 함께 보인다", async ({ page, scenario }) => {
  seedBoardWithQuotes(scenario);
  await page.goto("/board");

  const hynixTag = page.locator(".phone-board-sym-tag[data-symbol='000660']").first();
  const samsungTag = page.locator(".phone-board-sym-tag[data-symbol='005930']").first();
  await expect(hynixTag).toContainText("SK하이닉스");
  await expect(hynixTag).toContainText("+3.69%");
  await expect(samsungTag).toContainText("삼성전자");
  await expect(samsungTag).toContainText(/[-−]2\.03%/);
  await maybeShot(page, "board.png");

  await page.getByTestId("phone-board-post").first().click();
  await expect(page.getByTestId("phone-board-detail-screen")).toBeVisible();
  const detailCard = page.locator("[data-testid='phone-board-sym-card'][data-symbol='000660']");
  await expect(detailCard).toContainText("SK하이닉스");
  await expect(detailCard).toContainText("210,500");
  await expect(detailCard).toContainText("+3.69%");
  await maybeShot(page, "board-post.png");
});

test("AC6: 계정·설정은 탭 없는 단일 목록이고 증권사 계좌를 누르면 계좌 하위 보기로 들어간다", async ({ page }) => {
  await page.goto("/?screen=me&section=settings");
  const meScreen = page.getByTestId("phone-me-screen");
  await expect(meScreen).toBeVisible();
  await expect(meScreen).toHaveAttribute("data-me-view", "list");
  await expect(meScreen.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);
  await expect(meScreen.getByTestId("phone-me-quote-row")).toBeVisible();
  await expect(meScreen.getByTestId("phone-me-broker-row")).toBeVisible();
  await expect(meScreen.getByRole("group", { name: "색상" })).toBeVisible();
  await expect(meScreen.getByRole("group", { name: "목록 줄 높이" })).toBeVisible();
  await expect(meScreen.getByTestId("phone-me-account-settings-row")).toBeVisible();
  await maybeShot(page, "me.png");

  await meScreen.getByTestId("phone-me-broker-row").click();
  await expect(meScreen).toHaveAttribute("data-me-view", "broker");
  await expect(meScreen.getByRole("heading", { name: "증권사 계좌", exact: true })).toBeVisible();
  await expect(meScreen.getByTestId("phone-me-account-section")).toContainText("보유 종목과 미체결 내역");

  await meScreen.getByRole("button", { name: "연결 설정", exact: true }).click();
  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settingsDialog).toBeVisible();
  await settingsDialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(settingsDialog).toHaveCount(0);

  await meScreen.getByTestId("phone-me-broker-back").click();
  await expect(meScreen).toHaveAttribute("data-me-view", "list");
});

test("AC7: 휴대폰 검색은 최근 본 종목을 먼저 보이고 시장 필터·단축키 판을 숨기며 설정에서 PC 전용 항목을 뺀다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, idx) => (idx === 0 ? { ...list, symbols: ["000660"] } : list)),
  });

  await page.goto("/?screen=stock&code=005930");
  await openPhoneSearch(page);
  const searchDialog = page.getByRole("dialog", { name: "종목 검색" });
  const combobox = searchDialog.getByRole("combobox", { name: "종목 검색" });
  await combobox.fill("005930");
  await expect(searchDialog.getByRole("option").filter({ hasText: "005930" })).toHaveAttribute("aria-disabled", "false");
  await searchDialog.getByRole("option").filter({ hasText: "005930" }).click();
  await expect(searchDialog).toHaveCount(0);

  await openPhoneSearch(page);
  await expect(searchDialog).toBeVisible();
  await expect(searchDialog.getByRole("group", { name: "시장 필터" })).toHaveCount(0);
  await expect(searchDialog).not.toContainText("단축키 판");
  const listText = await searchDialog.getByRole("listbox").innerText();
  expect(listText.indexOf("최근 본 종목")).toBeGreaterThanOrEqual(0);
  expect(listText.indexOf("바로 가기")).toBeGreaterThan(listText.indexOf("최근 본 종목"));
  expect(listText.indexOf("관심종목")).toBeGreaterThan(listText.indexOf("최근 본 종목"));
  await expect(searchDialog.getByRole("option").filter({ hasText: "005930" }).first().getByLabel("현재가")).not.toHaveText("—");
  await maybeShot(page, "search-empty.png");

  await combobox.fill("ㅅㅅ");
  await expect(searchDialog.getByRole("group", { name: "시장 필터" })).toBeVisible();
  await expect(searchDialog.getByRole("option").filter({ hasText: "005930" }).getByLabel("등락률")).not.toHaveText("—");
  await expect(searchDialog).not.toContainText("단축키 판");
  await maybeShot(page, "search-typed.png");

  await combobox.fill(">");
  await expect(searchDialog).not.toContainText("단축키 판");
  await page.keyboard.press("Escape");

  await page.goto("/?screen=home");
  await openPhoneSettings(page, "화면 설정");
  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settingsDialog).toBeVisible();
  const settingsPanel = settingsDialog.getByRole("tabpanel");
  await expect(settingsPanel).not.toContainText("화면 배율");
  await expect(settingsPanel).not.toContainText("서버 파일 설정");
  await expect(settingsPanel).not.toContainText("서버 설정 · 읽기 전용");

  await settingsDialog.getByRole("button", { name: "시스템 설정 목록으로" }).click();
  await expect(settingsDialog.getByRole("tab", { name: /^단축키/ })).toHaveCount(0);
  await expect(settingsDialog.getByRole("tab", { name: /^데이터 · 저장소/ })).toHaveCount(0);
  await expect(settingsDialog.getByRole("tab", { name: /^정보/ })).toHaveCount(0);
});

test("AC8: 휴대폰 로그인 시트가 화면 아래에 떠서 열리고 Google·네이버·동의 문구·44px 약관 링크를 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await page.getByRole("button", { name: "로그인", exact: true }).click();

  const sheet = page.getByTestId("phone-login-sheet");
  await expect(sheet).toBeVisible();
  await maybeShot(page, "login.png");

  const sheetBox = (await sheet.boundingBox())!;
  expect(sheetBox.y + sheetBox.height).toBeGreaterThanOrEqual(836);
  await expect(sheet.getByRole("button", { name: "Google로 로그인", exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "네이버 로그인", exact: true })).toBeVisible();
  await expect(sheet).toContainText("계속하면 이용약관과 개인정보처리방침에 동의합니다.");

  const termsBox = (await sheet.getByRole("link", { name: "이용약관", exact: true }).boundingBox())!;
  const privacyBox = (await sheet.getByRole("link", { name: "개인정보처리방침", exact: true }).boundingBox())!;
  expect(termsBox.height).toBeGreaterThanOrEqual(44);
  expect(privacyBox.height).toBeGreaterThanOrEqual(44);
});

test("AC9: 6개 화면 × 4개 조합 매트릭스가 빠짐없이 구성되고 각 그룹 크기가 4 이하다", () => {
  expect(MATRIX_SLICES.map((s) => s.screen)).toEqual([...MATRIX_SCREENS]);
  for (const slice of MATRIX_SLICES) {
    expect(slice.combos.length).toBeLessThanOrEqual(4);
    expect(slice.combos.map((c) => c.id)).toEqual(["360-dark", "360-light", "390-dark", "390-light"]);
  }
});

for (const slice of MATRIX_SLICES) {
  test(`AC9: ${slice.screen} 화면이 360·390 × 다크·라이트 4조합에서 가로 넘침 없이 44px 터치 높이를 지킨다`, async ({ page, scenario }) => {
    for (const combo of slice.combos) {
      await page.setViewportSize({ width: combo.width, height: combo.height });
      await page.addInitScript((theme) => {
        localStorage.setItem("vally.theme", theme === "dark" ? "editorial-dark" : "editorial-light");
      }, combo.theme);
      await openMatrixScreen(page, scenario, slice.screen);
      await expect(page.locator("html")).toHaveAttribute("data-theme", combo.theme);
      const metrics = await checkLayoutAndTargetHeights(page, `${slice.screen}@${combo.id}`);
      console.log(
        `MEASURE_AC9 ${slice.screen}@${combo.id} scroll=${metrics.scrollWidth}/${metrics.clientWidth} targets=${metrics.checkedCount} minH=${metrics.minHeight}`,
      );
    }
  });
}
