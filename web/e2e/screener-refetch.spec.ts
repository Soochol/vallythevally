import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerStatus } from "../src/api/generated/ScreenerStatus";
import { EMPTY_REFETCH_STATUS } from "../src/lib/screener";
import { highResult, readyStatus, resultRows } from "./fixtures/screener";
import { expect, test } from "./screener-harness";
import { openDataStorageSettings, openScreener, panel, results, rows, runButton, storageSection, systemSettingsDialog, updateBand } from "./screener-page";

const SCREEN: Screen = {
  id: "refetch-e2e",
  name: "수정 이력 자동 복구",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", field: "high", n: 60, recentBars: 5 }],
};

test("수정주가 감지 시 refetch_started 안내와 Refetch 진행 바가 뜨고 완료 후 1회 자동 재실행으로 결과를 표시한다", async ({ scenario, page }) => {
  scenario.documents.saveScreens({ screens: [SCREEN], revision: 1 });
  let phase: "ready" | "refetching" | "recovered" = "ready";
  let runCalls = 0;

  const statusOf = (): ScreenerStatus => {
    const base = readyStatus();
    if (phase === "refetching") {
      return {
        ...base,
        update: { phase: "refetch", done: 0, total: 1, error: null, full: false, origin: "auto_refetch" },
        refetch: { ...EMPTY_REFETCH_STATUS, pendingCount: 1, pendingSample: ["110030"] },
      };
    }
    return base;
  };

  scenario.on("/api/screener/status", () => ({ body: statusOf() }));
  scenario.on("/api/screener/live", () => {
    runCalls += 1;
    if (phase === "ready") {
      phase = "refetching";
      return {
        status: 409,
        body: {
          error: {
            code: "screener_not_ready",
            reason: "refetch_started",
            message: "수정 이력 확인이 필요한 종목(110030)을 감지해 확정 이력 업데이트를 자동으로 시작했습니다. 끝나면 다시 실행하세요",
            retryAt: null,
            manualActionRequired: false,
          },
        },
      };
    }
    return { body: { token: "0000000000000001.0000000000000001", cadence: "closed", nextCheckAt: null, result: highResult() } };
  });

  await page.goto("/");
  await openScreener(page);
  await expect(runButton(page)).toBeEnabled();

  await runButton(page).click();
  await expect(updateBand(page)).toContainText("자동 · 수정 이력 다시 받기");
  await expect(panel(page)).toContainText("수정 이력 업데이트를 자동으로 시작했습니다");
  await expect(panel(page)).not.toContainText("수집 중 자료가 바뀌었습니다");
  await expect(runButton(page)).toHaveAccessibleName("중지");

  phase = "recovered";
  await expect(updateBand(page)).toBeHidden();
  await expect(rows(page)).toHaveCount(highResult().rows.length);
  expect(runCalls).toBe(2);
});

test("재조회 후 불일치 지속 종목은 비차단 Amber 스트립으로 알리고 나머지 정상 결과를 표시한다", async ({ scenario, screener, page }) => {
  scenario.documents.saveScreens({ screens: [SCREEN], revision: 1 });
  const mismatchStatus: ScreenerStatus = {
    ...readyStatus(),
    unconfirmed: 1,
    refetch: {
      ...EMPTY_REFETCH_STATUS,
      persistentMismatchCount: 1,
      persistentMismatches: [
        { symbol: "110030", name: "가상분할", observedDay: "2026-11-09", basePrice: 27_187, storedClose: 54_375, attempts: 1, lastCheckedAt: 1_794_186_001 },
      ],
    },
  };
  screener.showStatus(mismatchStatus);
  screener.showResult(
    resultRows(
      [["110010", "가상전자", "당일"], ["110020", "가상화학", "당일"]],
      { asOf: "2026-11-09", universe: 3, excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 1 } },
    ),
  );
  let manualUpdates = 0;
  scenario.on("/api/screener/update", () => {
    manualUpdates += 1;
    return { body: readyStatus() };
  });

  await page.goto("/");
  await openScreener(page);
  await expect(updateBand(page)).toBeHidden();
  await expect(panel(page).getByLabel("KRX 일봉 저장소")).toHaveCount(0);
  await openDataStorageSettings(page);
  await expect(storageSection(page)).toContainText("확인 안 됨 1종목 (불일치 지속 1종목)");
  await page.keyboard.press("Escape");
  await expect(systemSettingsDialog(page)).toBeHidden();

  await runButton(page).click();
  await expect(rows(page)).toHaveCount(2);
  const strip = results(page).locator("[data-refetch-mismatch]");
  await expect(strip).toBeVisible();
  await expect(strip).toContainText("수정 이력 불일치 지속 1종목 제외 (110030 가상분할)");
  await strip.getByRole("button", { name: "다시 확인" }).click();
  await expect.poll(() => manualUpdates).toBe(1);
});

test("대량 감지로 자동 업데이트가 억제된 경우 UpdateBand와 경고 영역에서 지금 업데이트로 복구할 수 있다", async ({ scenario, screener, page }) => {
  scenario.documents.saveScreens({ screens: [SCREEN], revision: 1 });
  const pendingStatus: ScreenerStatus = {
    ...readyStatus(),
    refetch: {
      ...EMPTY_REFETCH_STATUS,
      pendingCount: 25,
      pendingSample: ["110010", "110020", "110030"],
    },
  };
  screener.showStatus(pendingStatus);
  screener.updateTo(readyStatus());
  screener.showResult(highResult());

  await page.goto("/");
  await openScreener(page);
  await expect(updateBand(page)).toContainText("수정 이력 확인이 필요합니다 (25종목)");
  await expect(updateBand(page)).toContainText("20종목을 넘어 자동 업데이트를 건너뛰었습니다");
  await expect(runButton(page)).toBeDisabled();

  await updateBand(page).getByRole("button", { name: "지금 업데이트" }).click();
  await expect(updateBand(page)).toBeHidden();
  await expect(runButton(page)).toBeEnabled();
  await runButton(page).click();
  await expect(rows(page)).toHaveCount(highResult().rows.length);
});
