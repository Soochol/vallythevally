import type { Page } from "@playwright/test";
import type { InvestorDay } from "../src/api/generated/InvestorDay";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { InvestorUnit } from "../src/api/generated/InvestorUnit";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, SEARCH_BUTTON_TITLE, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109103000" });

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });

function shiftIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + delta)).toISOString().slice(0, 10);
}

function buildTradingDays(from: string, to: string, unit: InvestorUnit): InvestorDay[] {
  const days: InvestorDay[] = [];
  let cursor = from;
  let seq = 1;
  while (cursor <= to) {
    const dow = new Date(`${cursor}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const mul = unit === "shares" ? 1000 : 100;
      days.push({
        day: cursor,
        closeWon: 60000 + seq * 100,
        changeRateBp: seq % 2 === 0 ? 125 : -75,
        volume: 100000 + seq * 500,
        turnoverMillionWon: 6000 + seq * 10,
        individual: -2 * mul,
        foreign: 3 * mul,
        institution: -1 * mul,
        financialInvestment: -1 * mul,
        insurance: 0,
        investmentTrust: 0,
        otherFinancial: 0,
        bank: 0,
        pensionFund: 0,
        privateFund: 0,
        government: 0,
        otherCorporation: 0,
        domesticForeign: 0,
      });
      seq += 1;
    }
    cursor = shiftIso(cursor, 1);
  }
  return days;
}

function registerInvestorDays(
  scenario: Scenario,
  recorded?: Array<{ symbol: string; from: string; to: string; unit: string }>,
) {
  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/investor-days$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      const unitParam = url.searchParams.get("unit") === "shares" ? "shares" : "amount";
      recorded?.push({ symbol, from, to, unit: unitParam });
      const body: InvestorDayHistory = {
        unit: unitParam,
        symbol,
        from,
        to,
        coverage: { kind: "whole_range" },
        days: buildTradingDays(from, to, unitParam),
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );
}

async function openCommand(page: Page, query: string) {
  await topbar(page).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  const input = dialog.getByRole("combobox", { name: "종목 검색" });
  await input.fill(query);
  return { dialog, input };
}

async function selectSymbol(page: Page, code: string) {
  const { dialog } = await openCommand(page, code);
  await dialog.getByRole("option").filter({ hasText: code }).first().click();
}

test("명령 팔레트에서 투자자로 일별 투자자 창을 열고 연동 색 A 차트 종목을 따른다", async ({ page, scenario }) => {
  registerInvestorDays(scenario);
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: base.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a", symbol: "005930" } : w)),
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const { dialog } = await openCommand(page, "> 투자자");
  await dialog.getByRole("option", { name: /일별 투자자 창 더하기/ }).click();

  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-symbol", "005930");
  await expect(win.getByTestId("market-symbol-name")).toContainText("삼성전자");
  await expect(win.getByTestId("investors-table")).toBeVisible();

  await selectSymbol(page, "000660");
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(win.getByTestId("market-symbol-name")).toContainText("SK하이닉스");
});

test("연동 종목이 없으면 미연동 안내, 지수를 따르면 지수 안내를 보인다", async ({ page, scenario }) => {
  registerInvestorDays(scenario);
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      ...base.windows.map((w) => (w.kind === "chart" ? { ...w, link: null, symbol: "IDX:001" } : w)),
      { id: "investors", link: null, kind: "investors" },
    ],
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win.getByTestId("investors-index-empty")).toContainText("지수에는 투자자별 자료가 없습니다");

  const linkedLayout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...linkedLayout,
    revision: linkedLayout.revision + 1,
    windows: linkedLayout.windows.map((w) => (w.kind === "investors" ? { ...w, link: "b" } : w)),
  });

  await page.reload();
  await expect(win).toBeVisible();
  await expect(win.getByTestId("unlinked-empty-state")).toContainText("연동된 종목이 없습니다");
});

test("보기 설정을 바꾸면 레이아웃에 저장되고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  registerInvestorDays(scenario);
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      { ...chart, link: "a", symbol: "005930" },
      { id: "investors", link: "a", kind: "investors" },
    ],
  });

  await page.goto("/");
  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-unit", "eok");
  await expect(win).toHaveAttribute("data-preset", "auto");
  await expect(win).toHaveAttribute("data-period", "d20");

  await win.locator('[data-investor-unit="shares"]').click();
  await win.locator('[data-investor-preset="major"]').click();
  await win.locator('[data-investor-period="d60"]').click();

  await pollSaved(() => {
    const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "investors");
    return saved?.kind === "investors" ? saved.view : undefined;
  }).toEqual({ unit: "shares", preset: "major", period: "d60" });

  await page.reload();
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-unit", "shares");
  await expect(win).toHaveAttribute("data-preset", "major");
  await expect(win).toHaveAttribute("data-period", "d60");

  await win.locator('[data-investor-unit="eok"]').click();
  await win.locator('[data-investor-preset="auto"]').click();
  await win.locator('[data-investor-period="d20"]').click();

  await pollSaved(() => {
    const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "investors");
    return saved?.kind === "investors" ? ("view" in saved ? saved.view : null) : undefined;
  }).toBeNull();
});

test("창 폭 340·640·980에서 자동 프리셋 열 수가 5·10·16으로 전환된다", async ({ page, scenario }) => {
  registerInvestorDays(scenario);
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");

  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", revision: ui.revision + 1 });

  await page.setViewportSize({ width: 1440, height: 900 });

  const seed = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...seed,
    revision: seed.revision + 1,
    windows: [
      { ...chart, link: "a", symbol: "005930" },
      { id: "investors", link: "a", kind: "investors" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [chart.id]: { x: 0, y: 0, w: 0.25, h: 0.5 },
          investors: { x: 0.05, y: 0.05, w: 0.5, h: 0.7 },
        },
        order: [chart.id, "investors"],
      },
    },
  });
  await page.goto("/");
  const canvasWidth = await page
    .locator('section[data-canvas-window="investors"]')
    .evaluate((el) => el.parentElement!.clientWidth);

  for (const [targetWidth, expectedCols] of [
    [340, "5"],
    [640, "10"],
    [980, "16"],
  ] as const) {
    const cur = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    scenario.documents.saveLayout({
      ...cur,
      revision: cur.revision + 1,
      windows: [
        { ...chart, link: "a", symbol: "005930" },
        { id: "investors", link: "a", kind: "investors" },
      ],
      placement: {
        v: 1,
        dock: null,
        canvas: {
          rects: {
            [chart.id]: { x: 0, y: 0, w: 0.25, h: 0.5 },
            investors: { x: 0.02, y: 0.05, w: targetWidth / canvasWidth, h: 0.7 },
          },
          order: [chart.id, "investors"],
        },
      },
    });
    await page.reload();
    const frame = page.locator('section[data-canvas-window="investors"]');
    const table = page.getByTestId("investors-table");
    await expect(table).toBeVisible();
    const box = await frame.boundingBox();
    expect(Math.abs((box?.width ?? 0) - targetWidth)).toBeLessThanOrEqual(2);
    await expect(table).toHaveAttribute("data-col-count", expectedCols);
    await expect(table.locator('[role="columnheader"]')).toHaveCount(Number(expectedCols));
  }
});

test("단위 전환(억·백만·주), 누적 요약 바 합계, 바닥 스크롤 이전 90일 페이징이 동작한다", async ({ page, scenario }) => {
  const requests: Array<{ symbol: string; from: string; to: string; unit: string }> = [];
  registerInvestorDays(scenario, requests);

  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      { ...chart, link: "a", symbol: "005930" },
      { id: "investors", link: "a", kind: "investors" },
    ],
  });

  await page.goto("/");
  const win = page.getByTestId("investors-window");
  const summary = win.getByTestId("investors-summary");
  await expect(win.getByTestId("investors-table")).toBeVisible();

  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.unit).toBe("amount");
  expect(requests[0]?.to).toBe("2026-11-09");

  await expect(summary.locator('[data-summary-actor="foreign"]')).toHaveAttribute("data-summary-total", "6000");
  await expect(summary.locator('[data-summary-actor="foreign"]')).toContainText("+60억");

  await win.locator('[data-investor-unit="million"]').click();
  await expect(summary.locator('[data-summary-actor="foreign"]')).toContainText("+6,000백만");
  expect(requests).toHaveLength(1);

  await win.locator('[data-investor-period="d5"]').click();
  await expect(summary.locator('[data-summary-actor="foreign"]')).toHaveAttribute("data-summary-total", "1500");
  await expect(summary.locator('[data-summary-actor="foreign"]')).toContainText("+1,500백만");

  const scroller = win.getByTestId("investors-scroller");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });

  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]?.unit).toBe("amount");
  expect(requests[1]!.to < requests[0]!.from).toBe(true);

  await win.locator('[data-investor-unit="shares"]').click();
  await expect.poll(() => requests.filter((r) => r.unit === "shares").length).toBe(1);
  await expect(summary.locator('[data-summary-actor="foreign"]')).toContainText("+15,000주");
});

test("투자자 이력 끝과 빈 종목은 공급원 이름 없이 MM/DD부터 있습니다와 통일된 빈 상태를 보인다", async ({ page, scenario }) => {
  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/investor-days$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      const unitParam = url.searchParams.get("unit") === "shares" ? "shares" : "amount";
      if (symbol === "000660") {
        const emptyBody: InvestorDayHistory = {
          unit: unitParam,
          symbol,
          from,
          to,
          coverage: { kind: "no_readable_dates" },
          days: [],
          source: "kiwoom",
          skippedDays: [],
          undatedRows: [],
        };
        return { body: emptyBody };
      }
      const body: InvestorDayHistory = {
        unit: unitParam,
        symbol,
        from,
        to,
        coverage: { kind: "kiwoom_starts_later", firstDay: "2026-06-15" },
        days: buildTradingDays("2026-11-02", to, unitParam),
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );

  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      { ...chart, link: "a", symbol: "005930" },
      { id: "investors", link: "a", kind: "investors" },
    ],
  });

  await page.goto("/");
  const win = page.getByTestId("investors-window");
  await expect(win.getByTestId("investors-footer")).toHaveText("06/15부터 있습니다");
  await expect(win).not.toContainText("키움");

  await selectSymbol(page, "000660");
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(win.getByTestId("investors-empty")).toContainText("이 종목은 자료가 없습니다");
  await expect(win).not.toContainText("키움");
});
