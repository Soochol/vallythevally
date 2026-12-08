import type { FillDay } from "../src/api/generated/contract/FillDay";
import { findForbiddenPublicCopy } from "../src/lib/publicCopy";
import { FakeGateway, showGatewayMeta } from "./fixtures/gateway";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const RAW_ACCOUNT = "5000000100";
const ACCOUNT_TARGET = { broker: "kiwoom", brokerAccount: RAW_ACCOUNT } as const;

const KST_OFFSET_MS = 9 * 3_600_000;

function previousWeekdayKst(): string {
  const todayIso = new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
  let ms = Date.parse(`${todayIso}T00:00:00Z`) - 86_400_000;
  while (new Date(ms).getUTCDay() === 0 || new Date(ms).getUTCDay() === 6) {
    ms -= 86_400_000;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

const PAST_DAY_ISO = previousWeekdayKst();
const PAST_DAY_COMPACT = PAST_DAY_ISO.replaceAll("-", "");
const PAST_MONTH = PAST_DAY_ISO.slice(0, 7);
const PAST_DAY_START_MS = Date.parse(`${PAST_DAY_ISO}T09:00:00+09:00`);
const PAST_DAY_START_SEC = Math.floor(PAST_DAY_START_MS / 1000);

const SAMPLE_FILL_DAYS: readonly FillDay[] = [
  {
    day: PAST_DAY_COMPACT,
    items: [
      {
        orderNo: "B101",
        symbol: "005930",
        side: "buy",
        quantity: 20,
        price: 70_000,
        filledAtMs: PAST_DAY_START_MS + 5 * 60_000,
        venue: "krx",
      },
      {
        orderNo: "S101",
        symbol: "005930",
        side: "sell",
        quantity: 20,
        price: 72_000,
        filledAtMs: PAST_DAY_START_MS + 22 * 60_000,
        venue: "krx",
      },
    ],
  },
];

const SAMPLE_BARS = [
  { t: PAST_DAY_START_SEC + 300, o: 70_000, h: 70_300, l: 69_650, c: 70_100, v: 1_200 },
  { t: PAST_DAY_START_SEC + 360, o: 70_100, h: 71_400, l: 70_000, c: 71_200, v: 1_800 },
  { t: PAST_DAY_START_SEC + 420, o: 71_200, h: 71_600, l: 70_900, c: 71_500, v: 1_400 },
  { t: PAST_DAY_START_SEC + 1320, o: 71_500, h: 72_100, l: 71_400, c: 72_000, v: 2_000 },
];

async function startJournalGateway(): Promise<FakeGateway> {
  const gateway = await FakeGateway.start();
  gateway.accountTarget = ACCOUNT_TARGET;
  gateway.accountLabel = "주계좌";
  gateway.fillDays = SAMPLE_FILL_DAYS;
  return gateway;
}

test("공개 모드 매매 복기에서 지난 날 체결·WASM 포렌식·메모 저장·확정일 캐시 재사용과 금지 경로·본문 규칙을 확인한다", async ({ page, context, scenario }) => {
  const gateway = await startJournalGateway();
  const putPayloads: Array<{ readonly pathname: string; readonly body: string }> = [];
  try {
    scenario.publicMode.enable(SESSION);
    await showGatewayMeta(context, gateway.url);
    await gateway.routeApi(context);

    scenario.on((url) => url.pathname === "/api/bars/jump", (request) => {
      const url = new URL(request.url());
      const dateParam = url.searchParams.get("date") ?? "";
      const todayIso = new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam) || dateParam >= todayIso) {
        return {
          status: 400,
          body: { error: { code: "bad_request", message: `기준일은 오늘보다 이른 날이어야 합니다: ${dateParam}` } },
        };
      }
      return {
        body: {
          symbol: url.searchParams.get("symbol") ?? "005930",
          venue: url.searchParams.get("venue") ?? "combined",
          period: url.searchParams.get("period") ?? "1m",
          date: dateParam,
          bars: dateParam === PAST_DAY_ISO ? SAMPLE_BARS : [],
          nextBefore: null,
          unadjustedDays: [],
        },
      };
    });
    scenario.on((url) => url.pathname === "/api/symbols/005930", () => ({
      body: { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true },
    }));
    scenario.on((url) => url.pathname === "/api/symbols/005930/program-series", () => ({
      body: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: PAST_DAY_START_SEC + 240, netBuyAmountMillionWon: 80, netBuyQty: 1_000, buyAmountMillionWon: 120, sellAmountMillionWon: 40, programSharePct: 12 },
          { t: PAST_DAY_START_SEC + 420, netBuyAmountMillionWon: 240, netBuyQty: 3_000, buyAmountMillionWon: 300, sellAmountMillionWon: 60, programSharePct: 18 },
        ],
      },
    }));
    scenario.on((url) => url.pathname === "/api/symbols/005930/micro-events", () => ({
      body: { symbol: "005930", date: PAST_DAY_COMPACT, source: "collected", events: [] },
    }));

    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() === "PUT" && pathname.startsWith("/v1/documents/")) {
        putPayloads.push({ pathname, body: request.postData() ?? "" });
      }
    });

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/journal");

    await expect(page.getByTestId("journal-page")).toBeVisible();
    await expect(page.getByRole("group", { name: "기간 단위" })).toBeVisible();

    const periodGroup = page.getByRole("group", { name: "기간 단위" });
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
      (res) =>
        res.request().method() === "PUT" &&
        new URL(res.url()).pathname === `/v1/documents/journal/${PAST_MONTH}` &&
        res.status() === 200,
    );
    await memoInput.fill("첫 눌림 돌파 후 목표가 청산");
    await memoInput.blur();
    await putDone;

    const callsBeforeReload = gateway.calls("fills_range").length;
    await page.reload();
    await expect(page.getByRole("group", { name: "기간 단위" })).toBeVisible();
    await expect.poll(() => gateway.calls("fills_range").length).toBeGreaterThan(callsBeforeReload);
    const callsAfterReload = gateway.calls("fills_range").length;

    await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "일", exact: true }).click();
    await expect
      .poll(() => gateway.calls("fills_range").slice(callsAfterReload).some((call) => call.from === call.to))
      .toBe(true);
    await page.getByRole("button", { name: "이전 기간" }).click();
    await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
    await expect(page.getByTestId("journal-memo-input")).toHaveValue("첫 눌림 돌파 후 목표가 청산");
    expect(
      gateway
        .calls("fills_range")
        .slice(callsBeforeReload)
        .filter((call) => call.from <= PAST_DAY_COMPACT && call.to >= PAST_DAY_COMPACT),
    ).toEqual([]);

    await page.goto("/journal/analytics");
    await expect(page.getByTestId("journal-page")).toBeVisible();
    await expect(page.getByTestId("journal-no-keys")).toHaveCount(0);

    const operatorCalls = scenario.requests
      .map((req) => new URL(req.url()).pathname)
      .filter((pathname) => pathname.startsWith("/api/trading/executions"));
    expect(operatorCalls).toEqual([]);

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
      expect(body).not.toContain(RAW_ACCOUNT);
      expect(body).not.toContain("\"quantity\"");
    }

    const visibleText = await page.locator("body").innerText();
    expect(findForbiddenPublicCopy(visibleText)).toBeNull();
  } finally {
    await gateway.close();
  }
});

test("공용 시세 자료가 없는 날은 체결 목록을 유지하고 포렌식 패널에 자료 없음 안내를 보인다", async ({ page, context, scenario }) => {
  const gateway = await startJournalGateway();
  try {
    scenario.publicMode.enable(SESSION);
    await showGatewayMeta(context, gateway.url);
    await gateway.routeApi(context);

    scenario.on((url) => url.pathname === "/api/bars/jump", () => ({
      status: 404,
      body: { error: { code: "not_found", message: "자료 없음" } },
    }));
    scenario.on((url) => url.pathname === "/api/symbols/005930", () => ({
      body: { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true },
    }));
    scenario.on((url) => url.pathname === "/api/symbols/005930/program-series", () => ({
      status: 404,
      body: { error: { code: "not_found", message: "자료 없음" } },
    }));
    scenario.on((url) => url.pathname === "/api/symbols/005930/micro-events", () => ({
      status: 404,
      body: { error: { code: "not_found", message: "자료 없음" } },
    }));

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/journal");
    await expect(page.getByRole("group", { name: "기간 단위" })).toBeVisible();
    await page.getByRole("group", { name: "기간 단위" }).getByRole("button", { name: "일", exact: true }).click();
    await page.getByRole("button", { name: "이전 기간" }).click();
    await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
    await expect(page.getByTestId("journal-forensics-missing")).toHaveText("이 날의 시세 자료가 없어 분석을 보여 줄 수 없습니다");
    await expect(page.locator(".jrn-fills")).toContainText("70,000");
    await expect(page.locator(".jrn-fills")).toContainText("72,000");

    const visibleText = await page.locator("body").innerText();
    expect(findForbiddenPublicCopy(visibleText)).toBeNull();
  } finally {
    await gateway.close();
  }
});
