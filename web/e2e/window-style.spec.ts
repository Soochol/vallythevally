import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { minWindowSize } from "../src/layout/canvas/geometry";
import { titleWithoutKeys } from "../src/lib/hotkeys";
import { DENSITY_STORAGE_KEY, DENSITY_SCALE, type Density } from "../src/persist/density";
import { canvasWidthAt } from "./canvas-width";
import { BROKER_BROWSER_ARGS } from "./fixtures/broker-args";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";
import { test as orderTest } from "./order-window";
import { tokenColor } from "./window-probes";
import { CHART_WINDOW, SCENES, type Size, type WindowScene } from "./window-style-scenes";

const VIEWPORT = { width: 1600, height: 1300 };
const STAGE = { w: canvasWidthAt(VIEWPORT.width), h: VIEWPORT.height - 86 };
const THEMES = [{ name: "다크", key: "editorial-dark" }, { name: "화이트", key: "editorial-light" }] as const;
const DENSITIES: readonly Density[] = DENSITY_SCALE.map((spec) => spec.value);
const DEFAULT_DENSITY_FOR_STYLE: Density = "compact";
const PAD_X = 12;
const WIDE_PAD_X = 16;
const CONTEXT_HEAD_PAD_X = 18;
const CONTEXT_BODY_PAD_X = 5;
const WIDE_ACCOUNT_POPOVERS: ReadonlySet<string> = new Set(["미체결 주문", "보유종목", "내 체결"]);
const POSITION_TOLERANCE = 0.5;
const CLOCK = "20261109100000";

type RowKind = "toolbar" | "summary" | "colhead";
type Leading = "glyph" | "cell";

interface RowRule {
  readonly count: number;
  readonly height: number;
}

interface PopoverOpen {
  readonly hover?: string;
  readonly name: string;
  readonly open: string;
  readonly action?: "click" | "contextmenu" | "key";
  readonly key?: string;
  readonly capture?: string;
  readonly after?: readonly string[];
}

interface WindowStyle {
  readonly toolbar: RowRule;
  readonly summary: RowRule;
  readonly colhead: RowRule;
  readonly colheadLeading?: Leading;
  readonly quantityRow?: number;
  readonly pressed: number;
  readonly popovers: readonly PopoverOpen[];
  readonly panels?: readonly PopoverOpen[];
}

const ROW_SELECTOR: Record<RowKind, string> = {
  toolbar: ".dock-window-host .win-toolbar, .dock-window-host .mw-head",
  summary: ".win-summary",
  colhead: ".ui-colhead",
};

const SHARED_CLASS: Record<RowKind, string> = { toolbar: "win-toolbar", summary: "win-summary", colhead: "ui-colhead" };

const PRESSED_SELECTOR = [
  'button[aria-pressed="true"]:not([role="switch"])',
  'button[aria-checked="true"]:not([role="switch"])',
  'button[aria-selected="true"]',
  '[role="tab"][aria-selected="true"]',
  '[role="radio"][aria-checked="true"]',
  '[role="option"][aria-selected="true"]',
].join(", ");

const TOOLBAR_HEIGHT = 32;
const SUMMARY_HEIGHT = 28;
const COLHEAD_HEIGHT = 22;
const NONE: RowRule = { count: 0, height: 0 };
const rows = (count: number, height: number): RowRule => ({ count, height });

const LADDER_PROPOSAL = { toolbar: 32, summary: 28, quantityRow: 36, colhead: 22 } as const;

const SEARCH = '[title*="눌러서 종목 변경"]';
const search: PopoverOpen = { name: "종목 찾기", open: SEARCH };
const link: PopoverOpen = { name: "연동 그룹", open: ".link-dot" };

const STYLE: Record<string, WindowStyle> = {
  "차트": {
    toolbar: NONE, summary: NONE, colhead: NONE, pressed: 1,
    popovers: [
      search,
      link,
      { name: "과거 날짜", open: "[data-jump-cal-trigger]" },
      { name: "가격축 방식", open: '[role="combobox"][aria-label="가격축 방식"]' },
      { name: "오른쪽 메뉴", open: "[data-bar-count]", action: "contextmenu" },
    ],
    panels: [
      { name: "지표와 차트 설정", open: "[data-chart-panel-toggle]" },
      { name: "지표 단축키 창", open: "body", action: "key", key: "i" },
      { name: "이동평균 설정", open: '[aria-label="이동평균 설정 열기"]' },
    ],
  },
  "10호가": {
    toolbar: NONE, summary: NONE, colhead: NONE, pressed: 0,
    popovers: [{ name: "10호가 설정", open: "[data-testid=book-settings-button]" }],
  },
  "호가주문": {
    toolbar: NONE, summary: rows(1, 24), colhead: NONE, quantityRow: LADDER_PROPOSAL.quantityRow, pressed: 1,
    popovers: [
      search,
      { name: "호가주문 설정", open: "[data-testid=order-settings-button]" },
      { name: "주문 계좌", open: "[data-testid=account-label]" },
      { name: "계좌 자금", open: "[data-testid=summary-buyable]" },
      { name: "미체결 주문", open: "[data-testid=account-tab-open]" },
      { name: "보유종목", open: "[data-testid=account-tab-holdings]" },
      { name: "내 체결", open: "[data-testid=account-tab-fills]" },
      { name: "한쪽 주문 전체", open: "[data-testid=order-total-sell]" },
    ],
  },
  "체결": {
    toolbar: NONE, summary: rows(1, SUMMARY_HEIGHT), colhead: rows(1, COLHEAD_HEIGHT), pressed: 0,
    popovers: [link, { name: "체결 설정", open: "[data-testid=trades-settings-button]" }],
  },
  "프로그램 체결": {
    toolbar: NONE, summary: rows(1, SUMMARY_HEIGHT), colhead: rows(1, COLHEAD_HEIGHT), pressed: 0,
    popovers: [],
  },
  "고래 체결": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: NONE, colhead: rows(1, COLHEAD_HEIGHT), pressed: 1,
    popovers: [{ name: "고래 기준 금액", open: "[data-testid=whale-threshold]" }],
  },
  "거래원 입체": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: rows(1, SUMMARY_HEIGHT), colhead: NONE, pressed: 2,
    popovers: [],
  },
  "거래원 거래원": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: rows(1, SUMMARY_HEIGHT), colhead: rows(1, COLHEAD_HEIGHT), pressed: 1,
    popovers: [],
  },
  "거래원 기본": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: rows(1, SUMMARY_HEIGHT), colhead: rows(1, COLHEAD_HEIGHT), pressed: 1,
    popovers: [],
  },
  "거래원 이동": {
    toolbar: rows(2, TOOLBAR_HEIGHT), summary: rows(1, SUMMARY_HEIGHT), colhead: NONE, pressed: 4,
    popovers: [],
  },
  "장전": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: NONE, colhead: rows(1, COLHEAD_HEIGHT), pressed: 2,
    popovers: [{ name: "장전 도움말", open: "[data-testid=premarket-help-btn]" }],
  },
  "테마": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: rows(1, SUMMARY_HEIGHT), colhead: rows(1, COLHEAD_HEIGHT), colheadLeading: "cell", pressed: 1,
    popovers: [],
  },
  "호가 미니 그리드": {
    toolbar: NONE, summary: NONE, colhead: NONE, pressed: 0,
    popovers: [
      { name: "배열", open: "[data-testid=tape-array-btn]" },
      { name: "표시 설정", open: "[data-testid=tape-settings-btn]" },
      { name: "칸 거래소", open: '[aria-label^="1번 칸 거래소"]', hover: "[data-tape-cell='0']" },
    ],
  },
  "유사 패턴": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: NONE, colhead: NONE, pressed: 2,
    popovers: [
      { name: "패턴 저장", open: "[data-testid=similar-save-btn]" },
      { name: "저장된 패턴", open: "[data-testid=similar-library-trigger]" },
      { name: "단축키", open: "[data-testid=similar-help-btn]" },
    ],
  },
  "지수 당일": {
    toolbar: NONE, summary: NONE, colhead: NONE, pressed: 0,
    popovers: [{ name: "지수 당일 설정", open: '[aria-label="지수 당일 설정"]' }],
  },
  "일별 투자자": {
    toolbar: rows(1, TOOLBAR_HEIGHT), summary: NONE, colhead: rows(1, COLHEAD_HEIGHT), pressed: 3,
    popovers: [],
  },
};

interface RowSample {
  readonly continuation?: boolean;
  readonly shared?: boolean;
  readonly height: number;
  readonly glyphLeading: number | null;
  readonly cellLeading: number | null;
  readonly label: string;
}

interface PressedSample {
  readonly label: string;
  readonly borders: readonly string[];
  readonly boxShadow: string;
}

interface WindowSample {
  readonly rows: Record<RowKind, readonly RowSample[]>;
  readonly quantityRow: number | null;
  readonly pressed: readonly PressedSample[];
}

interface Collision {
  readonly kind: "겹침" | "창 밖" | "잘림";
  readonly row: string;
  readonly detail: string;
}

const clockMs = (clock: string): number =>
  Date.parse(`${clock.slice(0, 4)}-${clock.slice(4, 6)}-${clock.slice(6, 8)}T${clock.slice(8, 10)}:${clock.slice(10, 12)}:${clock.slice(12, 14)}+09:00`);

function placeOnCanvas(scenario: Scenario, windows: LayoutWindow[], target: string, size: Size): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const rects: Record<string, { x: number; y: number; w: number; h: number }> = {};
  for (const window of windows) {
    rects[window.id] = window.id === target ? { x: 0, y: 0, w: size.w / STAGE.w, h: size.h / STAGE.h } : { x: 0.62, y: 0.02, w: 0.36, h: 0.4 };
  }
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) } }, revision: layout.revision + 1 });
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, placementMode: "canvas", revision: state.revision + 1 });
}

async function openScene(page: Page, scenario: Scenario, scene: WindowScene, themeKey: string, size: Size): Promise<Locator> {
  await page.addInitScript(([theme, density]) => {
    localStorage.setItem("vally.theme", theme!);
    localStorage.setItem("vally.density", density!);
  }, [themeKey, DEFAULT_DENSITY_FOR_STYLE]);
  await page.clock.setFixedTime(clockMs(scene.clockStart ?? CLOCK));
  await scene.prepare(page, scenario);
  placeOnCanvas(scenario, scene.window.id === CHART_WINDOW.id ? [CHART_WINDOW] : [CHART_WINDOW, scene.window], scene.window.id, size);
  await page.goto("/chart");
  await expect(page.locator("[data-canvas-window]").first()).toBeVisible();
  await scene.ready(page, scenario);
  const frame = page.locator(`[data-canvas-window="${scene.window.id}"]`);
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none !important;transition:none !important}" });
  await activateWindowById(page, scene.window.id);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.mouse.move(VIEWPORT.width - 4, VIEWPORT.height - 4);
  return frame;
}

const sampleWindow = (frame: Locator, args: { rows: Record<RowKind, string>; shared: Record<RowKind, string>; pressed: string; quantity: string }): Promise<WindowSample> =>
  frame.evaluate((root, { rows: selectors, shared, pressed, quantity }): WindowSample => {
    const surface = root.querySelector(".window-surface") ?? root;
    const innerLeft = surface.getBoundingClientRect().left;
    const shown = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
    };
    const REPLACED = new Set(["svg", "img", "input", "canvas", "select", "textarea"]);
    const transparent = (color: string): boolean => color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color);
    const TABLE_PARTS = new Set(["TH", "TD", "TR", "THEAD", "TBODY", "TABLE"]);
    const firstGlyphLeft = (node: Node, row: Element): number | null => {
      if (node instanceof Text) {
        if (node.data.trim() === "") return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        return rect.width > 0 && rect.left >= rowRect.left - 0.5 && rect.left < rowRect.right ? rect.left : null;
      }
      if (!(node instanceof Element) || getComputedStyle(node).display === "none") return null;
      if (REPLACED.has(node.tagName.toLowerCase())) return shown(node) ? node.getBoundingClientRect().left : null;
      if (node !== row && !TABLE_PARTS.has(node.tagName) && shown(node) && !transparent(getComputedStyle(node).backgroundColor)) return node.getBoundingClientRect().left;
      for (const child of node.childNodes) {
        const found = firstGlyphLeft(child, row);
        if (found !== null) return found;
      }
      return null;
    };
    const firstCellLeft = (row: Element): number | null => {
      const cells = row.matches("thead") ? [...row.querySelectorAll("th")] : [...row.children];
      const cell = cells.find((candidate) => candidate.getBoundingClientRect().width > 0);
      return cell ? cell.getBoundingClientRect().left : null;
    };
    const sampleOf = (row: Element): RowSample => {
      const glyph = firstGlyphLeft(row, row);
      const cell = firstCellLeft(row);
      return {
        height: row.getBoundingClientRect().height,
        glyphLeading: glyph === null ? null : glyph - innerLeft,
        cellLeading: cell === null ? null : cell - innerLeft,
        label: `${row.tagName.toLowerCase()}.${String(row.className).split(" ").filter(Boolean).slice(0, 3).join(".")}`,
      };
    };
    const collect = (kind: RowKind): RowSample[] => {
      const selector = selectors[kind];
      const found: Element[] = [];
      return [...root.querySelectorAll(selector)].filter(shown).map((row) => {
        const rect = row.getBoundingClientRect();
        const continuation = found.some((earlier) => Math.abs(earlier.getBoundingClientRect().top - rect.top) < 0.5 && earlier.getBoundingClientRect().right <= rect.left + 1);
        found.push(row);
        return { ...sampleOf(row), continuation, shared: row.classList.contains(shared[kind]) };
      });
    };
    const pressedSamples = [...root.querySelectorAll(pressed)].filter(shown).map((el): PressedSample => {
      const style = getComputedStyle(el);
      return {
        label: `${el.tagName.toLowerCase()}.${String(el.className).split(" ").filter(Boolean).slice(0, 3).join(".")} "${(el.textContent ?? "").trim().slice(0, 12)}" ${el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.parentElement?.className ?? ""}`,
        borders: ["Top", "Right", "Bottom", "Left"].map((side) => `${style.getPropertyValue(`border-${side.toLowerCase()}-width`)} ${style.getPropertyValue(`border-${side.toLowerCase()}-style`)}`),
        boxShadow: style.boxShadow,
      };
    });
    const quantityEl = quantity === "" ? null : root.querySelector(quantity);
    return {
      rows: { toolbar: collect("toolbar"), summary: collect("summary"), colhead: collect("colhead") },
      quantityRow: quantityEl && shown(quantityEl) ? quantityEl.getBoundingClientRect().height : null,
      pressed: pressedSamples,
    };
  }, args);

const collisionsOf = (frame: Locator, selectors: Record<RowKind, string>): Promise<Collision[]> =>
  frame.evaluate((root, rowSelectors): Collision[] => {
    const surface = root.querySelector(".window-surface") ?? root;
    const bounds = surface.getBoundingClientRect();
    const found: Collision[] = [];
    const INTERACTIVE = 'button, input, select, textarea, a, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="combobox"]';
    const EPS = 0.5;
    const shown = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
    };
    const nameOf = (el: Element): string => `${el.tagName.toLowerCase()}.${String(el.className).split(" ").filter(Boolean).slice(0, 2).join(".")} "${(el.textContent ?? "").trim().slice(0, 10)}"`;
    interface Item { readonly rect: DOMRect; readonly name: string; readonly source: Element; readonly text: boolean }
    for (const [kind, selector] of Object.entries(rowSelectors)) {
      for (const row of [...root.querySelectorAll(selector)].filter(shown)) {
        const rowRect = row.getBoundingClientRect();
        const rowName = `${kind} ${nameOf(row)}`;
        const items: Item[] = [];
        const interactive = [...row.querySelectorAll(INTERACTIVE)].filter(shown).filter((el) => el.parentElement?.closest(INTERACTIVE) === null || !row.contains(el.parentElement?.closest(INTERACTIVE) ?? null));
        for (const el of interactive) items.push({ rect: el.getBoundingClientRect(), name: nameOf(el), source: el, text: false });
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node as Text;
          const parent = text.parentElement;
          if (!parent || text.data.trim() === "" || !shown(parent) || getComputedStyle(parent).display === "none") continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          const rect = range.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          items.push({ rect, name: `글자 "${text.data.trim().slice(0, 10)}"`, source: parent, text: true });
        }
        const standalone = items.filter((item) => !(item.text && item.source.closest(INTERACTIVE) !== null && interactive.includes(item.source.closest(INTERACTIVE)!)));
        for (const item of standalone) {
          if (item.rect.left < bounds.left - EPS || item.rect.right > bounds.right + EPS) found.push({ kind: "창 밖", row: rowName, detail: `${item.name} ${item.rect.left.toFixed(1)}~${item.rect.right.toFixed(1)} / 창 ${bounds.left.toFixed(1)}~${bounds.right.toFixed(1)}` });
          if (item.rect.top < rowRect.top - EPS || item.rect.bottom > rowRect.bottom + EPS) found.push({ kind: "창 밖", row: rowName, detail: `${item.name} 세로 ${item.rect.top.toFixed(1)}~${item.rect.bottom.toFixed(1)} / 줄 ${rowRect.top.toFixed(1)}~${rowRect.bottom.toFixed(1)}` });
        }
        for (const item of items) {
          let { left, right } = item.rect;
          for (let ancestor: Element | null = item.source; ancestor && row.contains(ancestor) || ancestor === row; ancestor = ancestor?.parentElement ?? null) {
            const style = getComputedStyle(ancestor);
            if (style.overflowX === "visible") { if (ancestor === row) break; continue; }
            const clip = ancestor.getBoundingClientRect();
            const clipped = right > clip.right + EPS || left < clip.left - EPS;
            if (clipped && style.textOverflow !== "ellipsis") found.push({ kind: "잘림", row: rowName, detail: `${item.name} ${left.toFixed(1)}~${right.toFixed(1)} / ${nameOf(ancestor)} ${clip.left.toFixed(1)}~${clip.right.toFixed(1)}` });
            if (style.textOverflow === "ellipsis") {
              left = Math.max(left, clip.left);
              right = Math.min(right, clip.right);
            }
            if (ancestor === row) break;
          }
        }
        for (let i = 0; i < standalone.length; i += 1) {
          for (let j = i + 1; j < standalone.length; j += 1) {
            const a = standalone[i]!;
            const b = standalone[j]!;
            if (a.source.contains(b.source) || b.source.contains(a.source)) continue;
            const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
            const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
            if (overlapX > EPS && overlapY > EPS) found.push({ kind: "겹침", row: rowName, detail: `${a.name} x ${b.name} (${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px)` });
          }
        }
      }
    }
    return found;
  }, selectors);

interface PopoverSample {
  readonly framed: boolean;
  readonly parts: string;
  readonly rootPadding: readonly number[];
  readonly headPadding: readonly number[];
  readonly bodyPadding: readonly number[];
  readonly footPadding: readonly number[] | null;
  readonly background: string;
}

const samplePopover = (layer: Locator): Promise<PopoverSample> =>
  layer.evaluate((root): PopoverSample => {
    const frame = [...root.children].find((child) => child.classList.contains("pop-frame")) ?? null;
    const paddingOf = (el: Element | null | undefined): number[] => {
      if (!el) return [];
      const style = getComputedStyle(el);
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(parseFloat);
    };
    const parts = frame ? [...frame.children].map((child) => child.classList[0] ?? child.tagName.toLowerCase()) : [];
    const head = frame?.querySelector(":scope > .pop-frame-head, :scope > .pop-frame-search");
    const body = frame?.querySelector(":scope > .pop-frame-body");
    const foot = frame?.querySelector(":scope > .pop-frame-foot");
    return {
      framed: frame !== null,
      parts: parts.join(" > "),
      rootPadding: paddingOf(root),
      headPadding: paddingOf(head),
      bodyPadding: paddingOf(body),
      footPadding: foot ? paddingOf(foot) : null,
      background: getComputedStyle(root).backgroundColor,
    };
  });

const CHART_SETTINGS_PANEL = ':is([role="dialog"][aria-label="지표와 차트 설정"], [data-legend-pop])';

interface PanelSample {
  readonly background: string;
  readonly inTopLayer: boolean;
  readonly insideViewport: boolean;
  readonly leftPads: readonly number[];
}

const samplePanel = (panel: Locator): Promise<PanelSample> =>
  panel.evaluate((root): PanelSample => {
    const bounds = root.getBoundingClientRect();
    const innerLeft = bounds.left + parseFloat(getComputedStyle(root).borderLeftWidth);
    const pads: number[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement!;
      if ((node.textContent ?? "").trim() === "" || parent.closest('button, [role="tab"], [role="combobox"], label') !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1 && getComputedStyle(parent).visibility !== "hidden") pads.push(Math.round((rect.left - innerLeft) * 10) / 10);
    }
    return {
      background: getComputedStyle(root).backgroundColor,
      inTopLayer: root.closest("[popover]") !== null,
      insideViewport: bounds.left >= 0 && bounds.right <= innerWidth + 0.5 && bounds.bottom <= innerHeight + 0.5,
      leftPads: pads,
    };
  });

const overlayColor = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.background = "var(--overlay)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });

async function openPopover(page: Page, frame: Locator, entry: PopoverOpen): Promise<Locator> {
  if (entry.action === "key") {
    await page.keyboard.press(entry.key!);
  } else {
    if (entry.hover) await frame.locator(entry.hover).hover();
    const trigger = frame.locator(entry.open).first();
    await expect(trigger, `${entry.name} 여는 단추`).toBeVisible();
    if (entry.action === "contextmenu") await trigger.click({ button: "right" });
    else await trigger.click();
  }
  for (const selector of entry.after ?? []) await page.locator(selector).first().click();
  const layer = entry.capture ? page.locator(entry.capture).first() : page.locator('[popover]:popover-open:not([role="tooltip"])').last();
  await expect(layer, `${entry.name} popover`).toBeVisible();
  return layer;
}

const describeRow = (kind: RowKind, rule: RowRule, samples: readonly RowSample[], leading: Leading) => {
  expect.soft(samples.length, `${kind} 줄 개수: 잰 값 ${samples.length}개, 기대 ${rule.count === 0 ? "없음(0개)" : `${rule.count}개`}`).toBe(rule.count);
  for (const sample of samples) {
    expect.soft(sample.shared, `${kind} 줄이 공용 부품(.${SHARED_CLASS[kind]})이다: ${sample.label}`).toBe(true);
    expect.soft(sample.height, `${kind} 줄 높이 ${sample.label}: 잰 값 ${sample.height}px, 기대 ${rule.height}px`).toBe(rule.height);
    if (sample.continuation) continue;
    const lead = leading === "cell" ? sample.cellLeading : sample.glyphLeading;
    expect.soft(lead, `${kind} 줄 안쪽 왼쪽 여백(${leading === "cell" ? "첫 칸" : "첫 글자"}) ${sample.label}`).not.toBeNull();
    if (lead !== null) expect.soft(Math.abs(lead - PAD_X), `${kind} 줄 안쪽 왼쪽 여백 ${sample.label}: 잰 값 ${lead.toFixed(1)}px, 기대 ${PAD_X}px`).toBeLessThanOrEqual(POSITION_TOLERANCE);
  }
};

const testFor = (scene: WindowScene) => (scene.kind === "order" ? orderTest : test);

orderTest.use({ launchOptions: { args: [...BROKER_BROWSER_ARGS] } });

for (const scene of SCENES) {
  const style = STYLE[scene.name];
  if (!style) throw new Error(`창 표에 없는 창: ${scene.name}`);
  const run = testFor(scene);
  run.describe(scene.name, () => {
    run.use({ viewport: VIEWPORT, clockStart: scene.clockStart ?? CLOCK });
    for (const theme of THEMES) {
      run(`${theme.name}: 도구 줄 32·요약 줄 28·열 이름 줄 22와 안쪽 왼쪽 여백 12px, 고른 단추에 테두리와 그림자가 없다`, async ({ page, scenario }) => {
        const frame = await openScene(page, scenario, scene, theme.key, scene.size);
        const sample = await sampleWindow(frame, { rows: ROW_SELECTOR, shared: SHARED_CLASS, pressed: PRESSED_SELECTOR, quantity: style.quantityRow === undefined ? "" : "[data-testid=order-quantity-row]" });
        describeRow("toolbar", style.toolbar, sample.rows.toolbar, "glyph");
        describeRow("summary", style.summary, sample.rows.summary, "glyph");
        describeRow("colhead", style.colhead, sample.rows.colhead, style.colheadLeading ?? "glyph");
        if (style.quantityRow !== undefined) expect.soft(sample.quantityRow, `수량 줄 높이: 잰 값 ${sample.quantityRow}px, 기대 ${style.quantityRow}px`).toBe(style.quantityRow);
        expect.soft(sample.pressed.length, `고른 단추 개수: 잰 값 ${sample.pressed.length}개, 기대 ${style.pressed}개 (${sample.pressed.map((item) => item.label).join(", ")})`).toBe(style.pressed);
        for (const item of sample.pressed) {
          expect.soft(item.borders.every((border) => border.startsWith("0px") || border.endsWith("none")), `고른 단추 테두리 ${item.label}: ${item.borders.join(" / ")}`).toBe(true);
          expect.soft(item.boxShadow, `고른 단추 그림자 ${item.label}: 잰 값 ${item.boxShadow}, 기대 none`).toBe("none");
        }
      });

      if (style.popovers.length > 0) {
        run(`${theme.name}: 여는 popover ${style.popovers.length}개가 공용 틀과 같은 안쪽 여백·바탕 면을 쓴다`, async ({ page, scenario }) => {
          const frame = await openScene(page, scenario, scene, theme.key, scene.size);
          const overlay = await overlayColor(page);
          const contextBackground = await tokenColor(page, "--menu-drop-bg");
          for (const entry of style.popovers) {
            await test.step(entry.name, async () => {
              const layer = await openPopover(page, frame, entry);
              const sample = await samplePopover(layer);
              const contextMenu = entry.action === "contextmenu";
              const settingsDrop = entry.name.endsWith("설정");
              const drop = contextMenu || settingsDrop;
              const padX = contextMenu ? CONTEXT_HEAD_PAD_X : WIDE_ACCOUNT_POPOVERS.has(entry.name) ? WIDE_PAD_X : PAD_X;
              expect.soft(sample.framed, `${entry.name}: .pop-frame 틀`).toBe(true);
              expect.soft(sample.parts, `${entry.name}: 머리·본문·아래 줄 순서`).toMatch(settingsDrop ? /^pop-frame-body( > pop-frame-foot)?$/ : /^(pop-frame-head|pop-frame-search) > pop-frame-body( > pop-frame-foot)?$/);
              expect.soft(sample.rootPadding, `${entry.name}: popover 안쪽 여백`).toEqual([0, 0, 0, 0]);
              if (!settingsDrop) expect.soft(sample.headPadding.slice(1).filter((_, index) => index % 2 === 0), `${entry.name}: 머리 좌우 여백`).toEqual([padX, padX]);
              expect.soft([sample.bodyPadding[1], sample.bodyPadding[3]], `${entry.name}: 본문 좌우 여백`).toEqual(drop ? [CONTEXT_BODY_PAD_X, CONTEXT_BODY_PAD_X] : [padX, padX]);
              if (!settingsDrop && sample.footPadding !== null) expect.soft([sample.footPadding[1], sample.footPadding[3]], `${entry.name}: 아래 줄 좌우 여백`).toEqual([padX, padX]);
              expect.soft(sample.background, `${entry.name}: 바탕 면`).toBe(drop ? contextBackground : overlay);
              await page.keyboard.press("Escape");
              await page.keyboard.press("Escape");
              await expect(page.locator("[popover]:popover-open")).toHaveCount(0);
            });
          }
        });
      }
    }

    for (const theme of style.panels ? THEMES : []) {
      run(`${theme.name}: 차트 설정 패널 ${style.panels!.length}가지가 맡은 틀의 바탕 면과 왼쪽 여백을 쓰고 화면 안에 있다`, async ({ page, scenario }) => {
        const frame = await openScene(page, scenario, scene, theme.key, scene.size);
        const overlay = await overlayColor(page);
        const dropBackground = await tokenColor(page, "--menu-drop-bg");
        for (const entry of style.panels!) {
          await test.step(entry.name, async () => {
            await openPopover(page, frame, { ...entry, capture: CHART_SETTINGS_PANEL });
            const panel = page.locator(CHART_SETTINGS_PANEL).first();
            const drop = (await panel.getAttribute("data-drop")) !== null;
            expect.soft(drop, `${entry.name}: 물방울 판`).toBe(entry.name !== "이동평균 설정");
            const sample = await samplePanel(panel);
            expect.soft(sample.background, `${entry.name}: 바탕 면`).toBe(drop ? dropBackground : overlay);
            expect.soft(sample.inTopLayer, `${entry.name}: popover다`).toBe(true);
            expect.soft(sample.insideViewport, `${entry.name}: 화면 안에 있다`).toBe(true);
            expect.soft(sample.leftPads.length, `${entry.name}: 글자가 있다`).toBeGreaterThan(0);
            expect.soft(Math.min(...sample.leftPads), `${entry.name}: 왼쪽 여백 ${sample.leftPads.join(", ")}`).toBeCloseTo(drop ? CONTEXT_HEAD_PAD_X : WIDE_PAD_X, 0);
            await page.keyboard.press("Escape");
            await page.keyboard.press("Escape");
            await expect(page.locator(CHART_SETTINGS_PANEL)).toHaveCount(0);
          });
        }
      });
    }

    run("창 머리의 아이콘만 있는 단추는 마우스를 올리면 이름이 단추 가까이에 나온다", async ({ page, scenario }) => {
      const frame = await openScene(page, scenario, scene, THEMES[0].key, scene.size);
      const head = frame.locator(".window-actions");
      const tip = page.getByRole("tooltip");
      const body = (await frame.boundingBox())!;
      await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
      const icons = await head.locator("button:visible").evaluateAll((buttons) =>
        buttons.flatMap((button, index) => ((button as HTMLElement).innerText.trim() === "" ? [{ index, label: button.getAttribute("aria-label") ?? "" }] : [])));
      expect(icons.length).toBeGreaterThan(0);
      for (const icon of icons) {
        const button = head.locator("button:visible").nth(icon.index);
        const name = (await button.getAttribute("title")) ?? "";
        expect(name, `${icon.label}: 이름`).not.toBe("");
        await button.hover({ force: true });
        await expect(tip, icon.label).toHaveText(titleWithoutKeys(name));
        const target = (await button.boundingBox())!;
        const box = (await tip.boundingBox())!;
        expect.soft(Math.min(Math.abs(box.y - target.y - target.height), Math.abs(target.y - box.y - box.height)), `${icon.label}: 단추와의 거리`).toBeCloseTo(8, 0);
        expect.soft(box.x, `${icon.label}: 화면 안`).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width, `${icon.label}: 화면 안`).toBeLessThanOrEqual(page.viewportSize()!.width);
      }
      await page.mouse.move(0, 0);
      await expect(tip).toHaveCount(0);
    });

    run("최소 폭과 모든 밀도에서 도구 줄·요약 줄·열 이름 줄의 글자와 단추가 겹치거나 창 밖으로 나가지 않는다", async ({ page, scenario }) => {
      const min = minWindowSize(scene.kind);
      const frame = await openScene(page, scenario, scene, THEMES[0].key, { w: min.w, h: scene.size.h });
      const box = (await frame.boundingBox())!;
      expect(Math.abs(box.width - min.w), `${scene.name} 최소 폭 ${min.w}px, 잰 폭 ${box.width}px`).toBeLessThanOrEqual(1.5);
      for (const density of DENSITIES) {
        await page.evaluate(([key, value]) => {
          localStorage.setItem(key!, value!);
          window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
        }, [DENSITY_STORAGE_KEY, density]);
        await expect(page.locator("html")).toHaveAttribute("data-density", density);
        const collisions = await collisionsOf(frame, ROW_SELECTOR);
        expect.soft(collisions, `${scene.name} 폭 ${min.w}px 밀도 ${density}: ${JSON.stringify(collisions)}`).toEqual([]);
      }
    });
  });
}
