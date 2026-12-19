import type { Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import { DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;
const PATTERNS = "/v1/documents/similar_patterns";

function setSamsungChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined", period: "D" }) });
}

const bars = (dates: readonly string[]): PatternBar[] =>
  dates.map((date, idx) => ({ date, open: 59000 + idx * 300, high: 59900 + idx * 300, low: 58700 + idx * 300, close: 59600 + idx * 300, volume: 1200000 + idx * 40000, ma5: 59200 + idx * 250, ma20: 57600 + idx * 200, ma60: 55000 + idx * 100, atr20: 1100, vma20: 1000000 }));

function searchResponse(): PatternSimilarResponse {
  const refBars = bars(["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"]);
  const frame = { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" } as const;
  return {
    generation: 30,
    lastDay: "2026-10-30",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-10-26",
      end: "2026-10-30",
      barCount: 5,
      frame,
      features: refBars.map((_, i) => ({ body: 0.55, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0.2, ma5Dist: 0.3 + i * 0.1, ma20Dist: 1.5 + i * 0.1, dir: "up" as const })),
      bars: refBars,
      coreStartIndex: 0,
    },
    scanned: { total: 11000, passedFrame: 350, aboveMinScore: 1 },
    matches: [{ code: "000660", name: "SK하이닉스", start: "2026-09-07", end: "2026-09-11", score: 89, components: { body: 90, tail: 86, gap: 84, maPosition: null, volume: null }, dtwShift: 0, dirMismatches: 0, frame, bars: bars(["2026-09-07", "2026-09-11"]), coreStartIndex: 0 }],
    elapsedMs: 6,
    cached: false,
  };
}

async function openSimilarWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

test("공개 모드에서 검색한 패턴을 저장·목록·삭제하면 계정 문서 /v1/documents/similar_patterns로 간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: searchResponse() }));

  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-result-count")).toContainText("1건");

  await page.getByTestId("similar-save-btn").click();
  await page.getByTestId("similar-save-name").fill("공개 모드 눌림");
  await page.getByTestId("similar-save-submit").click();
  await expect(page.getByTestId("similar-save-modal")).toHaveCount(0);
  await expect(page.getByTestId("similar-library-trigger")).toContainText("저장된 패턴 1");

  const stored = scenario.publicMode.documents.read("similar_patterns", scenario.publicMode.documents.ids("similar_patterns")[0]!);
  expect(stored?.deleted).toBe(false);
  expect(stored?.body).toMatchObject({ name: "공개 모드 눌림", ref: { code: "005930" } });
  const id = stored!.id;
  expect(scenario.requests.filter((r) => r.method() === "PUT").map(pathOf)).toContain(`${PATTERNS}/${id}`);

  await page.getByTestId("similar-library-trigger").click();
  await expect(page.getByTestId(`similar-lib-card-${id}`)).toContainText("공개 모드 눌림");

  await page.getByTestId(`similar-lib-delete-${id}`).click();
  await expect(page.getByTestId(`similar-lib-card-${id}`)).toHaveCount(0);
  expect(scenario.publicMode.documents.read("similar_patterns", id)?.deleted).toBe(true);
  expect(scenario.requests.filter((r) => r.method() === "DELETE").map(pathOf)).toContain(`${PATTERNS}/${id}`);
  expect(scenario.requests.map(pathOf).filter((p) => p.startsWith("/api/setup/similar-patterns"))).toEqual([]);
});

test("공개 모드에서 검색 한도(429)에 걸리면 남은 시간을 세다가 0초가 되면 같은 검색을 다시 보낸다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  setSamsungChart(scenario);
  let calls = 0;
  const retryAt = Math.floor(scenario.now / 1000) + 5;
  scenario.on("/api/patterns/similar", () => {
    calls += 1;
    if (calls === 1) {
      return {
        status: 429,
        headers: { "retry-after": "4" },
        body: { error: { code: "kiwoom_unavailable", message: "유사 패턴 검색이 너무 잦습니다. 잠시 뒤 다시 검색하세요", reason: "rate_limited", retryAt, manualActionRequired: false } },
      };
    }
    return { body: searchResponse() };
  });

  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  const notice = page.getByTestId("similar-error");
  await expect(notice).toHaveText(/^유사 패턴 검색이 너무 잦습니다\. [1-8]초 뒤 다시 검색합니다$/);
  const first = Number(await notice.getAttribute("data-retry-seconds"));
  await expect.poll(async () => Number((await notice.getAttribute("data-retry-seconds")) ?? 0)).toBeLessThan(first);
  await expect(page.getByTestId("similar-result-count")).toContainText("1건", { timeout: 12_000 });
  await expect(notice).toHaveCount(0);
  expect(calls).toBe(2);
});
