import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternSimilarRequest } from "../src/api/generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import { installChartProbe } from "./chart-probe";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const SHOT_DIR = path.resolve("../target/similar-chart-shots");
const sceneBand = (page: Page): Locator => page.getByTestId("similar-chart-overlay");

type SelectionPoint = "left-edge" | "right-edge" | "body";

async function selectionPoint(page: Page, point: SelectionPoint): Promise<{ x: number; y: number }> {
  const span = await sceneBand(page).getAttribute("data-scene-selection");
  const [startIdx, endIdx] = (span ?? "").split("-").map(Number);
  const local = await page.evaluate(
    ([start, end, which]) => {
      const timeScale = window.chartProbe.chart.timeScale();
      const half = Math.max(3, timeScale.options().barSpacing * 0.45);
      const left = timeScale.logicalToCoordinate(start as never)! - half;
      const right = timeScale.logicalToCoordinate(end as never)! + half;
      return which === "left-edge" ? left : which === "right-edge" ? right : (left + right) / 2;
    },
    [startIdx, endIdx, point] as const,
  );
  const box = await page.locator('[data-cell="cell-0"]').boundingBox();
  if (!box) throw new Error("chart box missing");
  return { x: box.x + local, y: box.y + box.height * 0.4 };
}

function setSamsungChart(scenario: Scenario, period: "D" | "W" = "D") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined", period }),
  });
}

function addDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  return dt.toISOString().slice(0, 10);
}

function makeBarsFor(start: string, end: string): PatternBar[] {
  const mid = start < end ? addDays(start, 1) : start;
  const third = mid < end ? mid : start;
  return [
    { date: start, open: 59000, high: 59800, low: 58700, close: 59500, volume: 1200000, ma5: 59100, ma20: 57500, ma60: 55000, atr20: 1100, vma20: 1000000 },
    { date: third, open: 59500, high: 60400, low: 59300, close: 60200, volume: 1300000, ma5: 59400, ma20: 57700, ma60: 55200, atr20: 1100, vma20: 1020000 },
    { date: end, open: 60200, high: 61000, low: 60000, close: 60800, volume: 1400000, ma5: 59800, ma20: 58000, ma60: 55400, atr20: 1100, vma20: 1050000 },
  ];
}

function makeResponse(req: PatternSimilarRequest): PatternSimilarResponse {
  const start = req.ref.kind === "bars" ? req.ref.start : "2026-11-02";
  const end = req.ref.kind === "bars" ? req.ref.end : "2026-11-06";
  const bars = makeBarsFor(start, end);
  return {
    generation: 15,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start,
      end,
      barCount: bars.length,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: bars.map((_, i) => ({
        body: 0.5,
        upperTail: 0.1,
        lowerTail: 0.1,
        gap: 0,
        volRatio: 0.2,
        ma5Dist: 0.3 + i * 0.1,
        ma20Dist: 1.5 + i * 0.1,
        dir: "up" as const,
      })),
      bars,
      coreStartIndex: 0,
    },
    scanned: { total: 10000, passedFrame: 300, aboveMinScore: 1 },
    matches: [
      {
        code: "000660",
        name: "SK하이닉스",
        start: "2024-07-22",
        end: "2024-07-26",
        score: 86,
        components: { body: 88, tail: 85, gap: 82, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
        bars,
        coreStartIndex: 0,
      },
    ],
    elapsedMs: 5,
    cached: false,
  };
}

async function openSimilarWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

test("구간 선택 모드와 Shift+끌기로 검색하고 일반 끌기는 차트 스크롤을 유지한다", async ({ page, scenario }) => {
  setSamsungChart(scenario, "D");
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    seen.push(body);
    return { body: makeResponse(body) };
  });

  await page.addInitScript(installChartProbe);
  await page.goto("/");
  await openSimilarWindow(page);
  await activateWindowById(page, "cell-0");

  const chart = page.locator('[data-cell="cell-0"]');
  await expect(page.getByTestId("chart-similar-select-toggle")).toBeVisible();
  await expect(page.getByTestId("chart-similar-recent-5")).toHaveCount(0);
  await expect(page.getByTestId("similar-onboarding-pill")).toBeVisible();

  const box = await chart.boundingBox();
  if (!box) throw new Error("chart box missing");
  const y = box.y + box.height * 0.4;

  await page.mouse.move(box.x + box.width * 0.55, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("similar-onboarding-pill")).toBeHidden();
  expect(seen).toHaveLength(0);

  await page.getByTestId("chart-similar-select-toggle").click();
  await expect(page.getByTestId("chart-similar-select-toggle")).toHaveAttribute("aria-pressed", "true");

  await page.mouse.move(box.x + box.width * 0.5, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, y, { steps: 6 });
  await expect(sceneBand(page)).toHaveAttribute("data-scene-draft", "true");
  await expect(page.getByTestId("similar-sel-tag")).toBeVisible();
  await page.mouse.up();

  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0]?.ref.kind).toBe("bars");
  if (seen[0]?.ref.kind === "bars") {
    expect(seen[0].ref.code).toBe("005930");
    expect(seen[0].ref.start < seen[0].ref.end).toBe(true);
  }
  await expect(sceneBand(page)).toHaveAttribute("data-scene-selection", /^\d+-\d+$/);
  await expect(sceneBand(page)).not.toHaveAttribute("data-scene-draft", "true");
  await expect(page.getByTestId("similar-sel-tag")).toHaveCount(0);
  await expect(page.getByTestId("chart-similar-select-toggle")).toHaveAttribute("aria-pressed", "false");
  mkdirSync(SHOT_DIR, { recursive: true });
  await chart.screenshot({ path: path.join(SHOT_DIR, "reference-box-after-select.png") });

  await page.getByTestId("chart-similar-select-toggle").click();
  await expect(page.getByTestId("chart-similar-select-toggle")).toHaveAttribute("aria-pressed", "true");
  const rightEdge = await selectionPoint(page, "right-edge");
  await page.mouse.move(rightEdge.x, rightEdge.y);
  await expect(chart).toHaveAttribute("data-similar-cursor", "resize");
  await page.mouse.down();
  await page.mouse.move(rightEdge.x + 28, rightEdge.y, { steps: 6 });
  await expect(sceneBand(page)).toHaveAttribute("data-scene-draft", "true");
  await page.mouse.up();

  await expect.poll(() => seen.length).toBe(2);
  if (seen[0]?.ref.kind === "bars" && seen[1]?.ref.kind === "bars") {
    expect(seen[1].ref.start).toBe(seen[0].ref.start);
    expect(seen[1].ref.end > seen[0].ref.end).toBe(true);
  }
  await expect(page.getByTestId("similar-prev-search")).toHaveCount(0);
  await expect(page.getByTestId("chart-similar-select-toggle")).toHaveAttribute("aria-pressed", "false");

  await page.getByTestId("chart-similar-select-toggle").click();
  await expect(sceneBand(page)).not.toHaveAttribute("data-scene-draft", "true");
  const body = await selectionPoint(page, "body");
  await page.mouse.move(body.x, body.y);
  await expect(chart).toHaveAttribute("data-similar-cursor", "move");
  await page.mouse.down();
  await expect(chart).toHaveAttribute("data-similar-cursor", "grabbing");
  await page.mouse.move(body.x - 36, body.y, { steps: 6 });
  await page.mouse.up();
  await expect(chart).not.toHaveAttribute("data-similar-cursor", /.+/);

  await expect.poll(() => seen.length).toBe(3);
  if (seen[1]?.ref.kind === "bars" && seen[2]?.ref.kind === "bars") {
    expect(seen[2].ref.start < seen[1].ref.start).toBe(true);
    expect(seen[2].ref.end < seen[1].ref.end).toBe(true);
  }
  await expect(page.getByTestId("similar-prev-search")).toHaveCount(0);
  await expect(page.getByTestId("chart-similar-select-toggle")).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.72, y, { steps: 10 });
  await expect(page.getByTestId("similar-sel-tag")).toContainText("3~15봉");
  await page.mouse.up();
  await page.keyboard.up("Shift");

  await expect.poll(() => seen.length).toBe(4);
  await expect(page.getByTestId("similar-prev-search")).toBeVisible();
});

test("주봉에서 구간 선택을 시도하면 안내 토스트만 띄우고 검색하지 않는다", async ({ page, scenario }) => {
  setSamsungChart(scenario, "W");
  let count = 0;
  scenario.on("/api/patterns/similar", () => {
    count += 1;
    return { body: makeResponse({ ref: { kind: "bars", code: "005930", start: "2026-11-02", end: "2026-11-06" } }) };
  });

  await page.goto("/");
  await openSimilarWindow(page);
  await activateWindowById(page, "cell-0");

  await page.getByTestId("chart-similar-select-toggle").click();
  const chart = page.locator('[data-cell="cell-0"]');
  const box = await chart.boundingBox();
  if (!box) throw new Error("chart box missing");
  const y = box.y + box.height * 0.4;

  await page.mouse.move(box.x + box.width * 0.5, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, y, { steps: 5 });
  await page.mouse.up();

  await expect(page.getByRole("status").filter({ hasText: "구간 선택은 일봉에서 해요" })).toBeVisible();
  expect(count).toBe(0);
});
