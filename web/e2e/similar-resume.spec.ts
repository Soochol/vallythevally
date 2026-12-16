import type { Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternMatchItem } from "../src/api/generated/PatternMatchItem";
import type { PatternSimilarRequest } from "../src/api/generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import { activateWindow, DEFAULT_LAYOUT_ID, expect, pickChartPeriod, test, withFirstChart, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

function setSamsungChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined", period: "D" }),
  });
}

function sampleBars(dates: readonly string[]): PatternBar[] {
  return dates.map((date, idx) => ({
    date,
    open: 59000 + idx * 300,
    high: 59800 + idx * 300,
    low: 58700 + idx * 300,
    close: 59500 + idx * 300,
    volume: 1200000 + idx * 50000,
    ma5: 59100 + idx * 250,
    ma20: 57500 + idx * 200,
    ma60: 55000 + idx * 100,
    atr20: 1100,
    vma20: 1000000,
  }));
}

function makeMatches(): PatternMatchItem[] {
  const items: { code: string; name: string; start: string; end: string; score: number }[] = [
    { code: "000660", name: "SK하이닉스", start: "2026-09-07", end: "2026-09-11", score: 89 },
    { code: "035420", name: "NAVER", start: "2026-08-10", end: "2026-08-14", score: 84 },
    { code: "005380", name: "현대차", start: "2026-07-06", end: "2026-07-10", score: 80 },
    { code: "051910", name: "LG화학", start: "2026-06-08", end: "2026-06-12", score: 78 },
    { code: "006400", name: "삼성SDI", start: "2026-05-11", end: "2026-05-15", score: 76 },
    { code: "035720", name: "카카오", start: "2026-04-06", end: "2026-04-10", score: 74 },
    { code: "000270", name: "기아", start: "2026-03-09", end: "2026-03-13", score: 72 },
    { code: "068270", name: "셀트리온", start: "2026-02-09", end: "2026-02-13", score: 70 },
  ];
  return items.map((m) => ({
    ...m,
    components: { body: m.score, tail: m.score - 2, gap: m.score - 4, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: sampleBars([m.start, m.end]),
    coreStartIndex: 0,
  }));
}

function makeResponse(req: PatternSimilarRequest): PatternSimilarResponse {
  const start = req.ref.kind === "bars" ? req.ref.start : "2026-11-02";
  const end = req.ref.kind === "bars" ? req.ref.end : "2026-11-06";
  const bars = sampleBars(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]);
  return {
    generation: 22,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start,
      end,
      barCount: 5,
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
    scanned: { total: 12000, passedFrame: 420, aboveMinScore: 8 },
    matches: makeMatches(),
    elapsedMs: 8,
    cached: false,
  };
}

async function openSimilarWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

test("사례 이동·주황 띠·이후 흐름·둘러보기 복귀 상태 머신과 Esc/[/]/B 단축키를 검증한다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  let searchCount = 0;
  scenario.on("/api/patterns/similar", (req) => {
    searchCount += 1;
    return { body: makeResponse(req.postDataJSON() as PatternSimilarRequest) };
  });

  await page.goto("/");
  await openSimilarWindow(page);

  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-result-count")).toContainText("닮은 사례 8");
  expect(searchCount).toBe(1);

  await page.locator('[data-case-key="000660@2026-09-11"]').click();

  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "case");
  await expect(page.getByTestId("similar-nav-pos")).toHaveText("1 / 8");
  await expect(page.getByTestId("similar-nav-info")).toContainText("SK하이닉스");
  await expect(page.getByTestId("similar-case-band")).toBeVisible();
  await expect(page.getByTestId("similar-case-tag")).toContainText("사례 1/8");
  await expect(page.getByTestId("similar-after-flow")).toBeVisible();
  await expect(page.getByTestId("similar-after-flow")).toContainText("이후 흐름");

  const chart = page.locator('[data-cell="cell-0"]');
  const box = await chart.boundingBox();
  if (!box) throw new Error("chart box missing");
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "case");

  await page.keyboard.press("]");
  await expect(page.getByTestId("similar-nav-pos")).toHaveText("2 / 8");
  await expect(page.getByTestId("similar-nav-info")).toContainText("NAVER");

  await page.keyboard.press("b");
  await expect(page.getByTestId("similar-nav-star")).toHaveAttribute("aria-pressed", "true");

  await pickChartPeriod(page, "주");
  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "free");
  await expect(page.getByTestId("similar-nav-resume")).toContainText("2/8로 돌아가기");
  await expect(page.getByTestId("similar-case-band")).toHaveCount(0);
  expect(searchCount).toBe(1);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "case");
  await expect(page.getByTestId("similar-nav-pos")).toHaveText("2 / 8");
  await expect(page.getByTestId("similar-case-band")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("similar-nav-bar")).toHaveCount(0);
  await expect(page.getByTestId("similar-ref-box")).toBeVisible();
  expect(searchCount).toBe(1);

  await activateWindow(page, "유사 패턴");
  await page.locator('[data-case-key="000660@2026-09-11"]').click();
  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "case");
  await pickChartPeriod(page, "주");
  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "free");
  await page.getByTestId("similar-nav-dismiss").click();
  await expect(page.getByTestId("similar-nav-bar")).toHaveCount(0);
  await expect(page.getByTestId("similar-result-count")).toContainText("닮은 사례 8");
});

test("새로고침 뒤에도 커서·스크롤 위치·북마크·사례 막대 상태가 복원된다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", (req) => ({
    body: makeResponse(req.postDataJSON() as PatternSimilarRequest),
  }));

  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-result-count")).toContainText("닮은 사례 8");

  await page.locator('[data-case-key="051910@2026-06-12"]').click();
  await page.getByTestId("similar-nav-star").click();
  await expect(page.getByTestId("similar-nav-pos")).toHaveText("4 / 8");

  const list = page.getByTestId("similar-match-list");
  await list.evaluate((el) => {
    el.scrollTop = 120;
    el.dispatchEvent(new Event("scroll"));
  });

  await page.reload();
  await expect(page.getByTestId("similar-window")).toBeVisible();
  await expect(page.getByTestId("similar-nav-bar")).toHaveAttribute("data-nav-kind", "case");
  await expect(page.getByTestId("similar-nav-pos")).toHaveText("4 / 8");
  await expect(page.getByTestId("similar-nav-star")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("similar-case-band")).toBeVisible();
  await expect(page.getByTestId("similar-after-flow")).toBeVisible();
  await expect
    .poll(() => page.getByTestId("similar-match-list").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
});
