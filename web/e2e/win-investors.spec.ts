import type { Locator, Page } from "@playwright/test";
import type { InvestorDay } from "../src/api/generated/InvestorDay";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { InvestorUnit } from "../src/api/generated/InvestorUnit";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, SEARCH_BUTTON_TITLE, test, type Scenario, saveLayout } from "./harness";
import { ALL_DENSITIES, applyDensity } from "./window-probes";

test.use({ clockStart: "20261109103000" });

const choose = (win: Locator, group: string, name: string) => win.page().getByRole("radiogroup", { name: group }).getByRole("radio", { name, exact: true }).click();
const chooseUnit = async (page: Page, name: string) => {
  await page.getByTestId("investors-settings-button").click();
  await page.getByTestId("investors-settings").getByRole("button", { name, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("investors-settings")).toHaveCount(0);
};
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

test("명령 팔레트에서 투자자로 일별 투자자 창을 열고 연동 그룹 A 차트 종목을 따른다", async ({ page, scenario }) => {
  registerInvestorDays(scenario);
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: base.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a", symbol: "005930" } : w)),
  });

  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const { dialog } = await openCommand(page, "> 투자자");
  await dialog.getByRole("option", { name: /일별 투자자 창 더하기/ }).click();

  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-symbol", "005930");
  await expect(win.getByTestId("market-symbol-name")).toHaveCount(0);
  await expect(win.getByTestId("investors-table")).toBeVisible();

  await selectSymbol(page, "000660");
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(win.getByTestId("market-symbol-name")).toHaveCount(0);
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

  await page.goto("/chart");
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

  await page.goto("/chart");
  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-unit", "eok");
  await expect(win).toHaveAttribute("data-party", "all");
  await expect(win).toHaveAttribute("data-period", "d20");
  await expect(win.getByTestId("investors-graph")).toHaveCount(0);

  await chooseUnit(page, "주");
  await choose(win, "투자자", "외국인");
  await choose(win, "기간", "60일");
  await win.getByTestId("investors-graph-toggle").click();

  await saveLayout(page);
  await pollSaved(() => {
    const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "investors");
    return saved?.kind === "investors" ? saved.view : undefined;
  }).toEqual({ unit: "shares", period: "d60", party: "foreign", graph: true });

  await page.reload();
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-unit", "shares");
  await expect(win).toHaveAttribute("data-party", "foreign");
  await expect(win).toHaveAttribute("data-period", "d60");
  await expect(win.getByTestId("investors-graph")).toBeVisible();

  await chooseUnit(page, "억");
  await choose(win, "투자자", "모두");
  await choose(win, "기간", "20일");
  await win.getByTestId("investors-graph-toggle").click();

  await saveLayout(page);
  await pollSaved(() => {
    const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "investors");
    return saved?.kind === "investors" ? ("view" in saved ? saved.view : null) : undefined;
  }).toBeNull();
});

test("창 폭이 넓어지면 종가 열이 더해지고 그보다 넓어도 열은 늘지 않는다", async ({ page, scenario }) => {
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
  await page.goto("/chart");
  const canvasWidth = await page
    .locator('section[data-canvas-window="investors"]')
    .evaluate((el) => el.parentElement!.clientWidth);

  for (const [targetWidth, expectedCols] of [
    [340, "5"],
    [640, "6"],
    [980, "6"],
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

test("단위 전환(억·백만·주), 기간 합계 줄, 바닥 스크롤 이전 90일 페이징이 동작한다", async ({ page, scenario }) => {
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

  await page.goto("/chart");
  const win = page.getByTestId("investors-window");
  const summary = win.getByTestId("investors-summary");
  const foreignTotal = summary.locator('[data-col="foreign"] b');
  await expect(win.getByTestId("investors-table")).toBeVisible();

  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.unit).toBe("amount");
  expect(requests[0]?.to).toBe("2026-11-09");

  await expect(foreignTotal).toHaveText("+60.0억");

  await chooseUnit(page, "백만");
  await expect(foreignTotal).toHaveText("+6,000");
  expect(requests).toHaveLength(1);

  await choose(win, "기간", "5일");
  await expect(summary).toHaveAttribute("data-days", "5");
  await expect(foreignTotal).toHaveText("+1,500");

  const scroller = win.getByTestId("investors-scroller");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });

  const [frameColor, headColor] = await Promise.all([
    win.evaluate((el) => getComputedStyle(el.closest(".dock-group, .window-frame")!).backgroundColor),
    scroller.locator(".inv-top").evaluate((el) => getComputedStyle(el).backgroundColor),
  ]);
  expect(headColor).toBe(frameColor);

  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]?.unit).toBe("amount");
  expect(requests[1]!.to < requests[0]!.from).toBe(true);

  await chooseUnit(page, "주");
  await expect.poll(() => requests.filter((r) => r.unit === "shares").length).toBe(1);
  await expect(foreignTotal).toHaveText("+15,000");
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

  await page.goto("/chart");
  const win = page.getByTestId("investors-window");
  await expect(win.getByTestId("investors-footer")).toHaveText("06/15부터 있습니다");
  await expect(win).not.toContainText("키움");

  await selectSymbol(page, "000660");
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(win.getByTestId("investors-empty")).toContainText("이 종목은 자료가 없습니다");
  await expect(win).not.toContainText("키움");
});

async function openInvestorsAt(page: Page, scenario: Scenario, targetWidth: number, link: "a" | null = "a") {
  registerInvestorDays(scenario);
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", revision: ui.revision + 1 });
  await page.setViewportSize({ width: 1440, height: 900 });
  const place = (width: number) => ({
    ...base,
    revision: base.revision + 1,
    windows: [
      { ...chart, link: "a" as const, symbol: "005930" },
      { id: "investors", link, kind: "investors" as const },
    ],
    placement: {
      v: 1 as const,
      dock: null,
      canvas: {
        rects: {
          [chart.id]: { x: 0, y: 0, w: 0.25, h: 0.5 },
          investors: { x: 0.02, y: 0.05, w: width, h: 0.7 },
        },
        order: [chart.id, "investors"],
      },
    },
  });
  scenario.documents.saveLayout(place(0.5));
  await page.goto("/chart");
  const canvasWidth = await page.locator('section[data-canvas-window="investors"]').evaluate((el) => el.parentElement!.clientWidth);
  scenario.documents.saveLayout({ ...place(targetWidth / canvasWidth), revision: base.revision + 2 });
  await page.reload();
  await expect(page.getByTestId("investors-table")).toBeVisible();
  const box = await page.locator('section[data-canvas-window="investors"]').boundingBox();
  expect(Math.abs((box?.width ?? 0) - targetWidth)).toBeLessThanOrEqual(2);
}

test("그래프는 켤 때만 보이고, 그래프를 끌면 고른 날의 합계로 바뀌었다가 Esc로 돌아온다", async ({ page, scenario }) => {
  await openInvestorsAt(page, scenario, 480);
  const win = page.getByTestId("investors-window");
  await expect(win.getByTestId("investors-summary")).toBeVisible();
  await win.getByTestId("investors-graph-toggle").click();
  const graph = win.getByTestId("investors-graph");
  await expect(graph).toBeVisible();
  await expect(win.getByTestId("investors-summary")).toHaveCount(0);
  await expect(graph.locator("[data-line-end] b")).toHaveText(["−40.0억", "+60.0억", "−20.0억"]);

  const box = (await graph.boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + 80);
  await expect(graph.getByTestId("investors-graph-aim")).toBeVisible();
  await expect(win.locator('[data-testid="investors-row"][data-aimed]')).toHaveCount(1);
  await page.mouse.move(box.x + 100, box.y - 40);
  await expect(graph.getByTestId("investors-graph-aim")).toHaveCount(0);
  await page.mouse.move(box.x + 100, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 80, { steps: 4 });
  await page.mouse.up();
  await expect(win.getByTestId("investors-clear")).toBeVisible();
  const picked = await win.locator('[data-testid="investors-row"][data-picked="in"]').count();
  expect(picked).toBeGreaterThan(1);
  await expect(win.getByTestId("investors-info")).toContainText(`${picked}일`);
  await expect(graph.locator('[data-line-end="foreign"] b')).toHaveText(`+${(picked * 3).toFixed(1)}억`);
  await page.keyboard.press("Escape");
  await expect(win.getByTestId("investors-clear")).toHaveCount(0);
  await page.mouse.move(box.x + 100, box.y - 40);
  await expect(graph.locator('[data-line-end="foreign"] b')).toHaveText("+60.0억");
});

test("외국인을 고르면 산 금액과 판 금액, 평균가와 보유율을 보인다", async ({ page, scenario }) => {
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/investor-sides",
    () => ({
      body: {
        symbol: "005930",
        days: [
          { day: "2026-11-05", individual: null, foreign: { boughtWon: 6_000_000_000, boughtShares: 100_000, soldWon: 5_000_000_000, soldShares: 80_000 }, foreignWeightBp: 4_500 },
          { day: "2026-11-06", individual: null, foreign: { boughtWon: 6_000_000_000, boughtShares: 100_000, soldWon: 5_000_000_000, soldShares: 80_000 }, foreignWeightBp: 4_550 },
        ],
      },
    }),
  );
  await openInvestorsAt(page, scenario, 480);
  const win = page.getByTestId("investors-window");
  await choose(win, "투자자", "외국인");
  const row = win.locator('[data-testid="investors-row"][data-day="2026-11-06"]');
  await expect(row.locator('[data-col="bought"]')).toHaveText("60.0억");
  await expect(row.locator('[data-col="sold"]')).toHaveText("50.0억");
  await expect(win.locator('[data-testid="investors-row"][data-day="2026-11-09"] [data-col="bought"]')).toHaveText("—");
  await expect(win.locator("[data-figure=bought-average]")).toContainText("60,000");
  await expect(win.locator("[data-figure=sold-average]")).toContainText("62,500");
  await expect(win.locator("[data-figure=foreign-weight]")).toContainText("45.50%");
});

test("일별 투자자 창 머리의 종목 이름은 굵기 600이고 고른 보기 항목은 본문색이다", async ({ page, scenario }) => {
  await openInvestorsAt(page, scenario, 640, null);
  const win = page.getByTestId("investors-window");
  const look = await win.evaluate((root) => {
    const name = root.closest("[data-canvas-window]")!.querySelector("[data-testid=window-head-symbol]")!;
    const selected = root.querySelector('.win-toolbar .ui-seg[data-variant=plain] .ui-seg-item[aria-checked=true], .win-toolbar .ui-seg[data-variant=plain] .ui-seg-item[aria-pressed=true]');
    const probe = document.createElement("span");
    probe.style.color = "var(--text)";
    root.appendChild(probe);
    const text = getComputedStyle(probe).color;
    probe.remove();
    return {
      nameWeight: getComputedStyle(name).fontWeight,
      selectedColor: selected ? getComputedStyle(selected).color : null,
      selectedWeight: selected ? getComputedStyle(selected).fontWeight : null,
      text,
    };
  });
  const note = JSON.stringify(look);
  expect(look.nameWeight, note).toBe("600");
  expect(look.selectedColor, note).toBe(look.text);
  expect(look.selectedWeight, note).toBe("600");
});

test("일별 투자자의 줄과 단추는 최소 폭과 모든 밀도에서 겹치거나 잘리지 않고 왼쪽 여백은 12px이다", async ({ page, scenario }) => {
  await openInvestorsAt(page, scenario, 300, null);
  const win = page.getByTestId("investors-window");
  const frame = page.locator('section[data-canvas-window="investors"]');
  const measure = () => win.evaluate((root) => {
    const rootBox = root.getBoundingClientRect();
    const rows = [...root.querySelectorAll<HTMLElement>(".win-toolbar")].map((toolbar) => toolbar.getBoundingClientRect());
    const items = [...root.querySelectorAll<HTMLElement>("[data-testid=market-symbol-name], .win-toolbar .ui-seg")].map((element) => ({ name: element.getAttribute("aria-label") ?? "종목", box: element.getBoundingClientRect() }));
    const buttons = [...root.querySelectorAll<HTMLElement>(".win-toolbar .ui-seg-item")].map((element) => element.getBoundingClientRect());
    const overlaps: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i]!.box;
        const b = items[j]!.box;
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${items[i]!.name}/${items[j]!.name}`);
      }
    }
    const outside = items.filter((item) => item.box.left < rootBox.left - 0.5 || item.box.right > rootBox.right + 0.5 || item.box.width === 0).map((item) => item.name);
    const firstCell = root.querySelector<HTMLElement>(".inv-th > .inv-cell")!;
    const firstDataCell = root.querySelector<HTMLElement>("[data-testid=investors-row] > .inv-cell")!;
    const clipped = [...root.querySelectorAll<HTMLElement>(".inv-sum > .inv-cell, .inv-info")].filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent);
    return {
      toolbarHeights: rows.map((row) => Math.round(row.height)),
      overlaps,
      outside,
      buttonsOutside: buttons.some((box) => box.left < rootBox.left - 0.5 || box.right > rootBox.right + 0.5),
      headLeft: Math.round(firstCell.getBoundingClientRect().left - rootBox.left + parseFloat(getComputedStyle(firstCell).paddingLeft)),
      dayLeft: Math.round(firstDataCell.getBoundingClientRect().left - rootBox.left),
      clipped,
    };
  });

  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    for (const width of [300, 440, 640]) {
      await frame.evaluate((element, value) => { element.style.width = `${value}px`; }, width);
      await expect.poll(async () => (await frame.boundingBox())!.width).toBeLessThanOrEqual(width + 1);
      const fit = await measure();
      const note = `${density} ${width}px ${JSON.stringify(fit)}`;
      expect(fit.toolbarHeights[0], note).toBe(32);
      expect(fit.toolbarHeights, note).toHaveLength(1);
      expect(fit.overlaps, note).toEqual([]);
      expect(fit.outside, note).toEqual([]);
      expect(fit.buttonsOutside, note).toBe(false);
      expect(fit.clipped, note).toEqual([]);
      if (density === "compact" || density === "normal") {
        expect(fit.headLeft, note).toBe(12);
        expect(fit.dayLeft, note).toBe(12);
      }
    }
  }
});

test("일별 투자자는 최소 폭 300px의 모든 밀도에서 개인·외국인·기관 세 열이 값이 잘리지 않은 채 창 안에 들어온다", async ({ page, scenario }) => {
  await openInvestorsAt(page, scenario, 300);
  const win = page.getByTestId("investors-window");
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    const fit = await win.evaluate((root) => {
      const rootBox = root.getBoundingClientRect();
      const scroller = root.querySelector<HTMLElement>("[data-testid=investors-scroller]")!;
      const rows = [root.querySelector(".inv-th")!, root.querySelector(".inv-sum")!, ...[...root.querySelectorAll("[data-testid=investors-row]")].slice(0, 3)];
      const cells = rows.flatMap((row) => ["individual", "foreign", "institution"].map((key) => row.querySelector<HTMLElement>(`[data-col=${key}]`)));
      const textOf = (cell: HTMLElement) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect();
      };
      return {
        missing: cells.filter((cell) => cell === null).length,
        outside: cells.filter((cell) => cell !== null && (textOf(cell).right > rootBox.right + 0.5 || textOf(cell).left < rootBox.left - 0.5)).map((cell) => cell!.textContent),
        clipped: cells.filter((cell) => cell !== null && cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell!.textContent),
        scrollsSideways: scroller.scrollWidth > scroller.clientWidth + 1,
      };
    });
    const note = `${density} ${JSON.stringify(fit)}`;
    expect(fit.missing, note).toBe(0);
    expect(fit.outside, note).toEqual([]);
    expect(fit.clipped, note).toEqual([]);
    expect(fit.scrollsSideways, note).toBe(false);
  }
});
