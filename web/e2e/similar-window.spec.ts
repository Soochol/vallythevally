import type { Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternMatchItem } from "../src/api/generated/PatternMatchItem";
import type { PatternSimilarRequest } from "../src/api/generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import { DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";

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
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

test("유사 패턴 창을 열고 최근 5봉으로 검색해 기준 카드·사례 목록·펼친 견주기를 확인한다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    seen.push(body);
    return { body: makeSimilarResponse(MATCHES) };
  });

  await page.goto("/");
  await openSimilarWindow(page);

  await expect(page.getByTestId("similar-empty")).toBeVisible();
  await page.getByTestId("similar-empty-recent-5").click();

  await expect(page.getByTestId("similar-ref-card")).toBeVisible();
  await expect(page.getByTestId("similar-ref-card")).toContainText("삼성전자");
  await expect(page.getByTestId("similar-ref-card")).toContainText("정배열 5>20>60");
  await expect(page.getByTestId("similar-ref-flow")).toContainText("→");
  await expect(page.getByTestId("similar-result-count")).toHaveText("닮은 사례 2");

  const rows = page.getByTestId("similar-match-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("SK하이닉스");
  await expect(rows.nth(0)).toContainText("88");

  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("similar-row-expand")).toBeVisible();
  await expect(page.getByTestId("similar-row-expand")).toContainText("같은 ATR 눈금");
  await expect(page.getByTestId("similar-footer-pos")).toHaveText("2 / 2");

  await rows.nth(1).getByTestId("similar-row-star").click();
  await expect(page.getByTestId("similar-starred-filter")).toContainText("1");

  await page.getByTestId("similar-sort-recent").click();
  await expect(rows.nth(0)).toContainText("NAVER");
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("similar-footer-pos")).toHaveText("1 / 2");

  expect(seen.length).toBe(1);
  expect(seen[0]?.ref.kind).toBe("bars");
});

test("전면 토글·상세 필터 변경과 결과 0건 완화 단추가 즉시 재검색을 실행한다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    seen.push(body);
    if (body.filters?.vol === "spike" && body.filters?.dir === "all") {
      return { body: makeSimilarResponse([]) };
    }
    return { body: makeSimilarResponse(MATCHES) };
  });

  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);

  await page.getByTestId("similar-toggle-dtw").click();
  await expect.poll(() => seen.length).toBe(2);
  expect(seen[1]?.filters?.dtw).toBe(true);

  await page.getByTestId("similar-detail-toggle").click();
  await expect(page.getByTestId("similar-detail-panel")).toBeVisible();
  await page.getByTestId("similar-vol-spike").click();

  await expect(page.getByTestId("similar-detail-badge")).toHaveText("1");
  await expect(page.getByTestId("similar-zero-results")).toBeVisible();
  await expect(page.getByTestId("similar-relax-dir-most")).toBeVisible();

  await page.getByTestId("similar-relax-dir-most").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
  await expect(page.getByTestId("similar-detail-badge")).toHaveText("2");
  expect(seen.at(-1)?.filters?.dir).toBe("most");
});
