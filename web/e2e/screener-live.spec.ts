import type { Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerLive } from "../src/api/generated/ScreenerLive";
import type { ScreenerResult } from "../src/api/generated/ScreenerResult";
import type { ScreenerLiveRequest } from "../src/api/generated/ScreenerLiveRequest";
import { readyStatus, resultRows } from "./fixtures/screener";
import { addCondition, expandEditor, savedEditor } from "./sentence-editor";
import { type Scenario, expect, pollSaved, test } from "./screener-harness";
import { openScreener, panel, results, rowOf, rows, runButton, savedTo } from "./screener-page";

const SCREEN: Screen = {
  id: "live-screen",
  name: "자동 갱신 조건식",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 }],
};

const kstSec = (isoKst: string) => Math.floor(Date.parse(`${isoKst}+09:00`) / 1_000);
const kstMs = (isoKst: string) => Date.parse(`${isoKst}+09:00`);

function parseLiveRequest(raw: string | null): ScreenerLiveRequest {
  const parsed: unknown = JSON.parse(raw ?? "{}");
  if (typeof parsed !== "object" || parsed === null || !("screen" in parsed)) {
    throw new Error("invalid ScreenerLiveRequest payload");
  }
  const known = "known" in parsed && typeof parsed.known === "string" ? parsed.known : null;
  return { screen: parsed.screen as Screen, known };
}

async function setupLive(scenario: Scenario, screener: { showStatus(s: ReturnType<typeof readyStatus>): void }, page: Page, startIsoKst: string) {
  await page.clock.install({ time: kstMs(startIsoKst) });
  screener.showStatus(readyStatus());
  scenario.documents.saveScreens({ screens: [SCREEN], revision: 1 });
  await page.goto("/");
  await openScreener(page);
  await expect(runButton(page)).toBeEnabled();
}

test.describe("장중 자동 갱신", () => {
  test.use({ clockStart: "20261109100000" });

  test("실행 토글은 중지 단추와 상태 글자를 유지하며 nextCheckAt에 따라 자동 갱신하고 중지 시 결과를 유지한다", async ({ scenario, screener, page }) => {
    await setupLive(scenario, screener, page, "2026-11-09T10:00:00");
    const requests: ScreenerLiveRequest[] = [];
    const withQuote = (result: ScreenerResult, code: string, close: number, changeRate: number): ScreenerResult => ({
      ...result,
      rows: result.rows.map((row) => (row.symbol === code ? { ...row, close, changeRate } : row)),
    });
    const firstResult = withQuote(resultRows([
      ["110030", "가상분할", "당일"],
      ["110040", "가상정지", "당일"],
    ]), "110030", 50_000, 0.5);
    const updatedResult = withQuote(resultRows([
      ["110030", "가상분할", "당일"],
      ["110040", "가상정지", "당일"],
      ["110050", "가상관리", "당일"],
    ]), "110030", 52_300, 4.6);
    scenario.on("/api/screener/live", (request) => {
      requests.push(parseLiveRequest(request.postData()));
      if (requests.length === 1) {
        return {
          body: {
            token: "0000000000000001.000000000000000a",
            cadence: "snapshot",
            nextCheckAt: kstSec("2026-11-09T10:00:31"),
            result: firstResult,
          } satisfies ScreenerLive,
        };
      }
      if (requests.length === 2) {
        return {
          body: {
            token: "0000000000000001.000000000000000a",
            cadence: "snapshot",
            nextCheckAt: kstSec("2026-11-09T10:01:01"),
            result: null,
          } satisfies ScreenerLive,
        };
      }
      return {
        body: {
          token: "0000000000000002.000000000000000b",
          cadence: "snapshot",
          nextCheckAt: kstSec("2026-11-09T10:01:31"),
          result: updatedResult,
        } satisfies ScreenerLive,
      };
    });

    await runButton(page).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(rowOf(page, "110030")).toContainText("50,000");
    await expect(rowOf(page, "110030")).toContainText("+0.50%");
    await expect(panel(page).getByRole("button", { name: "중지" })).toBeVisible();
    await expect(panel(page).getByRole("button", { name: "중지" })).toHaveAttribute("aria-pressed", "true");
    await expect(results(page).locator('[data-live-status="waiting"]')).toHaveText(/^\d+초 전$/);
    await expect(results(page).locator('[data-live-status="waiting"]')).toHaveAttribute("title", /^자동 갱신 · 자료 따라\(30초\) · 다음 약 \d+초$/);
    await expect(panel(page).getByRole("button", { name: "중지" }).locator(".animate-spin")).toHaveCount(0);
    expect(requests[0]?.known).toBeNull();

    await page.clock.fastForward(32_000);
    await pollSaved(() => requests.length).toBe(2);
    expect(requests[1]?.known).toBe("0000000000000001.000000000000000a");
    await expect(rows(page)).toHaveCount(2);

    await page.clock.fastForward(32_000);
    await pollSaved(() => requests.length).toBe(3);
    await expect(rows(page)).toHaveCount(3);
    await expect(rowOf(page, "110030")).toContainText("52,300");
    await expect(rowOf(page, "110030")).toContainText("+4.60%");
    await expect(rowOf(page, "110030")).not.toContainText("50,000");

    await panel(page).getByRole("button", { name: "중지" }).click();
    await expect(panel(page).getByRole("button", { name: "실행" })).toBeVisible();
    await expect(rows(page)).toHaveCount(3);

    await page.clock.fastForward(65_000);
    expect(requests.length).toBe(3);
  });

  test("탭을 숨기면 자동 갱신 요청을 멈추고 다시 보이면 즉시 한 번 확인한다", async ({ scenario, screener, page }) => {
    await setupLive(scenario, screener, page, "2026-11-09T10:00:00");
    let count = 0;
    const baseResult = resultRows([["110030", "가상분할", "당일"]]);
    scenario.on("/api/screener/live", () => {
      count += 1;
      return {
        body: {
          token: "0000000000000001.000000000000000a",
          cadence: "snapshot",
          nextCheckAt: kstSec("2026-11-09T10:00:31"),
          result: count === 1 ? baseResult : null,
        } satisfies ScreenerLive,
      };
    });

    await runButton(page).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(results(page).locator('[data-live-status="waiting"]')).toBeVisible();

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(results(page).locator('[data-live-status="paused_hidden"]')).toBeVisible();

    await page.clock.fastForward(90_000);
    expect(count).toBe(1);

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await pollSaved(() => count).toBe(2);
    await expect(results(page).locator('[data-live-status="waiting"]')).toBeVisible();
  });

  test("429 retryAt을 받으면 그 시각까지 대기한 뒤 자동 재개한다", async ({ scenario, screener, page }) => {
    await setupLive(scenario, screener, page, "2026-11-09T10:00:00");
    let count = 0;
    const baseResult = resultRows([["110030", "가상분할", "당일"]]);
    const retryAtSec = kstSec("2026-11-09T10:01:15");
    scenario.on("/api/screener/live", () => {
      count += 1;
      if (count === 1) {
        return {
          body: {
            token: "0000000000000001.000000000000000a",
            cadence: "snapshot",
            nextCheckAt: kstSec("2026-11-09T10:00:31"),
            result: baseResult,
          } satisfies ScreenerLive,
        };
      }
      if (count === 2) {
        return {
          status: 429,
          body: {
            error: {
              code: "kiwoom_unavailable",
              message: "요청이 너무 많습니다",
              reason: "rate_limited",
              retryAt: retryAtSec,
              manualActionRequired: false,
            },
          },
        };
      }
      return {
        body: {
          token: "0000000000000002.000000000000000a",
          cadence: "snapshot",
          nextCheckAt: kstSec("2026-11-09T10:01:45"),
          result: null,
        } satisfies ScreenerLive,
      };
    });

    await runButton(page).click();
    await expect(rows(page)).toHaveCount(1);

    await page.clock.fastForward(32_000);
    await pollSaved(() => count).toBe(2);
    await expect(results(page).locator('[data-live-status="backoff"]')).toHaveText(/^\d+초 뒤 재시도$/);
    await expect(results(page).locator('[data-live-status="backoff"]')).toHaveAttribute("title", "요청 대기: 요청이 너무 많습니다");
    await expect(rows(page)).toHaveCount(1);

    await page.clock.fastForward(20_000);
    expect(count).toBe(2);

    await page.clock.fastForward(26_000);
    await pollSaved(() => count).toBe(3);
    await expect(results(page).locator('[data-live-status="waiting"]')).toBeVisible();
  });

  test("조건식 편집 중에는 자동 갱신을 일시정지하고 저장하면 새 조건식으로 재개한다", async ({ scenario, screener, page }) => {
    await setupLive(scenario, screener, page, "2026-11-09T10:00:00");
    const requests: ScreenerLiveRequest[] = [];
    const baseResult = resultRows([["110030", "가상분할", "당일"]]);
    scenario.on("/api/screener/live", (request) => {
      requests.push(parseLiveRequest(request.postData()));
      return {
        body: {
          token: `000000000000000${requests.length}.000000000000000a`,
          cadence: "snapshot",
          nextCheckAt: requests.length === 1 ? kstSec("2026-11-09T10:00:31") : kstSec("2026-11-09T10:01:31"),
          result: baseResult,
        } satisfies ScreenerLive,
      };
    });

    await runButton(page).click();
    await expect(rows(page)).toHaveCount(1);
    expect(requests.length).toBe(1);

    await expandEditor(page);
    const dialog = page.getByRole("dialog", { name: "조건 편집 창" });
    await addCondition(dialog);
    await expect(panel(page).locator('[data-live-status="paused_dirty"]')).toContainText("편집 중 · 자동 갱신 일시정지");

    await page.clock.fastForward(60_000);
    expect(requests.length).toBe(1);

    const saved = savedTo(page, "/api/screens");
    await dialog.getByRole("button", { name: "저장" }).click();
    await saved;
    await savedEditor(dialog);

    await pollSaved(() => requests.length).toBe(2);
    expect(requests[1]?.known).toBeNull();
    expect(requests[1]?.screen.conditions.length).toBe(2);
  });

  test("신규 진입은 배지와 함께 맨 위에 오르고 이탈 종목은 제자리에 흐리게 남아 복귀하거나 이탈 제외로 일괄 제거된다", async ({ scenario, screener, page }) => {
    await setupLive(scenario, screener, page, "2026-11-09T10:00:00");
    let call = 0;
    const snap1 = resultRows([["110010", "가상전자", "당일"], ["110020", "가상화학", "당일"]]);
    const snap2 = resultRows([["110010", "가상전자", "당일"], ["110030", "가상분할", "당일"]]);
    const snap3 = resultRows([["110010", "가상전자", "당일"], ["110020", "가상화학", "당일"], ["110030", "가상분할", "당일"]]);
    const snap4 = resultRows([["110010", "가상전자", "당일"], ["110030", "가상분할", "당일"]]);
    scenario.on("/api/screener/live", () => {
      call += 1;
      if (call === 1) {
        return { body: { token: "0000000000000001.0000000000000001", cadence: "snapshot", nextCheckAt: kstSec("2026-11-09T10:00:15"), result: snap1 } satisfies ScreenerLive };
      }
      if (call === 2) {
        return { body: { token: "0000000000000002.0000000000000002", cadence: "snapshot", nextCheckAt: kstSec("2026-11-09T10:00:30"), result: snap2 } satisfies ScreenerLive };
      }
      if (call === 3) {
        return { body: { token: "0000000000000003.0000000000000003", cadence: "snapshot", nextCheckAt: kstSec("2026-11-09T10:00:45"), result: snap3 } satisfies ScreenerLive };
      }
      return { body: { token: "0000000000000004.0000000000000004", cadence: "snapshot", nextCheckAt: kstSec("2026-11-09T10:01:30"), result: snap4 } satisfies ScreenerLive };
    });

    await runButton(page).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(results(page).locator("[data-exited-bar]")).toHaveCount(0);

    await page.clock.fastForward(16_000);
    await pollSaved(() => call).toBe(2);
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).first()).toHaveAttribute("data-code", "110030");
    await expect(rows(page).first()).toHaveAttribute("data-diff", "entered");
    await expect(rows(page).first().locator("[data-new-badge]")).toHaveText("신규");
    await expect(results(page).locator('tr[data-code="110020"]')).toHaveAttribute("data-diff", "exited");
    await expect(results(page).locator("[data-diff-counts]")).toContainText("+1");
    await expect(results(page).locator("[data-diff-counts]")).toContainText("−1");
    await expect(results(page).locator("[data-exited-bar]")).toContainText("이탈 1종목");

    await page.clock.fastForward(16_000);
    await pollSaved(() => call).toBe(3);
    await expect(rows(page)).toHaveCount(3);
    await expect(results(page).locator('tr[data-code="110020"]')).not.toHaveAttribute("data-diff", "exited");
    await expect(results(page).locator("[data-exited-bar]")).toHaveCount(0);

    await page.clock.fastForward(16_000);
    await pollSaved(() => call).toBe(4);
    await expect(results(page).locator('tr[data-code="110020"]')).toHaveAttribute("data-diff", "exited");
    await results(page).locator("[data-exited-bar]").getByRole("button", { name: "이탈 제외", exact: true }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(results(page).locator('tr[data-code="110020"]')).toHaveCount(0);
    await expect(results(page).locator("[data-exited-bar]")).toHaveCount(0);
  });
});

test.describe("장 마감 뒤 08:00 자동 재개", () => {
  test.use({ clockStart: "20261109075900" });

  test("장 마감(nextCheckAt null)에는 정지하고 다음 장 08:00에 자동 재개한다", async ({ scenario, screener, page }) => {
    await setupLive(scenario, screener, page, "2026-11-09T07:59:00");
    const requests: ScreenerLiveRequest[] = [];
    const baseResult = resultRows([["110030", "가상분할", "당일"]]);
    scenario.on("/api/screener/live", (request) => {
      requests.push(parseLiveRequest(request.postData()));
      if (requests.length === 1) {
        return {
          body: {
            token: "0000000000000001.000000000000000a",
            cadence: "closed",
            nextCheckAt: null,
            result: baseResult,
          } satisfies ScreenerLive,
        };
      }
      return {
        body: {
          token: "0000000000000002.000000000000000b",
          cadence: "snapshot",
          nextCheckAt: kstSec("2026-11-09T08:00:31"),
          result: baseResult,
        } satisfies ScreenerLive,
      };
    });

    await runButton(page).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(results(page).locator('[data-live-status="closed"]')).toHaveText("장 마감");
    await expect(results(page).locator('[data-live-status="closed"]')).toHaveAttribute("title", "다음 장 08:00에 자동으로 다시 갱신합니다");
    await expect(panel(page).getByRole("button", { name: "중지" }).locator(".animate-spin")).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: "중지" })).toBeVisible();

    await page.clock.fastForward(30_000);
    expect(requests.length).toBe(1);

    await page.clock.fastForward(35_000);
    await pollSaved(() => requests.length).toBe(2);
    expect(requests[1]?.known).toBeNull();
    await expect(results(page).locator('[data-live-status="waiting"]')).toBeVisible();
  });
});
