import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { Quote } from "../src/api/generated/Quote";
import { DEFAULT_LAYOUT_ID, expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109103000" });

const kstSec = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

interface SeriesFixture {
  readonly base: number;
  readonly pcts: readonly number[];
}

const DEFAULT_FIXTURES: Readonly<Record<"IDX:001" | "IDX:101" | "IDX:201", SeriesFixture>> = {
  "IDX:001": { base: 2650, pcts: [0.0, 0.2, 0.42] },
  "IDX:101": { base: 730, pcts: [0.0, 0.18, 0.41] },
  "IDX:201": { base: 352, pcts: [0.0, 0.21, 0.43] },
};

function makeBars(dayIso: string, base: number, pcts: readonly number[]): Bar[] {
  return pcts.map((pct, index) => {
    const minute = 9 * 60 + index * 30;
    const hh = String(Math.floor(minute / 60)).padStart(2, "0");
    const mm = String(minute % 60).padStart(2, "0");
    const c = Number((base * (1 + pct / 100)).toFixed(2));
    return { t: kstSec(`${dayIso}T${hh}:${mm}:00`), o: c, h: c, l: c, c, v: 1000 };
  });
}

function makeDailyBars(priorDayIso: string, base: number): Bar[] {
  return [{ t: kstSec(`${priorDayIso}T00:00:00`), o: base, h: base, l: base, c: base, v: 50000 }];
}

function registerIndexBars(
  scenario: Scenario,
  options: {
    readonly dayIso?: string;
    readonly priorDayIso?: string;
    readonly fixtures?: Readonly<Record<"IDX:001" | "IDX:101" | "IDX:201", SeriesFixture>>;
  } = {},
) {
  const dayIso = options.dayIso ?? "2026-11-09";
  const priorDayIso = options.priorDayIso ?? "2026-11-06";
  const fixtures = options.fixtures ?? DEFAULT_FIXTURES;

  scenario.on(
    (url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in fixtures,
    (request) => {
      const url = new URL(request.url());
      const symbol = url.searchParams.get("symbol") as keyof typeof fixtures;
      const period = url.searchParams.get("period") === "1m" ? "1m" : "D";
      const spec = fixtures[symbol];
      const pageBody: BarsPage = {
        symbol,
        venue: null,
        period,
        bars: period === "1m" ? makeBars(dayIso, spec.base, spec.pcts) : makeDailyBars(priorDayIso, spec.base),
        current: null,
        nextBefore: null,
        seq: null,
      };
      return { body: pageBody };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({ body: [] }),
  );
}

async function openIndexIntradayWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^지수 당일/ }).click();
  const win = page.locator("[data-index-intraday-window]").first();
  await expect(win).toBeVisible();
  return win;
}

test("메뉴로 지수 당일 창을 열면 기본 세 시리즈 칩·선 세 개가 보이고 끝 값 태그가 겹치지 않는다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);

  await expect(win.locator('[data-series-chip="kospi"]')).toHaveAttribute("aria-pressed", "true");
  await expect(win.locator('[data-series-chip="kosdaq"]')).toHaveAttribute("aria-pressed", "true");
  await expect(win.locator('[data-series-chip="kospi200"]')).toHaveAttribute("aria-pressed", "true");
  await expect(win.locator("[data-series-line]")).toHaveCount(3);

  const tags = await win.locator("[data-end-tag]").evaluateAll((nodes) =>
    nodes
      .map((node) => ({
        id: node.getAttribute("data-end-tag"),
        top: Number(node.getAttribute("data-tag-top")),
        height: Number(node.getAttribute("data-tag-height")),
      }))
      .sort((a, b) => a.top - b.top),
  );
  expect(tags).toHaveLength(3);
  for (let i = 1; i < tags.length; i++) {
    expect(tags[i]!.top).toBeGreaterThanOrEqual(tags[i - 1]!.top + tags[i - 1]!.height);
  }
});

test("칩을 눌러 코스닥을 끄면 선이 사라지고 새로고침 뒤에도 꺼져 있다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);
  await expect(win.locator("[data-series-line]")).toHaveCount(3);

  await win.locator('[data-series-chip="kosdaq"]').click();
  await expect(win.locator('[data-series-line="kosdaq"]')).toHaveCount(0);
  await expect(win.locator("[data-series-line]")).toHaveCount(2);

  await pollSaved(() => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const saved = layout.windows.find((w) => w.kind === "index_intraday");
    return saved?.kind === "index_intraday" ? saved.series : undefined;
  }).toEqual(["kospi", "kospi200"]);

  await page.reload();
  const reloaded = page.locator("[data-index-intraday-window]").first();
  await expect(reloaded.locator('[data-series-chip="kosdaq"]')).toHaveAttribute("aria-pressed", "false");
  await expect(reloaded.locator('[data-series-line="kosdaq"]')).toHaveCount(0);
  await expect(reloaded.locator("[data-series-line]")).toHaveCount(2);
});

test("설정 팝오버에서 확장 축을 고르면 장전 구간이 깔리고 첫 라벨은 09:00이며 선물은 잠김과 이유를 보인다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);
  await expect(win.locator("[data-series-line]")).toHaveCount(3);

  await win.getByRole("button", { name: "지수 당일 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "지수 당일 설정" });
  await expect(dialog).toBeVisible();

  const futuresRow = dialog.locator('[data-series-setting="kospi200Futures"]');
  await expect(futuresRow.locator('input[type="checkbox"]')).toBeDisabled();
  await expect(futuresRow).toContainText("선물은 다른 증권사 연결이 필요합니다");
  await expect(win.locator('[data-series-chip="kospi200Futures"]')).toBeDisabled();
  await expect(win.locator('[data-series-chip="kospi200Futures"]')).toHaveAttribute("title", "선물은 다른 증권사 연결이 필요합니다");

  await dialog.getByRole("group", { name: "시간축" }).getByRole("button", { name: "확장" }).click();
  await expect(win.locator("[data-pre-open-band]")).toHaveCount(1);
  await expect(win.locator("[data-time-tick]").first()).toHaveAttribute("data-time-tick", "09:00");
});

test("그래프 위에 포인터를 두면 HUD가 그 분의 세 값을 보인다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);
  await expect(win.locator("[data-series-line]")).toHaveCount(3);

  const plot = win.locator(".idx-plot-wrap");
  const box = await plot.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * 0.35, box!.y + box!.height * 0.5);

  const hud = win.getByTestId("idx-hud");
  await expect(hud).toBeVisible();
  await expect(hud.locator('[data-series-hud="kospi"]')).toHaveAttribute("data-value", /[+-]?\d+\.\d{2}%/);
  await expect(hud.locator('[data-series-hud="kosdaq"]')).toHaveAttribute("data-value", /[+-]?\d+\.\d{2}%/);
  await expect(hud.locator('[data-series-hud="kospi200"]')).toHaveAttribute("data-value", /[+-]?\d+\.\d{2}%/);
});

test("실시간 IDX:001 시세가 들어오면 코스피 칩 등락률과 끝 값 태그가 바뀐다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);
  await expect(win.locator('[data-series-chip="kospi"]')).toHaveAttribute("data-value", "+0.42%");
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes("IDX:001"))).toBe(true);

  const liveQuote: Quote = {
    symbol: "IDX:001",
    price: 2681.8,
    change: 31.8,
    changeRate: 1.2,
    volume: 500000,
    t: kstSec("2026-11-09T10:05:00"),
    source: "realtime",
    venue: null,
  };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [liveQuote] });

  await expect(win.locator('[data-series-chip="kospi"]')).toHaveAttribute("data-value", "+1.20%");
  await expect(win.locator('[data-end-tag="kospi"]')).toHaveAttribute("data-value", "+1.20%");
});

test("오늘 분봉이 비고 어제 분봉만 있으면 직전 거래일 배지를 보인다", async ({ page, scenario }) => {
  registerIndexBars(scenario, { dayIso: "2026-11-06", priorDayIso: "2026-11-05" });
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);
  await expect(win.locator("[data-series-line]")).toHaveCount(3);
  await expect(win).toContainText("직전 거래일 11-06");
});

test("320x220 좁은 창과 390px 폰 화면에서 가로 넘침이 없다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", revision: ui.revision + 1 });
  scenario.documents.saveLayout({
    ...layout,
    windows: [
      ...layout.windows,
      { id: "index_intraday", link: null, kind: "index_intraday" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.5, h: 0.8 },
          watchlist: { x: 0.5, y: 0, w: 0.25, h: 0.5 },
          screener: { x: 0.5, y: 0.5, w: 0.25, h: 0.5 },
          index_intraday: { x: 0.72, y: 0.05, w: 0.22, h: 0.3 },
        },
        order: ["cell-0", "watchlist", "screener", "index_intraday"],
      },
    },
    revision: layout.revision + 1,
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const narrowWin = page.locator('[data-index-intraday-window="index_intraday"]');
  await expect(narrowWin.locator("[data-series-line]")).toHaveCount(3);
  const narrowOverflow = await narrowWin.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(pageOverflow).toBeLessThanOrEqual(1);
});

test("시리즈 선 색과 굵기를 바꾸면 SVG에 즉시 반영되고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/");
  const win = await openIndexIntradayWindow(page);
  const kospiLine = win.locator('[data-series-line="kospi"]');
  await expect(kospiLine).toHaveAttribute("data-series-color", "ind-1");
  await expect(kospiLine).toHaveAttribute("data-series-width", "2");

  await win.getByRole("button", { name: "지수 당일 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "지수 당일 설정" });
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "코스피 색·굵기" }).click();
  const stylePanel = dialog.locator('[data-series-style-panel="kospi"]');
  await expect(stylePanel).toBeVisible();

  await stylePanel.getByRole("group", { name: "코스피 선 굵기" }).getByRole("button", { name: "4px" }).click();
  await stylePanel.getByRole("group", { name: "테마 색" }).getByRole("button", { name: /테마 7/ }).click();

  await expect(kospiLine).toHaveAttribute("data-series-color", "ind-7");
  await expect(kospiLine).toHaveAttribute("data-series-width", "4");
  await expect(kospiLine).toHaveAttribute("stroke-width", "4");

  await pollSaved(() => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const saved = layout.windows.find((w) => w.kind === "index_intraday");
    return saved?.kind === "index_intraday" ? saved.view?.styles?.kospi : undefined;
  }).toEqual({ color: "ind-7", width: 4 });

  await page.reload();
  const reloadedLine = page.locator('[data-index-intraday-window]').first().locator('[data-series-line="kospi"]');
  await expect(reloadedLine).toHaveAttribute("data-series-color", "ind-7");
  await expect(reloadedLine).toHaveAttribute("data-series-width", "4");
  await expect(reloadedLine).toHaveAttribute("stroke-width", "4");
});

interface Box {
  readonly name: string;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function overlappingPairs(boxes: readonly Box[]): string[] {
  const pairs: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) pairs.push(`${a.name}~${b.name}`);
    }
  }
  return pairs;
}

async function placeIndexWindowCanvas(page: Page, scenario: Scenario, windowWidthPx: number) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", revision: ui.revision + 1 });
  const windows = [...layout.windows, { id: "index_intraday", link: null, kind: "index_intraday" } as const];
  const rects = Object.fromEntries(
    windows.map((w, index) =>
      w.id === "index_intraday"
        ? [w.id, { x: 0.02, y: 0.02, w: windowWidthPx / 1440, h: 0.4 }]
        : [w.id, { x: 0.02 + index * 0.1, y: 0.6, w: 0.09, h: 0.38 }],
    ),
  );
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: null, canvas: { rects, order: windows.map((w) => w.id) } },
    revision: layout.revision + 1,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  return page.locator('[data-index-intraday-window="index_intraday"]');
}

const HOVER_WIDTHS = [
  { name: "좁은", px: 300 },
  { name: "보통", px: 480 },
  { name: "넓은", px: 800 },
] as const;
const HOVER_RATIOS = [0.02, 0.5, 0.98] as const;

for (const { name, px } of HOVER_WIDTHS) {
  test(`${name} 창(${px}px)에서 좌·중·우 호버해도 상단 읽기줄과 하단 시간축 글자가 겹치거나 넘치지 않는다`, async ({ page, scenario }) => {
    registerIndexBars(scenario);
    const win = await placeIndexWindowCanvas(page, scenario, px);
    await expect(win.locator("[data-series-line]")).toHaveCount(3);
    const plot = win.locator(".idx-plot-wrap");
    for (const ratio of HOVER_RATIOS) {
      const box = (await plot.boundingBox())!;
      const plotLeft = box.width >= 420 ? 46 : 6;
      const plotRight = box.width - 62;
      await page.mouse.move(box.x + plotLeft + (plotRight - plotLeft) * ratio, box.y + box.height * 0.5);
      const hud = win.getByTestId("idx-hud");
      await expect(hud.locator("[data-series-hud]")).toHaveCount(3);
      await expect(win.locator("[data-hover-time-badge]")).toHaveCount(1);

      const measured = await win.evaluate((root) => {
        const rect = (el: Element, name: string) => {
          const r = el.getBoundingClientRect();
          return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        const visible = (el: Element) => el.getBoundingClientRect().width > 0;
        const hudEl = root.querySelector('[data-testid="idx-hud"]')!;
        const top = [...hudEl.querySelectorAll(".idx-hud-time, .idx-hud-name, .idx-hud-pct, .idx-hud-price, .idx-swatch")]
          .filter(visible)
          .map((el, i) => rect(el, `${el.className}#${i}`));
        const tags = [...root.querySelectorAll("[data-end-tag] text")].map((el, i) => rect(el, `end-tag#${i}`));
        const bottom = [...root.querySelectorAll("[data-time-tick], [data-hover-time-badge] text")].map((el) =>
          rect(el, el.getAttribute("data-time-tick") ?? "hover-badge"),
        );
        const hudRect = hudEl.getBoundingClientRect();
        const win = root.getBoundingClientRect();
        return {
          top,
          tags,
          bottom,
          hudOverflow: hudEl.scrollWidth - hudEl.clientWidth,
          winOverflow: root.scrollWidth - root.clientWidth,
          itemsOutsideHud: top.filter((t) => t.right > hudRect.right + 0.5 || t.left < hudRect.left - 0.5).length,
          bottomOutsideWin: bottom.filter((t) => t.right > win.right + 0.5 || t.left < win.left - 0.5).length,
        };
      });

      expect(measured.top.length).toBeGreaterThan(0);
      expect(overlappingPairs(measured.top)).toEqual([]);
      expect(overlappingPairs([...measured.top, ...measured.tags])).toEqual([]);
      expect(overlappingPairs(measured.bottom)).toEqual([]);
      expect(measured.hudOverflow).toBeLessThanOrEqual(0);
      expect(measured.itemsOutsideHud).toBe(0);
      expect(measured.bottomOutsideWin).toBe(0);
      expect(measured.winOverflow).toBeLessThanOrEqual(1);
    }
  });
}

test("확장 시간축 좁은 창에서도 하단 시간 라벨이 겹치지 않는다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  const win = await placeIndexWindowCanvas(page, scenario, 300);
  await expect(win.locator("[data-series-line]")).toHaveCount(3);
  await win.getByRole("button", { name: "지수 당일 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "지수 당일 설정" });
  await dialog.getByRole("group", { name: "시간축" }).getByRole("button", { name: "확장" }).click();
  await page.keyboard.press("Escape");
  await expect(win.locator("[data-pre-open-band]")).toHaveCount(1);
  const ticks = await win.locator("[data-time-tick]").evaluateAll((nodes) =>
    nodes.map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.getAttribute("data-time-tick") ?? "", left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    }),
  );
  expect(ticks.length).toBeGreaterThan(1);
  expect(overlappingPairs(ticks)).toEqual([]);
});
