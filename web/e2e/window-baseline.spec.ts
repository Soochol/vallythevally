import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Screen } from "../src/api/generated/Screen";
import { WINDOW_KIND_LIST, type WindowKind } from "../src/layout/kinds";
import { serveRankings } from "./fixtures/ranking-data";
import { allResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { activateWindowById, canvasWindow, DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";
import { test as orderTest } from "./order-window";
import { chartReady, CLOCK, openTradingWorkspace, seedWatchlist, serveMarketData, useLook } from "./ui-audit-data";
import { CHART_WINDOW, DEFAULT_CLOCK, orderPrepare, SCENES, type Size, type WindowScene } from "./window-style-scenes";

const VIEWPORT = { width: 1600, height: 1000 };
const STAGE = { w: VIEWPORT.width - 122, h: VIEWPORT.height - 86 };
const PAD_X = 12;
const TOLERANCE = 0.5;
const CELL_ALIGNED_KINDS: readonly WindowKind[] = ["book", "order", "themes"];
const BODY_OPTIONAL_KINDS: ReadonlySet<WindowKind> = new Set(["news"]);
const DEFAULT_BOOK_WIDTH_SIZE: Size = { w: 300, h: 420 };

const BODY_SELECTORS: readonly string[] = [
  "tbody tr[data-code] > .rk-rank",
  "li[data-code] .symbol-mark",
  "tbody tr[data-code] .symbol-mark",
  "[data-testid=trade-row]",
  "[data-testid=program-row]",
  "[data-testid=investors-row]",
  "[data-testid=theme-row-319]",
  ".mw-lr",
  ".news-row",
  ".rk-row",
  "[data-testid=whale-table] tbody tr",
  ".br-tbl-row",
  ".pm-day-row",
  "[data-testid=similar-match-row]",
  ".chart-legend [data-ohlc]",
  ".tm-card",
  ".idx-legend",
  ".no-field-label",
];

const BASELINE_SCREEN: Screen = {
  id: "baseline-check",
  name: "기준선 시험",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }],
};

const EXTRA_SCENES: readonly WindowScene[] = [
  {
    name: "관심종목",
    kind: "watchlist",
    size: { w: 300, h: 520 },
    window: { id: "watchlist", link: "a", kind: "watchlist" },
    prepare: (_page, scenario) => {
      seedWatchlist(scenario);
      serveMarketData(scenario);
    },
    ready: async (page) => {
      await expect(page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").first()).toBeVisible();
    },
  },
  {
    name: "스크리너",
    kind: "screener",
    size: { w: 360, h: 520 },
    window: { id: "screener", link: "a", kind: "screener" },
    prepare: (_page, scenario) => {
      serveMarketData(scenario);
      scenario.documents.saveScreens({ screens: [BASELINE_SCREEN], revision: 1 });
      screenerScenario(scenario, { status: readyStatus(), result: allResult() });
    },
    ready: async (page) => {
      await expect(page.locator("aside[aria-label='스크리너'] tbody tr[data-code]").first()).toBeVisible();
    },
  },
  {
    name: "순위",
    kind: "ranking",
    size: { w: 380, h: 520 },
    window: {
      id: "ranking",
      link: "a",
      kind: "ranking",
      ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false },
    },
    prepare: (_page, scenario) => {
      serveMarketData(scenario);
      serveRankings(scenario);
    },
    ready: async (page) => {
      const ranking = page.getByTestId("ranking-window");
      await expect(ranking).toBeVisible();
      await expect(ranking.locator(".rk-row").first()).toBeVisible();
    },
  },
  {
    name: "뉴스",
    kind: "news",
    size: { w: 380, h: 520 },
    window: { id: "news", link: "a", kind: "news" },
    prepare: (_page, scenario) => serveMarketData(scenario),
    ready: async (page) => {
      await expect(page.locator(".news-window [data-testid='news-toolbar']")).toBeVisible();
    },
  },
  {
    name: "일반주문",
    kind: "normal_order",
    size: { w: 360, h: 640 },
    window: { id: "normal_order", link: "a", kind: "normal_order" },
    prepare: orderPrepare,
    ready: async (page) => {
      const normalOrder = page.getByTestId("normal-order-window");
      await expect(normalOrder).toBeVisible();
      await expect(normalOrder.locator(".no-field-label").first()).toBeVisible();
    },
  },
];

function collectRepresentativeScenes(): readonly WindowScene[] {
  const picked = new Map<WindowKind, WindowScene>();
  for (const scene of SCENES) {
    if (scene.kind === "brokers" && scene.name !== "거래원 기본") continue;
    if (!picked.has(scene.kind)) picked.set(scene.kind, scene);
  }
  for (const scene of EXTRA_SCENES) {
    picked.set(scene.kind, scene);
  }
  return [...picked.values()];
}

const ALL_SCENES = collectRepresentativeScenes();

interface RowReport {
  readonly label: string;
  readonly lead: number | null;
}

interface ColHeadWeightViolation {
  readonly label: string;
  readonly weight: string;
}

interface BaselineReport {
  readonly innerLeft: number;
  readonly titleLeft: number | null;
  readonly linkDotLeft: number | null;
  readonly linkDotRight: number | null;
  readonly toolbars: readonly RowReport[];
  readonly summaries: readonly RowReport[];
  readonly colheads: readonly RowReport[];
  readonly colheadWeightViolations: readonly ColHeadWeightViolation[];
  readonly body: { readonly selector: string; readonly lead: number | null } | null;
}

interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const clockMs = (clock: string): number =>
  Date.parse(`${clock.slice(0, 4)}-${clock.slice(4, 6)}-${clock.slice(6, 8)}T${clock.slice(8, 10)}:${clock.slice(10, 12)}:${clock.slice(12, 14)}+09:00`);

const round1 = (value: number): number => Math.round(value * 10) / 10;

function placeOnCanvas(scenario: Scenario, windows: LayoutWindow[], target: string, size: Size): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const rects: Record<string, { x: number; y: number; w: number; h: number }> = {};
  for (const window of windows) {
    rects[window.id] = window.id === target
      ? { x: 0, y: 0, w: size.w / STAGE.w, h: size.h / STAGE.h }
      : { x: 0.62, y: 0.02, w: 0.36, h: 0.4 };
  }
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) } },
    revision: layout.revision + 1,
  });
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, placementMode: "canvas", revision: state.revision + 1 });
}

async function openScene(page: Page, scenario: Scenario, scene: WindowScene, size: Size): Promise<Locator> {
  await useLook(page, "editorial-light", "compact");
  await page.clock.setFixedTime(clockMs(scene.clockStart ?? DEFAULT_CLOCK));
  await scene.prepare(page, scenario);
  const windows = scene.window.id === CHART_WINDOW.id ? [CHART_WINDOW] : [CHART_WINDOW, scene.window];
  placeOnCanvas(scenario, windows, scene.window.id, size);
  await page.goto("/chart");
  await expect(page.locator("[data-canvas-window]").first()).toBeVisible();
  await scene.ready(page, scenario);
  const frame = canvasWindow(page, scene.window.id);
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none !important;transition:none !important}" });
  await activateWindowById(page, scene.window.id);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.mouse.move(VIEWPORT.width - 4, VIEWPORT.height - 4);
  return frame;
}

const measureBaseline = (frame: Locator, cellAligned: boolean, bodySelectors: readonly string[]): Promise<BaselineReport> =>
  frame.evaluate((root, { cellAligned: useCell, bodySelectors: selectors }): BaselineReport => {
    const surface = root.querySelector(".window-surface") ?? root;
    const innerLeft = surface.getBoundingClientRect().left;
    const r1 = (value: number): number => Math.round(value * 10) / 10;
    const shown = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
    };
    const labelOf = (el: Element): string =>
      `${el.tagName.toLowerCase()}.${String(el.className).split(" ").filter(Boolean).slice(0, 3).join(".")}`;
    const replaced = new Set(["svg", "img", "input", "canvas", "select", "textarea"]);
    const tableParts = new Set(["TH", "TD", "TR", "THEAD", "TBODY", "TABLE"]);
    const transparent = (color: string): boolean => color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color);

    const visibleLeft = (el: Element, container: Element): number => {
      let left = el.getBoundingClientRect().left;
      for (let parent = el.parentElement; parent !== null && parent !== container; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowX !== "visible") left = Math.max(left, parent.getBoundingClientRect().left);
      }
      return left;
    };

    const firstGlyphLeft = (node: Node, container: Element): number | null => {
      if (node instanceof Text) {
        if (node.data.trim() === "") return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        const box = container.getBoundingClientRect();
        return rect.width > 0 && rect.left >= box.left - 0.5 && rect.left < box.right ? rect.left : null;
      }
      if (!(node instanceof Element) || getComputedStyle(node).display === "none") return null;
      if (replaced.has(node.tagName.toLowerCase())) return shown(node) ? visibleLeft(node, container) : null;
      if (node !== container && !tableParts.has(node.tagName) && shown(node) && !transparent(getComputedStyle(node).backgroundColor)) {
        return node.getBoundingClientRect().left;
      }
      for (const child of node.childNodes) {
        const found = firstGlyphLeft(child, container);
        if (found !== null) return found;
      }
      return null;
    };

    const firstCellLeft = (row: Element): number | null => {
      const cells = row.matches("thead") ? [...row.querySelectorAll("th")] : [...row.children];
      const cell = cells.find((candidate) => candidate.getBoundingClientRect().width > 0);
      return cell ? cell.getBoundingClientRect().left : null;
    };

    const nonContinuation = (selector: string): Element[] => {
      const visible = [...root.querySelectorAll(selector)].filter(shown);
      const seen: Element[] = [];
      const kept: Element[] = [];
      for (const row of visible) {
        const rect = row.getBoundingClientRect();
        const continuation = seen.some((earlier) => {
          const prev = earlier.getBoundingClientRect();
          return Math.abs(prev.top - rect.top) < 0.5 && prev.right <= rect.left + 1;
        });
        seen.push(row);
        if (!continuation) kept.push(row);
      }
      return kept;
    };

    const head = root.querySelector(".window-head") ?? root;
    const titleEl = [...head.querySelectorAll<HTMLElement>(".window-title, .window-symbol, [data-head-slot=title] > *")].find(shown) ?? null;
    const titleRect = titleEl ? titleEl.getBoundingClientRect() : null;
    const linkDotEl = head.querySelector<HTMLElement>(".link-dot");
    const linkDotRect = linkDotEl && shown(linkDotEl) ? linkDotEl.getBoundingClientRect() : null;

    const toolbars: RowReport[] = nonContinuation(".dock-window-host .win-toolbar, .dock-window-host .mw-head").map((row) => {
      const lead = firstGlyphLeft(row, row);
      return { label: labelOf(row), lead: lead === null ? null : r1(lead - innerLeft) };
    });

    const summaries: RowReport[] = nonContinuation(".win-summary").map((row) => {
      const lead = firstGlyphLeft(row, row);
      return { label: labelOf(row), lead: lead === null ? null : r1(lead - innerLeft) };
    });

    const colheadRows = [...root.querySelectorAll(".ui-colhead")].filter(shown);
    const colheads: RowReport[] = [];
    const colheadWeightViolations: ColHeadWeightViolation[] = [];

    for (const row of colheadRows) {
      const rect = row.getBoundingClientRect();
      const continuation = colheadRows.some((earlier) => {
        if (earlier === row) return false;
        const prev = earlier.getBoundingClientRect();
        return Math.abs(prev.top - rect.top) < 0.5 && prev.right <= rect.left + 1;
      });
      if (!continuation) {
        const lead = useCell ? firstCellLeft(row) : firstGlyphLeft(row, row);
        colheads.push({ label: labelOf(row), lead: lead === null ? null : r1(lead - innerLeft) });
      }
      for (const cell of row.querySelectorAll("[role=columnheader], :scope > span, th")) {
        if (!shown(cell)) continue;
        if ((cell.textContent ?? "").trim() === "") continue;
        const sort = cell.getAttribute("aria-sort");
        if (sort !== null && sort !== "none") continue;
        const sortButton = cell.querySelector<HTMLElement>(".ui-colhead-sort");
        const target = sortButton && shown(sortButton) ? sortButton : cell;
        const weight = getComputedStyle(target).fontWeight;
        if (weight !== "400") {
          colheadWeightViolations.push({
            label: `${labelOf(target)} "${(target.textContent ?? "").trim().slice(0, 12)}"`,
            weight,
          });
        }
      }
    }

    let body: { readonly selector: string; readonly lead: number | null } | null = null;
    for (const selector of selectors) {
      const match = [...root.querySelectorAll(selector)].find(shown);
      if (!match) continue;
      const rawLead = match.matches(".symbol-mark, .win-card")
        ? match.getBoundingClientRect().left
        : match.matches(".rk-rank")
          ? match.getBoundingClientRect().left + parseFloat(getComputedStyle(match).paddingLeft)
          : useCell
            ? firstCellLeft(match)
            : firstGlyphLeft(match, match);
      body = { selector, lead: rawLead === null ? null : r1(rawLead - innerLeft) };
      break;
    }

    return {
      innerLeft: r1(innerLeft),
      titleLeft: titleRect ? r1(titleRect.left) : null,
      linkDotLeft: linkDotRect ? r1(linkDotRect.left) : null,
      linkDotRight: linkDotRect ? r1(linkDotRect.right) : null,
      toolbars,
      summaries,
      colheads,
      colheadWeightViolations,
      body,
    };
  }, { cellAligned, bodySelectors });

async function readBox(locator: Locator, label: string): Promise<RectBox> {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`화면에 없는 요소: ${label}`);
  return {
    left: round1(box.x),
    top: round1(box.y),
    right: round1(box.x + box.width),
    bottom: round1(box.y + box.height),
  };
}

const expectLead = (lead: number | null, label: string) => {
  expect.soft(lead, `${label} 왼쪽 기준선 존재`).not.toBeNull();
  if (lead !== null) {
    expect.soft(Math.abs(lead - PAD_X), `${label}: 잰 값 ${lead}px, 기대 ${PAD_X}px`).toBeLessThanOrEqual(TOLERANCE);
  }
};

test("18종 창이 빠짐없이 중복 없이 기준선 목록에 들어 있다", () => {
  const kinds = ALL_SCENES.map((scene) => scene.kind);
  expect(new Set(kinds).size).toBe(kinds.length);
  expect([...kinds].sort()).toEqual([...WINDOW_KIND_LIST].sort());
});

for (const scene of ALL_SCENES) {
  const run = scene.kind === "order" || scene.kind === "normal_order" ? orderTest : test;
  run.describe(`기준선 ${scene.kind}`, () => {
    run.use({ viewport: VIEWPORT, clockStart: scene.clockStart ?? DEFAULT_CLOCK });
    run(`${scene.name}: 왼쪽 기준선 12px·연동 글자 뒤 창 이름·열 머리 400`, async ({ page, scenario }) => {
      const size = scene.kind === "book" ? DEFAULT_BOOK_WIDTH_SIZE : scene.size;
      const frame = await openScene(page, scenario, scene, size);
      const report = await measureBaseline(frame, CELL_ALIGNED_KINDS.includes(scene.kind), BODY_SELECTORS);
      console.log(`baseline[${scene.kind}]: ${JSON.stringify(report)}`);

      expect.soft(report.linkDotLeft, "연동 글자 표시").not.toBeNull();
      expect.soft(report.titleLeft, "종목명·창 이름 표시").not.toBeNull();
      if (report.linkDotRight !== null && report.titleLeft !== null) {
        expect.soft(report.titleLeft, `창 이름(${report.titleLeft})은 연동 글자(${report.linkDotRight}) 뒤`).toBeGreaterThanOrEqual(report.linkDotRight - TOLERANCE);
      }

      for (const row of report.toolbars) expectLead(row.lead, `toolbar ${row.label}`);
      for (const row of report.summaries) expectLead(row.lead, `summary ${row.label}`);
      for (const row of report.colheads) expectLead(row.lead, `colhead ${row.label}`);
      expect.soft(report.colheadWeightViolations, `열 머리 400 위반: ${JSON.stringify(report.colheadWeightViolations)}`).toEqual([]);

      if (report.body !== null) {
        expectLead(report.body.lead, `body ${report.body.selector}`);
      } else if (!BODY_OPTIONAL_KINDS.has(scene.kind)) {
        expect.soft(report.body, `${scene.name} 본문 첫 줄 존재`).not.toBeNull();
      }
    });
  });
}

test.describe("1440x900 기본 배치", () => {
  test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

  test("1440×900 기본 배치에서 스크리너 새 조건식 단추와 10호가 합계 줄이 창 안에 있다", async ({ page, scenario }) => {
    await openTradingWorkspace(page, scenario, "editorial-light");

    const screenerFrame = canvasWindow(page, "screener");
    const newScreenButton = screenerFrame.getByRole("button", { name: "새 조건식" });
    await expect(newScreenButton).toBeVisible();
    const sb = await readBox(screenerFrame.locator(".window-surface"), "screener .window-surface");
    const btn = await readBox(newScreenButton, "새 조건식 단추");

    const bookFrame = canvasWindow(page, "book");
    const totals = bookFrame.getByTestId("book-totals");
    await expect(totals).toBeVisible();
    const bb = await readBox(bookFrame.locator(".window-surface"), "book .window-surface");
    const tb = await readBox(totals, "book-totals");

    const sides = await totals.locator(".mw-footer-side").evaluateAll((elements) =>
      elements
        .map((el) => ({ rect: el.getBoundingClientRect(), style: getComputedStyle(el) }))
        .filter(({ rect, style }) => rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none")
        .map(({ rect }) => ({
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
        })),
    );

    console.log(`clip-check: ${JSON.stringify({ sb, btn, bb, tb, sides })}`);

    expect.soft(btn.top, "새 조건식 top").toBeGreaterThanOrEqual(sb.top);
    expect.soft(btn.bottom, "새 조건식 bottom").toBeLessThanOrEqual(sb.bottom + TOLERANCE);
    expect.soft(btn.left, "새 조건식 left").toBeGreaterThanOrEqual(sb.left);
    expect.soft(btn.right, "새 조건식 right").toBeLessThanOrEqual(sb.right + TOLERANCE);

    expect.soft(tb.top, "book-totals top").toBeGreaterThanOrEqual(bb.top);
    expect.soft(tb.bottom, "book-totals bottom").toBeLessThanOrEqual(bb.bottom + TOLERANCE);
    expect.soft(tb.left, "book-totals left").toBeGreaterThanOrEqual(bb.left);
    expect.soft(tb.right, "book-totals right").toBeLessThanOrEqual(bb.right + TOLERANCE);

    expect.soft(sides.length, "mw-footer-side 표시 개수").toBeGreaterThan(0);
    for (const side of sides) {
      expect.soft(side.left - bb.left, `mw-footer-side 왼쪽 여백: ${side.left - bb.left}`).toBeGreaterThanOrEqual(PAD_X - TOLERANCE);
      expect.soft(bb.right - side.right, `mw-footer-side 오른쪽 여백: ${bb.right - side.right}`).toBeGreaterThanOrEqual(PAD_X - TOLERANCE);
    }
  });

  test("도킹 창 머리에서도 연동 글자가 12px에서 시작하고 창 제목이 그 뒤에 놓인다", async ({ page, scenario }) => {
    await useLook(page, "editorial-light", "compact");
    serveMarketData(scenario);
    seedWatchlist(scenario);
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [CHART_WINDOW, { id: "watchlist", link: "a", kind: "watchlist" }];
    scenario.documents.saveLayout({
      ...layout,
      windows,
      placement: {
        v: 1,
        dock: {
          root: {
            kind: "split",
            dir: "row",
            ratio: 0.7,
            first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
            second: { kind: "group", id: "g2", tabs: ["watchlist"], active: "watchlist" },
          },
          floats: [],
        },
        canvas: null,
      },
      revision: layout.revision + 1,
    });
    const state = scenario.documents.uiState();
    scenario.documents.saveUiState({ ...state, placementMode: "dock", revision: state.revision + 1 });

    await page.goto("/chart");
    await chartReady(page);

    const groups = await page.locator("[data-dock-group]").evaluateAll((elements) =>
      elements.map((group) => {
        const groupRect = group.getBoundingClientRect();
        const groupInnerLeft = groupRect.left + (group instanceof HTMLElement ? group.clientLeft : 0);
        const title = [...group.querySelectorAll<HTMLElement>(".tabbed-head-line .window-symbol, .tabbed-head-line .window-title, .tabbed-head-line [data-head-slot=title] > *")].find((element) => element.getBoundingClientRect().width > 0) ?? null;
        const linkDot = group.querySelector<HTMLElement>(".link-dot");
        const titleRect = title ? title.getBoundingClientRect() : null;
        const dotRect = linkDot ? linkDot.getBoundingClientRect() : null;
        const r1 = (value: number): number => Math.round(value * 10) / 10;
        return {
          id: group.getAttribute("data-dock-group"),
          lead: dotRect ? r1(dotRect.left - groupInnerLeft) : null,
          dotRight: dotRect ? r1(dotRect.right) : null,
          titleLeft: titleRect ? r1(titleRect.left) : null,
        };
      }),
    );

    console.log(`dock-tab-check: ${JSON.stringify(groups)}`);
    expect(groups.length).toBe(2);
    for (const group of groups) {
      expectLead(group.lead, `dock group ${group.id} .link-dot`);
      expect.soft(group.dotRight, `dock group ${group.id} .link-dot`).not.toBeNull();
      expect.soft(group.titleLeft, `dock group ${group.id} 제목`).not.toBeNull();
      if (group.dotRight !== null && group.titleLeft !== null) {
        expect.soft(group.titleLeft, `dock group ${group.id} 제목 >= .link-dot right`).toBeGreaterThanOrEqual(group.dotRight - TOLERANCE);
      }
    }
  });
});
