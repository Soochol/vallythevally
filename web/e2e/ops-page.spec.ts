import type { Locator, Page } from "@playwright/test";
import type { OpsServiceSettings } from "../src/api/generated/contract/OpsServiceSettings";
import { toasts } from "./fixtures/toasts";
import { expect, fixedWait, test } from "./harness";
import { assertNoForbiddenCopy, OPS_GENERATED_AT, OPS_TRAFFIC_GAP, OPS_TRAFFIC_HUB_SILENT, SAMPLE_OPS_STATUS, SAMPLE_SERVICE_SETTINGS, sampleOpsTraffic, setupPublicOpsSession } from "./fixtures/operator/opsData";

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
  const section = page.getByRole("main", { name: "운영" }).getByRole("region", { name: "서비스 설정" });
  const signup = section.getByRole("form", { name: "가입 상한" });
  const realtime = section.getByRole("form", { name: "실시간 연결" });
  const feed = section.getByRole("form", { name: "실시간 허브 한도" });
  const calls = section.getByRole("form", { name: "AI 사용 횟수" });
  const mail = section.getByRole("form", { name: "로그인 메일" });
  return {
    section,
    access: (name: string) => section.getByRole("radiogroup", { name: "방문자 공개 범위" }).getByRole("radio", { name, exact: true }),
    gate: (name: string) => section.getByRole("radiogroup", { name: "가입" }).getByRole("radio", { name, exact: true }),
    cap: signup.getByRole("spinbutton", { name: "가입 상한" }),
    save: signup.getByRole("button", { name: "저장" }),
    limit: realtime.getByRole("spinbutton", { name: "실시간 연결 상한" }),
    share: realtime.getByRole("spinbutton", { name: "방문자 몫" }),
    saveLimits: realtime.getByRole("button", { name: "저장" }),
    unapplied: realtime.getByRole("status"),
    assist: (name: string) => section.getByRole("radiogroup", { name: "AI 보조" }).getByRole("radio", { name, exact: true }),
    budget: section.getByRole("textbox", { name: "AI 하루 예산(달러)" }),
    saveBudget: section.getByRole("form", { name: "AI 하루 예산" }).getByRole("button", { name: "저장" }),
    feed,
    calls,
    mail,
    visitorSymbols: feed.getByRole("spinbutton", { name: "방문자 종목 한도" }),
    perAddress: feed.getByRole("spinbutton", { name: "같은 주소의 방문자 연결" }),
    perAccount: feed.getByRole("spinbutton", { name: "계정당 실시간 연결" }),
    dayCalls: calls.getByRole("spinbutton", { name: "계정별 AI 하루 횟수" }),
    monthCalls: calls.getByRole("spinbutton", { name: "계정별 AI 한 달 횟수" }),
    mailDaily: mail.getByRole("spinbutton", { name: "로그인 메일 하루 발송 수" }),
    saveFeed: feed.getByRole("button", { name: "저장" }),
    saveCalls: calls.getByRole("button", { name: "저장" }),
    saveMail: mail.getByRole("button", { name: "저장" }),
  };
}

const settingsWith = (patch: Partial<OpsServiceSettings>): OpsServiceSettings => ({ ...SAMPLE_SERVICE_SETTINGS, ...patch });

test("운영자는 지금 서비스 설정과 실시간 연결 수·상한·거절 수를 보고 고른 적 없는 상한은 허브가 쓰는 값으로 채워진다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);

  await expect(controls.access("차트와 실시간")).toBeChecked();
  await expect(controls.gate("열림")).toBeChecked();
  await expect(controls.cap).toHaveValue("50");
  await expect(controls.section).toContainText("실시간 연결 41 / 300 · 거절 5");
  await expect(controls.section).toContainText("방문자 실시간 연결 12 / 200 · 거절 2");
  await expect(controls.limit).toHaveValue("300");
  await expect(controls.share).toHaveValue("200");
  await expect(controls.unapplied).toHaveCount(0);
  await assertNoForbiddenCopy(page, controls.section);
});

test("연결 수를 모르면 알 수 없음으로 보이고 알 수 없는 항목에 센다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, connections: { state: "unknown" }, visitors: { state: "unknown" } } } });
  const controls = await openServiceControls(page);

  await expect(controls.section).toContainText("방문자 실시간 연결 알 수 없음");
  await expect(controls.limit).toHaveValue("");
  await expect(controls.share).toHaveValue("");
  await expect(page.getByRole("status", { name: "확인할 것" })).toContainText("알 수 없는 항목 6개");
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

const assistStatus = (enabled: boolean, dailyBudgetMicros: number) => ({
  ...SAMPLE_OPS_STATUS,
  assist: { ...SAMPLE_OPS_STATUS.assist, enabled, dailyBudgetMicros: { state: "known" as const, value: dailyBudgetMicros } },
});
const assistSettings = (enabled: boolean, dailyBudgetMicros: number) => settingsWith({ assist: { ...SAMPLE_SERVICE_SETTINGS.assist, enabled, dailyBudgetMicros } });

test("AI 보조를 끄면 꺼짐과 오늘 비용·하루 예산이 함께 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);
  await expect(controls.assist("켜짐")).toBeChecked();
  await expect(controls.budget).toHaveValue("10");
  await expect(controls.section).toContainText("오늘 비용 $0.1250 / 하루 예산 $10.00");
  const held = scenario.hold("/v1/ops/assist");

  await controls.assist("꺼짐").click();

  expect((await held.received).postDataJSON()).toEqual({ enabled: false });
  await expect(controls.assist("꺼짐")).toBeChecked();
  await expect(controls.assist("켜짐")).toBeDisabled();
  scenario.reply("/v1/ops/status", { body: assistStatus(false, 10_000_000) });
  scenario.reply("/v1/ops/service-settings", { body: assistSettings(false, 10_000_000) });
  held.reply({ body: assistSettings(false, 10_000_000) });

  await expect(controls.assist("켜짐")).toBeEnabled();
  await expect(controls.assist("꺼짐")).toBeChecked();
  await expect(page.getByRole("group", { name: "핵심 숫자" })).toContainText("$0.1250꺼짐 · 하루 예산 $10.00");
  const assist = page.getByRole("region", { name: "AI 보조", exact: true });
  await expect(assist).toContainText("꺼짐");
  await expect(assist).toContainText("$0.1250");
  await expect(assist).toContainText("$10.00");
  await assertNoForbiddenCopy(page, controls.section);
});

test("하루 예산을 달러로 저장하면 마이크로달러로 보내고 새 예산을 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);
  await expect(controls.budget).toHaveValue("10");
  const held = scenario.hold("/v1/ops/assist");

  await controls.budget.fill("2.5");
  await controls.saveBudget.click();

  expect((await held.received).postDataJSON()).toEqual({ dailyBudgetMicros: 2_500_000 });
  scenario.reply("/v1/ops/status", { body: assistStatus(true, 2_500_000) });
  scenario.reply("/v1/ops/service-settings", { body: assistSettings(true, 2_500_000) });
  held.reply({ body: assistSettings(true, 2_500_000) });

  await expect(controls.saveBudget).toBeEnabled();
  await expect(controls.budget).toHaveValue("2.5");
  await expect(controls.section).toContainText("오늘 비용 $0.1250 / 하루 예산 $2.50");
});

for (const text of ["", "0", "101", "1.0000001", "abc"]) {
  test(`하루 예산 "${text}"는 보내지 않고 입력 범위를 알린다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    const controls = await openServiceControls(page);

    await controls.budget.fill(text);
    await controls.saveBudget.click();

    await expect(controls.section.getByRole("alert")).toHaveText("0보다 크고 100 이하인 금액을 소수점 여섯 자리까지 입력하세요");
    expect(scenario.requests.filter((request) => request.method() === "POST" && new URL(request.url()).pathname.startsWith("/v1/ops/"))).toEqual([]);
  });
}

test("서버가 AI 설정 저장을 거절하면 이유를 보이고 이전 값으로 돌아간다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const message = "하루 예산은 0달러보다 크고 100달러 이하여야 합니다";
  scenario.reply("/v1/ops/assist", { status: 400, body: { code: "assist_budget_out_of_range", message } });
  const controls = await openServiceControls(page);

  await controls.budget.fill("50");
  await controls.saveBudget.click();

  await expect(controls.section.getByRole("alert")).toHaveText(`저장하지 못했습니다. ${message}`);
  await expect(controls.budget).toHaveValue("10");
});

test("공급자 키가 없으면 AI 보조를 켤 수 없고 이유를 보이며 예산은 바꿀 수 있다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: assistStatus(false, 10_000_000) } });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ assist: { ...SAMPLE_SERVICE_SETTINGS.assist, enabled: false, keyConfigured: false } }) });
  const controls = await openServiceControls(page);

  await expect(controls.assist("꺼짐")).toBeChecked();
  await expect(controls.assist("켜짐")).toBeDisabled();
  await expect(controls.section).toContainText("공급자 키가 없어 켤 수 없습니다");
  await expect(controls.budget).toBeEnabled();
  await assertNoForbiddenCopy(page, controls.section);
});

const statusWithLimits = (connections: number, visitors: number) => ({
  ...SAMPLE_OPS_STATUS,
  connections: { state: "known" as const, value: { connections: 41, limit: connections, rejected: 5 } },
  visitors: { state: "known" as const, value: { connections: 12, limit: visitors, rejected: 2 } },
});

test("실시간 상한과 방문자 몫을 한 번에 저장하면 둘을 함께 보내고 새 상한을 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const chosen = { maxConnections: 500, maxVisitorConnections: 250 };
  const controls = await openServiceControls(page);
  await expect(controls.limit).toHaveValue("300");
  const held = scenario.hold("/v1/ops/realtime-limits");

  await controls.limit.fill("500");
  await controls.share.fill("250");
  await controls.saveLimits.click();

  expect((await held.received).postDataJSON()).toEqual(chosen);
  await expect(controls.saveLimits).toBeDisabled();
  scenario.reply("/v1/ops/status", { body: statusWithLimits(500, 250) });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ realtimeLimits: chosen }) });
  held.reply({ body: settingsWith({ realtimeLimits: chosen }) });

  await expect(controls.saveLimits).toBeEnabled();
  await expect(controls.limit).toHaveValue("500");
  await expect(controls.share).toHaveValue("250");
  await expect(controls.section).toContainText("실시간 연결 41 / 500 · 거절 5");
  await expect(controls.section).toContainText("방문자 실시간 연결 12 / 250 · 거절 2");
  await expect(controls.unapplied).toHaveCount(0);
  await expect(controls.section.getByRole("alert")).toHaveCount(0);
});

test("저장한 상한이 허브에 아직 없으면 적용 대기를 알리고 적용되면 거둔다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ realtimeLimits: { maxConnections: 500, maxVisitorConnections: 200 } }) });
  const controls = await openServiceControls(page);

  await expect(controls.limit).toHaveValue("500");
  await expect(controls.unapplied).toHaveText("아직 적용되지 않았습니다. 1분 안에 다시 적용합니다");
  await assertNoForbiddenCopy(page, controls.section);

  scenario.reply("/v1/ops/status", { body: statusWithLimits(500, 200) });
  await page.clock.runFor(11_000);

  await expect(controls.unapplied).toHaveCount(0);
});

test("허브가 응답하지 않으면 저장한 상한이 적용됐는지 알 수 없다고 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, connections: { state: "unknown" }, visitors: { state: "unknown" } } } });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ realtimeLimits: { maxConnections: 500, maxVisitorConnections: 200 } }) });
  const controls = await openServiceControls(page);

  await expect(controls.limit).toHaveValue("500");
  await expect(controls.unapplied).toHaveText("적용됐는지 알 수 없습니다. 실시간 허브가 응답하면 저장한 값을 적용합니다");
  await assertNoForbiddenCopy(page, controls.section);
});

for (const [limit, share] of [["1001", "10"], ["20", "20"], ["20", "0"], ["", "10"]] as const) {
  test(`실시간 상한 "${limit}"과 방문자 몫 "${share}"은 보내지 않고 입력 범위를 알린다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    const controls = await openServiceControls(page);
    await expect(controls.limit).toHaveValue("300");

    await controls.limit.fill(limit);
    await controls.share.fill(share);
    await controls.saveLimits.click();

    await expect(controls.section.getByRole("alert")).toHaveText("방문자 몫은 1 이상이고 전체 상한보다 작아야 하며, 전체 상한은 1,000까지입니다");
    expect(scenario.requests.filter((request) => request.method() === "POST" && new URL(request.url()).pathname.startsWith("/v1/ops/"))).toEqual([]);
  });
}

test("상한 저장이 거절되면 이전 값으로 돌아가고 이유를 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const message = "실시간 허브의 지금 상한을 읽지 못해 저장하지 않았습니다. 잠시 뒤 다시 시도해 주세요";
  scenario.reply("/v1/ops/realtime-limits", { status: 503, body: { code: "hub_limits_unreadable", message } });
  const controls = await openServiceControls(page);
  await expect(controls.limit).toHaveValue("300");

  await controls.limit.fill("500");
  await controls.share.fill("250");
  await controls.saveLimits.click();

  await expect(controls.section.getByRole("alert")).toHaveText(`저장하지 못했습니다. ${message}`);
  await expect(controls.limit).toHaveValue("300");
  await expect(controls.share).toHaveValue("200");
});

test("설정을 받지 못해도 상태판은 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { status: 500, body: { code: "internal", message: "실패" } });
  const controls = await openServiceControls(page);

  await expect(controls.section).toContainText("서비스 설정을 불러오지 못했습니다");
  await expect(page.getByRole("region", { name: "공용 자료" })).toBeVisible();
});

test("설정 조회가 404면 작업 영역으로 조용히 이동한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { status: 404, body: { code: "not_found", message: "없는 경로입니다" } });
  await page.goto("/ops");

  await expect(page).toHaveURL(/\/$/);
  await expect(toasts(page)).toHaveCount(0);
});

const TRAFFIC_AXIS_WIDTH = 44;

function trafficSection(page: Page) {
  return page.getByRole("main", { name: "운영" }).getByRole("region", { name: "접속과 거절" });
}

async function pointAtSlot(panel: Locator, slot: number, count: number) {
  const graph = panel.getByRole("img");
  const box = (await graph.boundingBox())!;
  await graph.hover({ position: { x: TRAFFIC_AXIS_WIDTH + ((slot + 0.5) / count) * (box.width - TRAFFIC_AXIS_WIDTH), y: 40 } });
}

test("접속과 거절: 기간을 바꾸면 그 range로 다시 받아 두 그래프가 바뀐다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.goto("/ops");

  const section = trafficSection(page);
  const connections = section.getByRole("group", { name: "접속 수", exact: true });
  const refusals = section.getByRole("group", { name: "거절 수", exact: true });
  await expect(refusals.getByRole("img")).toContainText("08:00");
  const lineOf = (panel: Locator) => panel.locator("path").first().getAttribute("d");
  const before = [await lineOf(connections), await lineOf(refusals)];

  for (const [label, range, tick] of [["7일", "week", "11.12"], ["30일", "month", "10.20"]] as const) {
    await section.getByRole("radio", { name: label }).click();
    await expect(refusals.getByRole("img")).toContainText(tick);
    await expect(section).toContainText("거절은 합계를 보입니다");
    await expect.poll(async () => [await lineOf(connections), await lineOf(refusals)]).not.toEqual(before);
    expect(scenario.requests.some((request) => new URL(request.url()).search === `?range=${range}`)).toBe(true);
  }
  await assertNoForbiddenCopy(page, section);
});

test("접속과 거절: 가리키면 그 시각의 네 값이 보이고 기록 없는 구간은 선이 끊긴다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.goto("/ops");

  const section = trafficSection(page);
  const connections = section.getByRole("group", { name: "접속 수", exact: true });
  const refusals = section.getByRole("group", { name: "거절 수", exact: true });
  const sample = sampleOpsTraffic("today");
  const count = sample.connections.length;

  await pointAtSlot(connections, 99, count);
  for (const panel of [connections, refusals]) await expect(panel).toContainText("01:39");
  const shown = async (panel: Locator) => panel.getByRole("definition").allInnerTexts();
  expect(await shown(connections)).toEqual([String(sample.connections[99]), String(sample.visitorConnections[99])]);
  expect(await shown(refusals)).toEqual([`${sample.refusedConnections[99]}건`, `${sample.refusedReads[99]}건`]);

  await pointAtSlot(refusals, OPS_TRAFFIC_GAP.from + 30, count);
  for (const panel of [connections, refusals]) {
    await expect(panel).toContainText("05:30");
    await expect(panel.getByRole("definition")).toHaveText(["기록 없음", "기록 없음"]);
  }
  await pointAtSlot(refusals, OPS_TRAFFIC_HUB_SILENT.from + 30, count);
  await expect(refusals.getByRole("definition")).toHaveText(["기록 없음", `${sample.refusedReads[OPS_TRAFFIC_HUB_SILENT.from + 30]}건`]);

  await expect(connections.locator('[data-line="connections"] path')).toHaveCount(3);
  await expect(refusals.locator('[data-line="refused-connections"] path')).toHaveCount(3);
  await expect(refusals.locator('[data-line="refused-reads"] path')).toHaveCount(2);
});

test("접속과 거절: 방향키로 칸을 옮긴다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.goto("/ops");

  const section = trafficSection(page);
  const connections = section.getByRole("group", { name: "접속 수", exact: true });
  await expect(connections).toContainText("09:29");
  const sample = sampleOpsTraffic("today");

  await section.getByRole("group", { name: /^접속과 거절 그래프/ }).focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(connections).toContainText("09:27");
  await expect(connections.getByRole("definition")).toHaveText([String(sample.connections[567]), String(sample.visitorConnections[567])]);
  await page.keyboard.press("ArrowRight");
  await expect(connections).toContainText("09:28");
  await expect(section.getByRole("status")).toContainText("09:28, 실시간 연결");
});

test("접속과 거절: 받지 못하면 다시 받고, 기록이 없으면 없다고 말한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const empty = { ...sampleOpsTraffic("today"), connections: [], visitorConnections: [], refusedConnections: [], refusedReads: [], unknownMinutes: [] };
  let failing = true;
  scenario.on("/v1/ops/traffic", () => (failing ? { status: 500, body: { code: "internal", message: "서버 오류입니다" } } : { body: empty }));
  await page.goto("/ops");

  const section = trafficSection(page);
  await expect(section).toContainText("접속과 거절 기록을 불러오지 못했습니다");
  failing = false;
  await section.getByRole("button", { name: /다시/ }).click();
  await expect(section).toContainText("아직 기록이 없습니다");
});

test("접속과 거절: 일부만 기록된 칸은 띠로 표시하고 모르는 분 수를 말한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const sample = sampleOpsTraffic("month");
  const count = sample.connections.length;
  const unknownMinutes = sample.connections.map((_, slot) => (slot === 700 || slot === 701 ? 29 : 0));
  scenario.on("/v1/ops/traffic", (request) => ({ body: new URL(request.url()).searchParams.get("range") === "month" ? { ...sample, unknownMinutes } : sampleOpsTraffic("today") }));
  await page.goto("/ops");

  const section = trafficSection(page);
  const connections = section.getByRole("group", { name: "접속 수", exact: true });
  await expect(connections).toContainText("09:29");
  await expect(section.locator(".ops-traffic-partial")).toHaveCount(0);
  await section.getByRole("radio", { name: "30일" }).click();
  await expect(connections.locator(".ops-traffic-partial")).toHaveCount(1);
  await pointAtSlot(connections, 700, count);
  await expect(connections).toContainText("30분 중 29분 기록 없음");
  await expect(connections.getByRole("definition").first()).toHaveText(String(sample.connections[700]));
  await pointAtSlot(connections, 600, count);
  await expect(connections).not.toContainText("기록 없음");
});

test("접속과 거절: 큰 거절 수의 세로축 숫자가 잘리지 않는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const sample = sampleOpsTraffic("today");
  scenario.reply("/v1/ops/traffic", { body: { ...sample, refusedReads: sample.refusedReads.map((value, slot) => (slot === 100 ? 2_500_000 : value)) } });
  await page.goto("/ops");

  const refusals = trafficSection(page).getByRole("group", { name: "거절 수", exact: true });
  await expect(refusals.getByRole("img")).toBeVisible();
  const lefts = await refusals.locator(".ops-traffic-axis").evaluateAll((labels) => labels.map((label) => (label as SVGTextElement).getBBox().x));
  expect(lefts.length).toBeGreaterThan(3);
  expect(Math.min(...lefts)).toBeGreaterThanOrEqual(0);
});

test("접속과 거절: 상태 조회가 실패해도 그래프와 고른 기간이 남는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.goto("/ops");
  const section = trafficSection(page);
  await section.getByRole("radio", { name: "30일" }).click();
  await expect(section).toContainText("30분마다");

  scenario.reply("/v1/ops/status", { status: 500, body: { code: "internal", message: "서버 오류입니다" } });
  await page.clock.runFor(11_000);
  await expect(page.getByRole("main", { name: "운영" })).toContainText("서비스 상태를 불러오지 못했습니다");

  await expect(section.getByRole("radio", { name: "30일" })).toBeChecked();
  await expect(section.getByRole("img", { name: "접속 수 그래프" })).toBeVisible();
});

test("접속과 거절: 숨겼던 탭으로 돌아오면 바로 다시 받는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.clock.install({ time: OPS_GENERATED_AT * 1000 });
  await page.goto("/ops");
  await expect(trafficSection(page)).toContainText("09:29");
  const reads = () => scenario.requests.filter((request) => new URL(request.url()).pathname === "/v1/ops/traffic").length;
  const show = (state: "hidden" | "visible") =>
    page.evaluate((visibility) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: visibility });
      Object.defineProperty(document, "hidden", { configurable: true, value: visibility === "hidden" });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    }, state);

  await show("hidden");
  await page.clock.fastForward(2 * 3_600_000);
  const before = reads();
  await show("visible");
  await expect.poll(reads).toBe(before + 1);
});

test("사용 한도 다섯 가지의 지금 값을 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);

  await expect(controls.visitorSymbols).toHaveValue("2");
  await expect(controls.perAddress).toHaveValue("10");
  await expect(controls.perAccount).toHaveValue("5");
  await expect(controls.dayCalls).toHaveValue("10");
  await expect(controls.monthCalls).toHaveValue("100");
  await expect(controls.mailDaily).toHaveValue("300");
  await assertNoForbiddenCopy(page, controls.section);
});

const USAGE_SAVES = [
  {
    name: "실시간 허브 한도",
    path: "/v1/ops/feed-limits",
    body: { visitorSymbols: 3, visitorConnectionsPerAddress: 20, connectionsPerAccount: 7 },
    patch: { feedLimits: { visitorSymbols: 3, visitorConnectionsPerAddress: 20, connectionsPerAccount: 7 } },
    save: async (controls: Awaited<ReturnType<typeof openServiceControls>>) => {
      await controls.visitorSymbols.fill("3");
      await controls.perAddress.fill("20");
      await controls.perAccount.fill("7");
      await controls.saveFeed.click();
    },
    shown: (controls: Awaited<ReturnType<typeof openServiceControls>>) => ({ field: controls.perAccount, value: "7" }),
  },
  {
    name: "AI 사용 횟수",
    path: "/v1/ops/assist-calls",
    body: { dayCalls: 20, monthCalls: 200 },
    patch: { assistCalls: { dayCalls: 20, monthCalls: 200 } },
    save: async (controls: Awaited<ReturnType<typeof openServiceControls>>) => {
      await controls.dayCalls.fill("20");
      await controls.monthCalls.fill("200");
      await controls.saveCalls.click();
    },
    shown: (controls: Awaited<ReturnType<typeof openServiceControls>>) => ({ field: controls.monthCalls, value: "200" }),
  },
  {
    name: "로그인 메일 발송 수",
    path: "/v1/ops/mail-limit",
    body: { dailyLimit: 500 },
    patch: { mail: { serverConfigured: true, dailyLimit: 500 } },
    save: async (controls: Awaited<ReturnType<typeof openServiceControls>>) => {
      await controls.mailDaily.fill("500");
      await controls.saveMail.click();
    },
    shown: (controls: Awaited<ReturnType<typeof openServiceControls>>) => ({ field: controls.mailDaily, value: "500" }),
  },
] as const;

for (const { name, path, body, patch, save, shown } of USAGE_SAVES) {
  test(`${name}를 저장하면 값을 보내고 서버가 돌려준 값을 보인다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    const controls = await openServiceControls(page);
    await expect(controls.mailDaily).toHaveValue("300");
    const held = scenario.hold(path);

    await save(controls);

    expect((await held.received).postDataJSON()).toEqual(body);
    scenario.reply("/v1/ops/service-settings", { body: settingsWith(patch) });
    held.reply({ body: settingsWith(patch) });
    const { field, value } = shown(controls);
    await expect(field).toBeEnabled();
    await expect(field).toHaveValue(value);
    await expect(controls.section.getByRole("alert")).toHaveCount(0);
  });
}

test("범위를 벗어난 사용 한도와 한 달보다 큰 하루 횟수는 보내지 않고 이유를 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const controls = await openServiceControls(page);

  await controls.visitorSymbols.fill("101");
  await controls.saveFeed.click();
  await expect(controls.feed.getByRole("alert")).toHaveText("방문자 종목 한도: 1부터 100까지의 정수를 입력하세요");

  await controls.dayCalls.fill("101");
  await controls.saveCalls.click();
  await expect(controls.calls.getByRole("alert")).toHaveText("하루 횟수는 한 달 횟수보다 클 수 없습니다");

  await controls.mailDaily.fill("0");
  await controls.saveMail.click();
  await expect(controls.mail.getByRole("alert")).toHaveText("로그인 메일 하루 발송 수: 1부터 10,000까지의 정수를 입력하세요");

  expect(scenario.requests.filter((request) => request.method() === "POST" && new URL(request.url()).pathname.startsWith("/v1/ops/"))).toEqual([]);
});

test("AI 키와 메일 서버가 없으면 그 칸과 저장을 끄고 이유를 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ assist: { ...SAMPLE_SERVICE_SETTINGS.assist, enabled: false, keyConfigured: false }, mail: { serverConfigured: false, dailyLimit: 300 } }) });
  const controls = await openServiceControls(page);

  await expect(controls.dayCalls).toBeDisabled();
  await expect(controls.monthCalls).toBeDisabled();
  await expect(controls.saveCalls).toBeDisabled();
  await expect(controls.calls).toContainText("AI 공급자 키가 없어 바꿀 수 없습니다");
  await expect(controls.mailDaily).toBeDisabled();
  await expect(controls.saveMail).toBeDisabled();
  await expect(controls.mail).toContainText("메일 서버가 없어 바꿀 수 없습니다");
  await expect(controls.visitorSymbols).toBeEnabled();
  await assertNoForbiddenCopy(page, controls.section);
});

test("허브 한도를 모르면 칸을 비우고 지금 값을 알 수 없다고 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ feedLimits: null }) });
  const controls = await openServiceControls(page);

  await expect(controls.visitorSymbols).toHaveValue("");
  await expect(controls.perAddress).toHaveValue("");
  await expect(controls.perAccount).toHaveValue("");
  await expect(controls.feed).toContainText("지금 값을 알 수 없습니다");
});
