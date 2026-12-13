import { findForbiddenPublicCopy } from "../src/lib/publicCopy";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { fillDaysAsked, kiwoomFillsOf, openDirectJournal } from "./fixtures/journal-direct";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import { ACCOUNT } from "./fixtures/vault-engine";
import { expect } from "./harness";

const TRADING_DAY_MORNING = new Date("2026-12-11T10:30:00+09:00");

test("공개 모드 매매 복기는 직결 엔진으로 지난 날 체결을 받아 WASM 포렌식·메모 저장을 하고 확정일 캐시를 다시 쓴다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  const day = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  const putPayloads: Array<{ readonly pathname: string; readonly body: string }> = [];
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = kiwoomFillsOf(day.fillDays);
  setupOperatorJournalRoutes(scenario, day);

  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "PUT" && pathname.startsWith("/v1/documents/")) {
      putPayloads.push({ pathname, body: request.postData() ?? "" });
    }
  });

  await page.setViewportSize({ width: 1600, height: 900 });
  await openDirectJournal(page, kiwoom);

  const periodGroup = page.getByRole("group", { name: "기간 단위" });
  await expect(periodGroup).toBeVisible();
  await periodGroup.getByRole("button", { name: "일", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간" }).click();
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");

  const forensicsPanel = page.getByTestId("journal-forensics-panel");
  await expect(forensicsPanel).toBeVisible();
  await expect(forensicsPanel).toContainText("체결 후 최대 상승");
  await expect(forensicsPanel).toContainText("+2.29%");
  await expect(forensicsPanel).toContainText("프로그램 순매수");
  await expect(forensicsPanel).toContainText("+160.0백만원");

  const memoInput = page.getByTestId("journal-memo-input");
  const putDone = page.waitForResponse(
    (res) => res.request().method() === "PUT" && new URL(res.url()).pathname === `/v1/documents/journal/${day.pastMonth}` && res.status() === 200,
  );
  await memoInput.fill("첫 눌림 돌파 후 목표가 청산");
  await memoInput.blur();
  await putDone;

  const askedBeforeReload = fillDaysAsked(kiwoom).length;
  await page.reload();
  await expect(periodGroup).toBeVisible();
  await expect.poll(() => fillDaysAsked(kiwoom).length).toBeGreaterThan(askedBeforeReload);
  await periodGroup.getByRole("button", { name: "일", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간" }).click();
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
  await expect(page.getByTestId("journal-memo-input")).toHaveValue("첫 눌림 돌파 후 목표가 청산");
  expect(fillDaysAsked(kiwoom).slice(askedBeforeReload)).not.toContain(day.pastDayCompact);

  await page.goto("/journal/analytics");
  await expect(page.getByTestId("journal-page")).toBeVisible();
  await expect(page.getByTestId("journal-no-keys")).toHaveCount(0);

  const operatorCalls = scenario.requests.map((req) => new URL(req.url()).pathname).filter((pathname) => pathname.startsWith("/api/trading/executions"));
  expect(operatorCalls).toEqual([]);
  expect(gateway.gatewayRequests).toEqual([]);

  const journalPuts = putPayloads.filter((entry) => entry.pathname.startsWith("/v1/documents/journal/"));
  expect(journalPuts.length).toBeGreaterThan(0);
  for (const { body } of journalPuts) {
    expect(body).not.toContain("\"price\"");
  }
  for (const { body } of putPayloads) {
    const parsed = JSON.parse(body) as { readVersion?: unknown };
    expect(typeof parsed.readVersion).toBe("number");
    expect(body).not.toContain("70000");
    expect(body).not.toContain("72000");
    expect(body).not.toContain(ACCOUNT);
    expect(body).not.toContain("\"quantity\"");
  }

  const visibleText = await page.locator("body").innerText();
  expect(findForbiddenPublicCopy(visibleText)).toBeNull();
});

test("공용 시세 자료가 없는 날은 체결 목록을 유지하고 포렌식 패널에 자료 없음 안내를 보인다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  const day = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = kiwoomFillsOf(day.fillDays);
  const missing = () => ({ status: 404, body: { error: { code: "not_found", message: "자료 없음" } } });
  scenario.on((url) => url.pathname === "/api/bars/jump", missing);
  scenario.on((url) => url.pathname === "/api/symbols/005930", () => ({
    body: { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true },
  }));
  scenario.on((url) => url.pathname === "/api/symbols/005930/program-series", missing);
  scenario.on((url) => url.pathname === "/api/symbols/005930/micro-events", missing);

  await page.setViewportSize({ width: 1600, height: 900 });
  await openDirectJournal(page, kiwoom);
  await expect(page.getByRole("group", { name: "기간 단위" })).toBeVisible();
  await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "일", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간" }).click();
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
  await expect(page.getByTestId("journal-forensics-missing")).toHaveText("이 날의 시세 자료가 없어 분석을 보여 줄 수 없습니다");
  await expect(page.locator(".jrn-fills")).toContainText("70,000");
  await expect(page.locator(".jrn-fills")).toContainText("72,000");

  const visibleText = await page.locator("body").innerText();
  expect(findForbiddenPublicCopy(visibleText)).toBeNull();
});
