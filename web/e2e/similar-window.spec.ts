import type { Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternMatchItem } from "../src/api/generated/PatternMatchItem";
import type { PatternSimilarRequest } from "../src/api/generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import type { SimilarPatternInput } from "../src/api/generated/SimilarPatternInput";
import { DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";
import { ALL_DENSITIES, applyDensity } from "./window-probes";
import { addWindow } from "./workspace-overview";

function setSamsungChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined", period: "D" }),
  });
}

test.use({ clockStart: "20261109100000" });

const SAMPLE_BARS: PatternBar[] = [
  { date: "2026-11-02", open: 59000, high: 59800, low: 58700, close: 59500, volume: 1200000, ma5: 59100, ma20: 57500, ma60: 55000, atr20: 1100, vma20: 1000000 },
  { date: "2026-11-03", open: 59500, high: 60400, low: 59300, close: 60200, volume: 1350000, ma5: 59400, ma20: 57700, ma60: 55200, atr20: 1100, vma20: 1020000 },
  { date: "2026-11-04", open: 60100, high: 61000, low: 59900, close: 60800, volume: 1400000, ma5: 59800, ma20: 58000, ma60: 55400, atr20: 1100, vma20: 1050000 },
  { date: "2026-11-05", open: 60800, high: 61500, low: 60500, close: 61200, volume: 1500000, ma5: 60200, ma20: 58300, ma60: 55600, atr20: 1100, vma20: 1080000 },
  { date: "2026-11-06", open: 61200, high: 61400, low: 60700, close: 60900, volume: 950000, ma5: 60500, ma20: 58600, ma60: 55800, atr20: 1100, vma20: 1090000 },
];

const MATCHES: PatternMatchItem[] = [
  {
    code: "000660",
    name: "SK하이닉스",
    start: "2024-07-22",
    end: "2024-07-26",
    score: 88.2,
    components: { body: 91, tail: 85, gap: 82, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: SAMPLE_BARS,
    coreStartIndex: 0,
  },
  {
    code: "035420",
    name: "NAVER",
    start: "2026-08-18",
    end: "2026-08-24",
    score: 79.4,
    components: { body: 80, tail: 84, gap: 75, maPosition: null, volume: null },
    dtwShift: 1,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: SAMPLE_BARS,
    coreStartIndex: 0,
  },
];

function makeSimilarResponse(matches: PatternMatchItem[], elapsedMs = 4): PatternSimilarResponse {
  return {
    generation: 12,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [
        { body: 0.45, upperTail: 0.27, lowerTail: 0.27, gap: 0, volRatio: 0.2, ma5Dist: 0.36, ma20Dist: 1.8, dir: "up" },
        { body: 0.64, upperTail: 0.18, lowerTail: 0.18, gap: 0, volRatio: 0.3, ma5Dist: 0.72, ma20Dist: 2.2, dir: "up" },
        { body: 0.64, upperTail: 0.18, lowerTail: 0.18, gap: -0.09, volRatio: 0.35, ma5Dist: 0.9, ma20Dist: 2.5, dir: "up" },
        { body: 0.36, upperTail: 0.27, lowerTail: 0.27, gap: 0, volRatio: 0.4, ma5Dist: 0.9, ma20Dist: 2.6, dir: "up" },
        { body: -0.27, upperTail: 0.18, lowerTail: 0.18, gap: 0, volRatio: -0.2, ma5Dist: 0.36, ma20Dist: 2.1, dir: "down" },
      ],
      bars: SAMPLE_BARS,
      coreStartIndex: 0,
    },
    scanned: { total: 22224, passedFrame: 420, aboveMinScore: matches.length },
    matches,
    elapsedMs,
    cached: false,
  };
}

async function openSimilarWindow(page: Page) {
  await addWindow(page, /^유사 패턴/);
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

async function openWithResults(page: Page) {
  await page.goto("/chart");
  await openSimilarWindow(page);
  await page.getByTestId("similar-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
}

test("첫 화면에서 최근 5봉을 고르면 한 번만 찾고, 줄을 누르거나 방향키로 옮기면 차트가 따라간다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    seen.push(req.postDataJSON() as PatternSimilarRequest);
    return { body: makeSimilarResponse(MATCHES, 7) };
  });

  await page.goto("/chart");
  await openSimilarWindow(page);
  await expect(page.getByTestId("similar-empty")).toBeVisible();
  for (const count of [3, 5, 10, 15]) await expect(page.getByTestId(`similar-recent-${count}`)).toBeVisible();
  await page.getByTestId("similar-recent-5").click();

  const rows = page.getByTestId("similar-match-row");
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("similar-library-trigger")).toHaveText("삼성전자 5봉");
  await expect(page.getByTestId("similar-result-count")).toHaveText("2곳");
  await expect(page.getByTestId("similar-result-count")).toHaveAttribute("title", "22,224곳 중 420곳 비교 · 7ms");
  await expect(rows.nth(0)).toContainText("SK하이닉스");
  await expect(rows.nth(0).locator(".sim-row-date")).toHaveText("24.07.22");
  await expect(rows.nth(0).locator(".sim-score")).toHaveText("88");

  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");

  await rows.nth(1).getByTestId("similar-row-star").click();
  await expect(page.getByTestId("similar-starred-filter")).toHaveText("1");
  await page.getByTestId("similar-sort-recent").click();
  await expect(rows.nth(0)).toContainText("NAVER");

  expect(seen).toHaveLength(1);
  expect(seen[0]?.ref.kind).toBe("bars");
});

test("줄을 가리키기만 하면 겹쳐 보기가 그대로고 누르면 그 사례가 내 모양 위에 겹친다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await openWithResults(page);
  const stage = page.getByTestId("similar-stage");
  const target = page.getByTestId("similar-match-row").nth(1);
  await expect(stage).toHaveAttribute("data-shown-case", "000660@2024-07-26");

  await target.hover();
  await expect(target.getByTestId("similar-row-star")).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
  await expect(stage).toHaveAttribute("data-shown-case", "000660@2024-07-26");
  await expect(page.getByTestId("similar-nav-bar")).toHaveCount(0);

  await target.click();
  await expect(stage).toHaveAttribute("data-shown-case", "035420@2026-08-24");
  await expect(stage).toContainText("NAVER");
  await expect(stage).toContainText("닮음 79");
  await expect(target).toHaveAttribute("aria-selected", "true");
});

test("조건은 가리키면 빠질 줄이 흐려지고 누르면 바로 다시 찾으며, 0곳이면 넓히는 단추로 돌아온다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    seen.push(body);
    return { body: makeSimilarResponse(body.filters?.vol === "spike" && body.filters?.dir === "all" ? [] : MATCHES) };
  });
  await openWithResults(page);

  await page.getByTestId("similar-detail-toggle").click();
  await expect(page.getByTestId("similar-detail-panel")).toBeVisible();
  const leaving = page.locator('[data-testid="similar-match-row"][data-leaving]');
  await page.getByTestId("similar-period-1y").hover();
  await expect(leaving).toHaveCount(1);
  await expect(leaving).toContainText("SK하이닉스");
  expect(seen).toHaveLength(1);

  await page.getByTestId("similar-vol-spike").click();
  await expect(page.getByTestId("similar-detail-badge")).toHaveText("1");
  await expect(page.getByTestId("similar-zero-results")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("similar-detail-panel")).toHaveCount(0);

  await page.getByTestId("similar-relax-dir-most").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
  await expect(page.getByTestId("similar-detail-badge")).toHaveText("2");
  expect(seen.at(-1)?.filters?.dir).toBe("most");
});

test("머리의 모양 이름을 끌면 목록 없이 창이 옮겨지고 누르면 찾을 모양이 열린다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await openWithResults(page);
  const trigger = page.getByTestId("similar-library-trigger");
  await expect(trigger).toHaveCSS("cursor", "grab");
  const frame = page.getByTestId("similar-window");
  const before = (await frame.boundingBox())!;
  const box = (await trigger.boundingBox())!;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 120, start.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await frame.boundingBox())!.x - before.x + 120)).toBeLessThanOrEqual(12);
  expect(Math.abs((await frame.boundingBox())!.y - before.y - 60)).toBeLessThanOrEqual(12);
  await expect(page.getByTestId("similar-library-popover")).toHaveCount(0);

  await trigger.click();
  await expect(page.getByTestId("similar-library-popover")).toBeVisible();
});

test("처음에는 ETF와 ETN을 빼고 찾고, 종류와 같은 날짜를 조건에서 바꾸면 그대로 다시 찾는다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (request) => {
    const sent = request.postDataJSON() as PatternSimilarRequest;
    seen.push(sent);
    return { body: { ...makeSimilarResponse(MATCHES), exclude: sent.filters?.exclude ?? ["etf", "etn"] } };
  });
  await openWithResults(page);
  expect(seen.at(-1)?.filters?.exclude).toBeUndefined();
  await expect(page.getByTestId("similar-detail-badge")).toHaveCount(0);
  await page.getByTestId("similar-detail-toggle").click();
  const panel = page.getByTestId("similar-detail-panel");
  const etf = panel.getByRole("switch", { name: "ETF 제외" });
  const etn = panel.getByRole("switch", { name: "ETN 제외" });
  await expect(etf).toHaveAttribute("aria-checked", "true");
  await expect(etn).toHaveAttribute("aria-checked", "true");
  await panel.getByRole("switch", { name: "우선주 제외" }).click();
  await expect.poll(() => seen.at(-1)?.filters?.exclude).toEqual(["etf", "preferred", "etn"]);
  await expect(page.getByTestId("similar-detail-badge")).toHaveText("1");
  await panel.getByRole("switch", { name: "우선주 제외" }).click();
  await expect(page.getByTestId("similar-detail-badge")).toHaveCount(0);
  await etf.click();
  await etn.click();
  await expect.poll(() => seen.at(-1)?.filters?.exclude).toEqual([]);
  await expect(etf).toHaveAttribute("aria-checked", "false");
  await panel.getByTestId("similar-same-dates-on").click();
  await expect.poll(() => seen.at(-1)?.filters?.sameDates).toBe(true);
  await expect(page.getByTestId("similar-detail-badge")).toHaveText("2");
  await panel.getByTestId("similar-scope-self").click();
  await expect(etf).toBeDisabled();
});

test("창 안에서 ?를 누르면 단축키가 열리고 Esc로 닫힌다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await openWithResults(page);
  await page.getByTestId("similar-window").focus();
  await page.keyboard.press("Shift+Slash");
  const help = page.getByRole("dialog", { name: "단축키", exact: true });
  await expect(help).toContainText("최근 5봉");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
});

for (const entry of [
  { name: "찾을 모양", id: "similar-library-popover", trigger: "similar-library-trigger" },
  { name: "찾는 조건", id: "similar-detail-panel", trigger: "similar-detail-toggle" },
  { name: "저장한 모양", id: "similar-save-drop", trigger: "similar-save-btn" },
]) {
  test(`${entry.name} 물방울은 창을 가리지 않고 열리고 초점을 받으며 Esc로 닫으면 단추로 돌아간다`, async ({ page, scenario }) => {
    setSamsungChart(scenario);
    scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
    scenario.on((url) => url.pathname.startsWith("/api/setup/similar-patterns/"), (req) => ({ body: { ...(req.postDataJSON() as SimilarPatternInput), updatedAt: 1794200000 } }));
    await openWithResults(page);
    const trigger = page.getByTestId(entry.trigger);
    await trigger.click();
    const drop = page.getByTestId(entry.id);
    await expect(drop).toBeVisible();
    await expect.poll(() => drop.evaluate((root) => root.contains(document.activeElement))).toBe(true);
    const [dropBox, listBox] = [await drop.boundingBox(), await page.getByTestId("similar-match-list").boundingBox()];
    expect(dropBox!.x >= listBox!.x + listBox!.width || dropBox!.x + dropBox!.width <= listBox!.x, JSON.stringify({ dropBox, listBox })).toBe(true);
    await page.keyboard.press("Escape");
    await expect(drop).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}

test("최소 폭에서 모든 목록 밀도마다 도구 줄·겹쳐 보기·사례 줄의 단추와 글자가 겹치거나 창 밖으로 잘리지 않는다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await page.goto("/chart");
  await openSimilarWindow(page);
  await page.getByTestId("similar-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
  await page.getByTestId("similar-window").evaluate((el) => {
    const host = el.closest<HTMLElement>("[data-window-kind]") ?? el;
    host.style.width = "300px";
  });
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    const clash = await page.getByTestId("similar-window").evaluate((win) => {
      const rectOf = (el: Element) => el.getBoundingClientRect();
      const shown = (els: Element[]) => els.filter((el) => rectOf(el).width > 0 && getComputedStyle(el).visibility !== "hidden");
      const groups: Record<string, Element[]> = {
        toolbar: shown([...win.querySelectorAll(".sim-results-bar button, .sim-list-count")]),
        stage: shown([...win.querySelectorAll('[data-testid="similar-stage"]')]),
        row: shown([...win.querySelectorAll('[data-case-index="0"] .sim-row-name, [data-case-index="0"] .sim-row-date, [data-case-index="0"] .sim-score, [data-case-index="0"] .sim-star-btn')]),
      };
      const winBox = rectOf(win);
      const report: Record<string, string[]> = {};
      for (const [name, els] of Object.entries(groups)) {
        const found: string[] = [];
        for (let i = 0; i < els.length; i++) {
          const a = rectOf(els[i]!);
          if (a.left < winBox.left - 0.5 || a.right > winBox.right + 0.5) found.push(`밖:${els[i]!.className}`);
          for (let j = i + 1; j < els.length; j++) {
            const b = rectOf(els[j]!);
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) found.push(`${els[i]!.className}|${els[j]!.className}`);
          }
        }
        report[name] = found;
      }
      return report;
    });
    expect(clash, density).toEqual({ toolbar: [], stage: [], row: [] });
  }
});
