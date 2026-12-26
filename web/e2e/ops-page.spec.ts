import type { Page } from "@playwright/test";
import type { OpsServiceSettings } from "../src/api/generated/contract/OpsServiceSettings";
import { toasts } from "./fixtures/toasts";
import { expect, fixedWait, test } from "./harness";
import { assertNoForbiddenCopy, OPS_GENERATED_AT, SAMPLE_OPS_STATUS, SAMPLE_SERVICE_SETTINGS, setupPublicOpsSession } from "./fixtures/operator/opsData";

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

const LEGAL_REFUSAL = "운영 주체 정보가 채워지기 전에는 가입 상한을 100 이상으로 올릴 수 없습니다";

async function openServiceControls(page: Page) {
  await page.goto("/ops");
  const section = page.getByRole("main", { name: "운영" }).getByRole("region", { name: "공개와 가입" });
  return {
    section,
    access: (name: string) => section.getByRole("radiogroup", { name: "방문자 공개 범위" }).getByRole("radio", { name, exact: true }),
    gate: (name: string) => section.getByRole("radiogroup", { name: "가입" }).getByRole("radio", { name, exact: true }),
    cap: section.getByRole("spinbutton", { name: "가입 상한" }),
    save: section.getByRole("button", { name: "저장" }),
  };
}

const settingsWith = (patch: Partial<OpsServiceSettings>): OpsServiceSettings => ({ ...SAMPLE_SERVICE_SETTINGS, ...patch });

test("운영자는 지금 공개 범위·가입 설정과 방문자 실시간 연결 수·상한을 본다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);

  await expect(controls.access("차트와 실시간")).toBeChecked();
  await expect(controls.gate("열림")).toBeChecked();
  await expect(controls.cap).toHaveValue("50");
  await expect(controls.section).toContainText("방문자 실시간 연결 12 / 200");
  await assertNoForbiddenCopy(page, controls.section);
});

test("연결 수를 모르면 알 수 없음으로 보이고 알 수 없는 항목에 센다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, visitors: { state: "unknown" } } } });
  const controls = await openServiceControls(page);

  await expect(controls.section).toContainText("방문자 실시간 연결 알 수 없음");
  await expect(page.getByRole("status", { name: "확인할 것" })).toContainText("알 수 없는 항목 5개");
});

test("가입 상한 0은 없음이 아니라 0으로 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, accounts: { ...SAMPLE_OPS_STATUS.accounts, limit: 0 } } } });
  await page.goto("/ops");

  await expect(page.getByRole("group", { name: "핵심 숫자" })).toContainText("가입 상한 0");
});

test("공개 범위를 고르면 곧바로 보이고 저장 중에는 막으며 서버가 돌려준 값을 쓰고 상태를 다시 읽는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);
  await expect(controls.access("차트와 실시간")).toBeChecked();
  const held = scenario.hold("/v1/ops/visitor-access");
  const statusReads = () => scenario.requests.filter((request) => new URL(request.url()).pathname === "/v1/ops/status").length;

  await controls.access("차트만").click();

  await expect(controls.access("차트만")).toBeChecked();
  await expect(controls.access("닫힘")).toBeDisabled();
  expect((await held.received).postDataJSON()).toEqual({ visitorAccess: "charts" });
  const before = statusReads();
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ visitorAccess: "charts" }) });
  held.reply({ body: settingsWith({ visitorAccess: "charts" }) });

  await expect(controls.access("닫힘")).toBeEnabled();
  await expect(controls.access("차트만")).toBeChecked();
  await expect.poll(statusReads).toBeGreaterThan(before);
  await expect(controls.section.getByRole("alert")).toHaveCount(0);
});

test("저장 전에 시작한 조회가 늦게 와도 저장한 값을 덮지 않는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/visitor-access", { body: settingsWith({ visitorAccess: "charts" }) });
  const controls = await openServiceControls(page);
  await expect(controls.access("차트와 실시간")).toBeChecked();
  const stale = scenario.hold("/v1/ops/service-settings");
  await page.clock.runFor(11_000);
  await stale.received;

  await controls.access("차트만").click();
  await expect(controls.access("닫힘")).toBeEnabled();
  stale.reply({ body: SAMPLE_SERVICE_SETTINGS });

  await fixedWait(page, 500, "늦게 온 옛 응답이 화면을 되돌리지 않는 것을 본다");
  await expect(controls.access("차트만")).toBeChecked();
});

test("저장에 실패하면 이전 값으로 돌아가고 이유를 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);
  await expect(controls.access("차트와 실시간")).toBeChecked();
  const held = scenario.hold("/v1/ops/visitor-access");

  await controls.access("닫힘").click();
  await expect(controls.access("닫힘")).toBeChecked();
  held.reply({ status: 503, body: { code: "writer_busy", message: "지금은 저장할 수 없습니다" } });

  await expect(controls.section.getByRole("alert")).toHaveText("저장하지 못했습니다. 지금은 저장할 수 없습니다");
  await expect(controls.access("차트와 실시간")).toBeChecked();
});

test("법정 고지 전에 상한 100 이상을 저장하면 거절 이유를 보이고 이전 상한으로 돌아간다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/signup", { status: 409, body: { code: "legal_not_ready", message: LEGAL_REFUSAL } });
  const controls = await openServiceControls(page);

  await controls.cap.fill("100");
  await controls.save.click();

  await expect(controls.section.getByRole("alert")).toHaveText(`저장하지 못했습니다. ${LEGAL_REFUSAL}`);
  await expect(controls.cap).toHaveValue("50");
});

test("가입을 멈추고 열며 상한을 저장한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const bodies: unknown[] = [];
  const saved = [SAMPLE_SERVICE_SETTINGS.signup];
  scenario.on("/v1/ops/signup", (request) => {
    const body = request.postDataJSON() as { signup?: "open" | "paused"; maxAccounts?: number };
    bodies.push(body);
    const last = saved.at(-1)!;
    saved.push({ gate: body.signup ?? last.gate, maxAccounts: body.maxAccounts ?? last.maxAccounts });
    return { body: settingsWith({ signup: saved.at(-1)! }) };
  });
  scenario.on("/v1/ops/service-settings", () => ({ body: settingsWith({ signup: saved.at(-1)! }) }));
  const controls = await openServiceControls(page);

  await controls.gate("멈춤").click();
  await expect(controls.gate("열림")).toBeEnabled();
  await expect(controls.gate("멈춤")).toBeChecked();
  await controls.gate("열림").click();
  await expect(controls.gate("멈춤")).toBeEnabled();
  await expect(controls.gate("열림")).toBeChecked();
  await controls.cap.fill("80");
  await controls.cap.press("Enter");

  await expect(controls.save).toBeEnabled();
  await expect(controls.cap).toHaveValue("80");
  expect(bodies).toEqual([{ signup: "paused" }, { signup: "open" }, { maxAccounts: 80 }]);
});

for (const text of ["", "-1", "1.5", "4294967296"]) {
  test(`가입 상한 "${text}"는 보내지 않고 입력 범위를 알린다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    const controls = await openServiceControls(page);

    await controls.cap.fill(text);
    await controls.save.click();

    await expect(controls.section.getByRole("alert")).toHaveText("0부터 4,294,967,295까지의 정수를 입력하세요");
    expect(scenario.requests.filter((request) => request.method() === "POST" && new URL(request.url()).pathname.startsWith("/v1/ops/"))).toEqual([]);
  });
}

test("설정을 받지 못해도 상태판은 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { status: 500, body: { code: "internal", message: "실패" } });
  const controls = await openServiceControls(page);

  await expect(controls.section).toContainText("공개와 가입 설정을 불러오지 못했습니다");
  await expect(page.getByRole("region", { name: "공용 자료" })).toBeVisible();
});

test("설정 조회가 404면 작업 영역으로 조용히 이동한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { status: 404, body: { code: "not_found", message: "없는 경로입니다" } });
  await page.goto("/ops");

  await expect(page).toHaveURL(/\/$/);
  await expect(toasts(page)).toHaveCount(0);
});
