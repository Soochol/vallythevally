import { toasts } from "./fixtures/toasts";
import { expect, test } from "./harness";
import { assertNoForbiddenCopy, OPS_GENERATED_AT, SAMPLE_OPS_STATUS, setupPublicOpsSession } from "./fixtures/operator/opsData";

const WRITE_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

test.use({ clockStart: "20261118093012" });

test("운영자 세션은 레일에서 운영 페이지를 열어 서비스 상태와 시세 수신 현황판을 읽기 전용으로 보고 금지어가 없다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.goto("/chart");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const opsLink = rail.getByRole("link", { name: "운영" });
  await expect(opsLink).toBeVisible();
  await opsLink.click();

  await expect(page).toHaveURL(/\/ops$/);
  const main = page.getByRole("main", { name: "운영" });
  await expect(main.getByRole("heading", { name: "운영", level: 1 })).toBeVisible();
  await expect(main.locator(".ops-updated")).toHaveText("09:30:12 갱신");

  for (const title of ["공용 자료", "실시간 허브", "스크리너 사본", "읽기 한도", "AI 보조"]) {
    await expect(main.getByRole("region", { name: title })).toBeVisible();
  }

  const attention = main.getByRole("status", { name: "확인할 것" });
  await expect(attention).toContainText("순위 자료가 늦습니다");
  await expect(attention).toContainText("실시간 가격 자료가 늦습니다");
  await expect(attention).toContainText("알 수 없는 항목 4개");

  const figures = main.getByRole("group", { name: "핵심 숫자" });
  await expect(figures).toContainText("정상");
  await expect(figures).toContainText("알 수 없음");
  await expect(figures).toContainText("가입 상한 100");

  const shared = main.getByRole("region", { name: "공용 자료" });
  await expect(shared).toContainText("원천 테마");
  await expect(shared).toContainText("30초 전");
  const warnAge = shared.locator('[data-warn="true"]', { hasText: "2분 전" });
  await expect(warnAge).toBeVisible();
  await expect(shared).toContainText("알 수 없음");

  await expect(shared.getByRole("row").nth(1)).toContainText("순위");
  const livePrice = shared.getByRole("row", { name: /실시간 가격/ });
  await expect(livePrice).toContainText("09:25:12");
  await expect(livePrice.locator('[data-warn="true"]')).toHaveText("5분 전");
  await expect(main.getByRole("region", { name: "실시간 허브" })).toContainText("25.5");

  await assertNoForbiddenCopy(page, main);

  await main.getByRole("tab", { name: "시세 수신 현황판" }).click();
  await expect(main.getByRole("table", { name: "키별 상태" })).toBeVisible();
  await expect(main.getByRole("region", { name: "디스크 사용량" })).toContainText("800 GB");

  await assertNoForbiddenCopy(page, main);

  await main.getByRole("tab", { name: "공지·메시지" }).click();
  await expect(main.getByRole("heading", { name: "공지 · 전체 메시지 발송" })).toBeVisible();
  await assertNoForbiddenCopy(page, main);

  await main.getByRole("tab", { name: "신고·제재" }).click();
  await expect(main.getByRole("heading", { name: "신고 검토" })).toBeVisible();
  await assertNoForbiddenCopy(page, main);

  const opsAndCollectorRequests = scenario.requests.filter((req) => {
    const { pathname } = new URL(req.url());
    return pathname.startsWith("/v1/ops/") || pathname.startsWith("/api/collector/");
  });
  expect(opsAndCollectorRequests.some((req) => new URL(req.url()).pathname === "/v1/ops/status")).toBe(true);
  expect(opsAndCollectorRequests.some((req) => new URL(req.url()).pathname === "/v1/ops/collector/status")).toBe(true);
  expect(opsAndCollectorRequests.some((req) => new URL(req.url()).pathname === "/v1/ops/collector/coverage")).toBe(true);
  expect(opsAndCollectorRequests.some((req) => new URL(req.url()).pathname === "/v1/ops/collector/disk")).toBe(true);
  expect(opsAndCollectorRequests.some((req) => new URL(req.url()).pathname === "/api/collector/access")).toBe(false);
  expect(opsAndCollectorRequests.filter((req) => WRITE_METHODS.has(req.method()))).toEqual([]);
});

test("장이 끝나 쉬는 실시간 가격은 늦음이 아니라 체결 없는 시간으로 보인다", async ({ page, scenario }) => {
  const resting = { kind: "live_price", asOf: OPS_GENERATED_AT - 10_800, tradingSecsSince: 2 } as const;
  setupPublicOpsSession(scenario, {
    roles: ["operator"],
    opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, sharedData: { state: "known", value: [resting] } } },
  });
  await page.goto("/ops");

  const main = page.getByRole("main", { name: "운영" });
  const livePrice = main.getByRole("region", { name: "공용 자료" }).getByRole("row", { name: /실시간 가격/ });
  await expect(livePrice).toContainText("3시간 전 · 체결 없는 시간");
  await expect(livePrice.locator('[data-warn="true"]')).toHaveCount(0);
  await expect(main.getByRole("status", { name: "확인할 것" })).not.toContainText("실시간 가격");
  await assertNoForbiddenCopy(page, main);
});

test("비운영자 세션은 레일에 운영이 없고 /ops 직접 접근은 없는 페이지처럼 작업 영역으로 이동한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: [] });
  await page.goto("/ops");

  await expect(page).toHaveURL(/\/$/);
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await expect(rail.getByRole("link", { name: "히트맵" })).toBeVisible();
  await expect(rail.getByRole("link", { name: "운영" })).toHaveCount(0);
  await expect(toasts(page)).toHaveCount(0);
  expect(scenario.requests.filter((req) => new URL(req.url()).pathname.startsWith("/v1/ops/"))).toEqual([]);
});

test("운영자 세션이라도 /v1/ops/status가 404면 토스트 없이 작업 영역으로 조용히 이동한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, {
    roles: ["operator"],
    opsStatusReply: { status: 404, body: { code: "not_found", message: "없는 경로입니다" } },
  });
  await page.goto("/ops");

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("navigation", { name: "상단 메뉴" })).toBeVisible();
  await expect(toasts(page)).toHaveCount(0);
});

test("시세 수신 현황판 탭에서 운영자 권한이 회수돼 /v1/ops/collector/*가 404를 돌려주면 작업 영역으로 이탈한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/collector/status", { status: 404, body: { code: "not_found", message: "없는 길입니다" } });
  scenario.reply("/v1/ops/collector/coverage", { status: 404, body: { code: "not_found", message: "없는 길입니다" } });
  scenario.reply("/v1/ops/collector/disk", { status: 404, body: { code: "not_found", message: "없는 길입니다" } });

  await page.goto("/ops");
  const main = page.getByRole("main", { name: "운영" });
  await expect(main.getByRole("region", { name: "공용 자료" })).toBeVisible();

  await main.getByRole("tab", { name: "시세 수신 현황판" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(toasts(page)).toHaveCount(0);
});

test("공개 모드 시스템 설정 대화상자는 시세 수신 현황판 메뉴를 숨기고 /api/collector/access를 부르지 않는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.goto("/chart");

  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: /화면 설정/ }).click();

  const dialog = page.getByRole("dialog", { name: "시스템 설정" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "화면" })).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "시세 수신 현황판" })).toHaveCount(0);
  expect(scenario.requests.filter((req) => new URL(req.url()).pathname === "/api/collector/access")).toEqual([]);
});
