import type { Locator, Page } from "@playwright/test";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, windowHeader } from "./harness";
import { maximizeWindow } from "./window-grab";
import { sizeWindow } from "./window-probes";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TODAY = "20261109";
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
test.use({ clockStart: "20261109093230" });

const NAMES = ["키움증권", "삼성증권", "미래에셋", "한국투자", "NH투자", "신한투자", "대신증권", "KB증권", "하나증권", "메리츠"];
const SIDE_COUNT = 5;

const entry = (code: string, name: string, qty: number) => ({ code, name, qty, qtyChange: 0 });

const SNAPSHOTS: readonly FeedBrokers[] = Array.from({ length: 12 }, (_, step) => {
  const minute = String(step).padStart(2, "0");
  const buys = NAMES.slice(0, SIDE_COUNT).map((name, i) => entry(`1${i}`, name, (SIDE_COUNT - i) * 1000 * (step + 1) + step * 37 + (i === 0 ? 1_000_000 * (step + 1) : 0)));
  const sells = NAMES.slice(SIDE_COUNT).map((name, i) => entry(`2${i}`, name, (SIDE_COUNT - i) * 900 * (step + 1) + step * 11));
  return { t: at(`09:${minute}:00`), buys, sells };
});

const brokerDay = (patch: Partial<BrokerDay>): BrokerDay => ({
  symbol: "005930",
  date: TODAY,
  source: "none",
  snapshots: [],
  gaps: [],
  live: true,
  cursor: "",
  reset: true,
  ...patch,
});

const window_ = (page: Page) => page.getByTestId("brokers-window");

async function openBrokers(page: Page, scenario: Scenario) {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", (request) => {
    const after = new URL(request.url()).searchParams.get("after");
    if (after === null) {
      return { body: brokerDay({ source: "flow", snapshots: [...SNAPSHOTS], cursor: "f:1:12" }) };
    }
    return { body: brokerDay({ source: "flow", cursor: "f:1:12", reset: false }) };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^거래원 입체분석/ }).click();
  await expect(windowHeader(page, "거래원 입체분석")).toHaveCount(1);
  await maximizeWindow(page, "거래원 입체분석");
  await expect(window_(page).getByTestId("broker-card")).toHaveCount(10);
}

const pickMode = (win: Locator, label: "막대" | "복합" | "숫자") =>
  win.getByRole("group", { name: "카드 모양" }).getByRole("button", { name: label, exact: true }).click();

interface Measure {
  readonly visible: number;
  readonly cardWidthMin: number;
  readonly rowsAligned: boolean;
  readonly rowOrder: readonly number[];
  readonly overflow: readonly string[];
  readonly ellipsis: readonly string[];
  readonly overlap: readonly string[];
  readonly numberRowsVisible: readonly number[];
  readonly headerElements: number;
  readonly fillRatio: number | null;
}

const measure = (win: Locator): Promise<Measure> =>
  win.evaluate((root) => {
    const body = root.querySelector(".br-body") as HTMLElement;
    const bodyRect = body.getBoundingClientRect();
    const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="broker-card"]'));
    const rects = cards.map((card) => card.getBoundingClientRect());
    const visible = rects.filter((r) => r.top >= bodyRect.top - 1 && r.bottom <= bodyRect.bottom + 1).length;
    const firstRowY = rects[0]!.top;
    const rowsAligned = rects.slice(0, 5).every((r) => Math.abs(r.top - firstRowY) <= 1)
      && rects.slice(5, 10).every((r) => Math.abs(r.top - rects[5]!.top) <= 1)
      && rects[5]!.top > rects[0]!.top;
    const rowOrder = rects.slice(0, 10).map((r) => Math.round(r.left));
    const overflow: string[] = [];
    const ellipsis: string[] = [];
    const overlap: string[] = [];
    const numberRowsVisible: number[] = [];
    cards.forEach((card, index) => {
      const cardRect = card.getBoundingClientRect();
      const label = `${index + 1}:${card.dataset.broker}`;
      for (const el of Array.from(card.querySelectorAll<HTMLElement>("*"))) {
        if (el instanceof SVGElement || el.closest("svg") !== null) continue;
        if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) overflow.push(`${label} ${el.tagName}.${el.className} ${el.scrollWidth}/${el.clientWidth} ${el.textContent}`);
        if (el.children.length === 0 && el.clientWidth > 0 && getComputedStyle(el).overflow !== "visible") {
          const range = document.createRange();
          range.selectNodeContents(el);
          if (range.getBoundingClientRect().width > el.clientWidth + 0.25) overflow.push(`${label} clipped ${el.tagName}.${el.className} ${el.textContent}`);
        }
      }
      const name = card.querySelector<HTMLElement>(".br-card-name b");
      if (name !== null) {
        const range = document.createRange();
        range.selectNodeContents(name);
        if (name.scrollWidth > name.clientWidth || range.getBoundingClientRect().width > name.clientWidth + 0.25) ellipsis.push(label);
      }
      const inNums = (el: Element) => el.closest(".br-nums") !== null && !el.classList.contains("br-nums");
      for (const el of Array.from(card.querySelectorAll<HTMLElement>("*"))) {
        if (el.closest("svg") !== null || inNums(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < cardRect.left - 1 || r.right > cardRect.right + 1 || r.bottom > cardRect.bottom + 1 || r.top < cardRect.top - 1) {
          overflow.push(`${label} outside ${el.className}`);
        }
      }
      const kids = Array.from(card.children).map((child) => child.getBoundingClientRect()).filter((r) => r.height > 0);
      for (let i = 0; i < kids.length; i += 1) {
        for (let j = i + 1; j < kids.length; j += 1) {
          const a = kids[i]!;
          const b = kids[j]!;
          if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1 && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1) {
            overlap.push(`${label} ${i}/${j}`);
          }
        }
      }
      const headChildren = Array.from(card.querySelectorAll<HTMLElement>(".br-card-head > *")).map((child) => child.getBoundingClientRect());
      for (let i = 0; i < headChildren.length; i += 1) {
        for (let j = i + 1; j < headChildren.length; j += 1) {
          const a = headChildren[i]!;
          const b = headChildren[j]!;
          if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1) overlap.push(`${label} head ${i}/${j}`);
        }
      }
      const nums = card.querySelector<HTMLElement>(".br-nums");
      if (nums !== null) {
        const numsRect = nums.getBoundingClientRect();
        const rows = Array.from(nums.querySelectorAll<HTMLElement>('[data-testid="broker-number-row"]'));
        numberRowsVisible.push(rows.filter((row) => {
          const r = row.getBoundingClientRect();
          return r.top >= numsRect.top - 0.5 && r.bottom <= numsRect.bottom + 0.5;
        }).length);
      }
    });
    const scrolls = body.scrollHeight > body.clientHeight + 1;
    const fillRatio = scrolls ? null : (rects[9]!.bottom - rects[0]!.top) / body.clientHeight;
    return {
      visible,
      cardWidthMin: Math.min(...rects.map((r) => r.width)),
      rowsAligned,
      rowOrder,
      overflow,
      ellipsis,
      overlap,
      numberRowsVisible,
      headerElements: root.querySelectorAll('[data-testid="broker-number-head"], [data-testid="broker-number-summary"]').length,
      fillRatio,
    };
  });

const SIZES = [
  { width: 480, height: 360 },
  { width: 600, height: 420 },
  { width: 720, height: 460 },
  { width: 960, height: 520 },
] as const;

const MIN_VISIBLE: Record<"막대" | "복합" | "숫자", Record<number, number>> = {
  막대: { 480: 10, 600: 10, 720: 10, 960: 10 },
  복합: { 480: 10, 600: 10, 720: 10, 960: 10 },
  숫자: { 480: 5, 600: 5, 720: 10, 960: 10 },
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

for (const mode of ["막대", "복합", "숫자"] as const) {
  test(`${mode} 모드는 480~960px 창에서 5열 2행 고정이고 카드 안이 넘치거나 겹치지 않는다`, async ({ page, scenario }) => {
    await openBrokers(page, scenario);
    const win = window_(page);
    await pickMode(win, mode);

    for (const size of SIZES) {
      await sizeWindow(win, size.width, size.height);
      await expect.poll(async () => (await measure(win)).rowsAligned).toBe(true);
      const result = await measure(win);
      expect(result.cardWidthMin, `${size.width}px 카드 폭`).toBeGreaterThanOrEqual(84);
      expect(new Set(result.rowOrder.slice(0, 5)).size).toBe(5);
      expect(result.rowOrder.slice(5, 10)).toEqual(result.rowOrder.slice(0, 5));
      expect(result.overflow, `${mode} ${size.width}×${size.height} 넘침`).toEqual([]);
      expect(result.ellipsis, `${mode} ${size.width}×${size.height} 이름 말줄임`).toEqual([]);
      expect(result.overlap, `${mode} ${size.width}×${size.height} 겹침`).toEqual([]);
      expect(result.visible, `${mode} ${size.width}×${size.height} 보이는 카드`).toBeGreaterThanOrEqual(MIN_VISIBLE[mode][size.width]!);
      if (result.fillRatio !== null) expect(result.fillRatio).toBeGreaterThanOrEqual(0.97);
    }
  });
}

test("숫자 모드 카드는 표 머리가 없고 시간대별 숫자가 스크롤 없이 5줄 이상 보이며 10곳 모두 보이는 높이가 있다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await pickMode(win, "숫자");

  for (const size of SIZES) {
    await sizeWindow(win, size.width, size.height);
    await expect.poll(async () => (await measure(win)).rowsAligned).toBe(true);
    const result = await measure(win);
    expect(result.headerElements).toBe(0);
    expect(result.numberRowsVisible).toHaveLength(10);
    for (const rows of result.numberRowsVisible) expect(rows).toBeGreaterThanOrEqual(5);
  }

  await sizeWindow(win, 480, 520);
  await expect.poll(async () => (await measure(win)).visible).toBe(10);
  await sizeWindow(win, 960, 520);
  const tall = await measure(win);
  expect(tall.visible).toBe(10);
  expect(Math.min(...tall.numberRowsVisible)).toBeGreaterThanOrEqual(5);
  await expect(win.getByTestId("broker-card").first()).toHaveAttribute("title", /\d+건/);
});

test("막대·복합·숫자 모두 다크·라이트에서 카드 글자 대비가 4.5:1 이상이다(라이트 등락색 글자는 뺀다)", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, 720, 460);

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    for (const mode of ["막대", "복합", "숫자"] as const) {
      await pickMode(win, mode);
      const worst = await win.evaluate((root, t) => {
        const parse = (color: string): [number, number, number] => {
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const ctx = canvas.getContext("2d")!;
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const data = ctx.getImageData(0, 0, 1, 1).data;
          return [data[0]!, data[1]!, data[2]!];
        };
        const over = (color: string, base: [number, number, number]): [number, number, number] => {
          const channels = color.match(/[\d.]+/g)!.map(Number);
          const alpha = channels[3] ?? 1;
          return [0, 1, 2].map((i) => Math.round(channels[i]! * alpha + base[i]! * (1 - alpha))) as [number, number, number];
        };
        const lum = ([r, g, b]: [number, number, number]) => {
          const f = (v: number) => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const card = root.querySelector<HTMLElement>('[data-testid="broker-card"]')!;
        const surface = parse(getComputedStyle(root).getPropertyValue("--surface"));
        const bg = lum(over(getComputedStyle(card).backgroundColor, surface));
        const direction = new Set(["--up", "--down"].map((name) => parse(getComputedStyle(root).getPropertyValue(name)).join(",")));
        const selectors = [".br-card-name b", ".br-card-cum", ".br-mag-pct", ".br-rank", ".br-axis", ".br-both-line", ".br-num-row i", ".br-num-row em"];
        let min = Infinity;
        for (const selector of selectors) {
          const el = card.querySelector<HTMLElement>(selector);
          if (el === null) continue;
          const ink = parse(getComputedStyle(el).color);
          if (t === "light" && direction.has(ink.join(","))) continue;
          const fg = lum(ink);
          const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
          min = Math.min(min, ratio);
        }
        return min;
      }, theme);
      expect(worst, `${theme} ${mode}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});
