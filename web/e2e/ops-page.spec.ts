import type { Locator, Page } from "@playwright/test";
import type { OpsServiceSettings } from "../src/api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../src/api/generated/contract/OpsStatus";
import type { OpsReportItem, SanctionItem } from "../src/api/community";
import { CommunityFixture, type CommunityFixtureOptions, makeSampleBroadcast, makeSamplePost } from "./fixtures/community";
import { toasts } from "./fixtures/toasts";
import { expect, fixedWait, type Scenario, test } from "./harness";
import { assertNoForbiddenCopy, expectMarketWithoutOps, OPS_GENERATED_AT, OPS_LATE_SLOT, OPS_TRAFFIC_GAP, OPS_TRAFFIC_HUB_SILENT, SAMPLE_COLLECTOR_COVERAGE, SAMPLE_COLLECTOR_DISK, SAMPLE_COLLECTOR_STATUS, SAMPLE_COLLECTOR_STATUS_PAGE, SAMPLE_OPS_STATUS, SAMPLE_SERVICE_SETTINGS, sampleOpsTraffic, setupPublicOpsSession } from "./fixtures/operator/opsData";
import { expectNoHorizontalScroll, PHONE } from "./phone";
import { openSettingsTab } from "./system-menu";

const WRITE_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

test.use({ clockStart: "20261118093012" });

const opsMain = (page: Page) => page.getByRole("main", { name: "운영" });
const tab = (page: Page, name: string) => opsMain(page).getByRole("tab", { name: new RegExp(`^${name}`) });
const topic = (page: Page, title: string) => opsMain(page).getByRole("button", { name: new RegExp(`^${title}`) });
const topicTitles = (page: Page) => opsMain(page).locator(".ops-row strong");
const filter = (page: Page, name: RegExp) => opsMain(page).getByRole("radiogroup", { name: "보기" }).getByRole("radio", { name });
const settingsRegion = (page: Page) => opsMain(page).getByRole("region", { name: "서비스 설정" });
const valueButton = (page: Page, name: string) => settingsRegion(page).getByRole("button", { name: new RegExp(`^${name} 상한 .*, 바꾸기$`) });
const editor = (page: Page, name: string) => settingsRegion(page).getByRole("form", { name: `${name} 상한` });
const editorInput = (page: Page, name: string) => editor(page, name).getByRole("textbox", { name: new RegExp(`^${name} 상한`) });
const choice = (page: Page, group: string, name: string) => settingsRegion(page).getByRole("radiogroup", { name: group }).getByRole("radio", { name, exact: true });
const writes = (scenario: Scenario) => scenario.requests.filter((request) => WRITE_METHODS.has(request.method()) && new URL(request.url()).pathname.startsWith("/v1/ops/"));

async function openTopic(page: Page, title: string) {
  await page.goto("/ops");
  await topic(page, title).click();
}

async function editLimit(page: Page, name: string, text: string) {
  await valueButton(page, name).click();
  await editorInput(page, name).fill(text);
  await editorInput(page, name).press("Enter");
}

const settingsWith = (patch: Partial<OpsServiceSettings>): OpsServiceSettings => ({ ...SAMPLE_SERVICE_SETTINGS, ...patch });

const HEALTHY_STATUS: OpsStatus = {
  ...SAMPLE_OPS_STATUS,
  accounts: { count: { state: "known", value: 10 }, limit: 100 },
  sharedData: { state: "known", value: [{ kind: "rankings", asOf: OPS_GENERATED_AT - 30, tradingSecsSince: null }] },
};

const HEALTHY_COLLECTOR = {
  ...SAMPLE_COLLECTOR_STATUS_PAGE,
  status: { ...SAMPLE_COLLECTOR_STATUS, today: { ...SAMPLE_COLLECTOR_STATUS.today, register_failed_batches: 0, disconnected_stocks: 0 } },
};

test("운영자는 레일에서 운영 페이지를 열어 다섯 탭을 왼쪽 목록과 오른쪽 내용으로 보고 읽기만 한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.goto("/chart");

  const opsLink = page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "운영" });
  await opsLink.click();

  await expect(page).toHaveURL(/\/ops$/);
  const main = opsMain(page);
  const title = main.getByRole("heading", { name: "운영", level: 1 });
  await expect(title).toBeVisible();
  await expect(main.locator(".ops-updated")).toHaveText("09:30:12 갱신");
  await expect(main.getByRole("tablist", { name: "운영 탭" }).getByRole("tab")).toHaveText(["상태1", "시세 수신1", "공지·메시지", "신고·제재", "요청사항"]);

  const mainBox = (await main.boundingBox())!;
  for (const name of ["상태", "요청사항"]) {
    const box = (await tab(page, name).boundingBox())!;
    expect(box.y).toBeGreaterThan(mainBox.y + mainBox.height - 80);
    expect(box.y + box.height).toBeLessThan(mainBox.y + mainBox.height);
  }

  await expect(topicTitles(page)).toHaveText(["자료 시각", "접속과 거절", "공개와 가입", "실시간 허브", "읽기", "AI 보조", "종목 이야기", "로그인 메일"]);
  const listBox = (await topic(page, "자료 시각").boundingBox())!;
  const fresh = main.getByRole("list", { name: "자료 시각" });
  expect((await fresh.boundingBox())!.x).toBeGreaterThan(listBox.x + listBox.width);
  await expect(topic(page, "자료 시각")).toHaveAttribute("aria-current", "true");
  await expect(topic(page, "자료 시각")).toContainText("2개 늦음");

  const rows = fresh.getByRole("listitem");
  await expect(rows.first()).toContainText("순위");
  await expect(rows.filter({ hasText: "원천 테마" })).toContainText("30초 전");
  await expect(rows.filter({ hasText: "시장 종합" })).toContainText("알 수 없음");
  await expect(rows.filter({ hasText: "실시간 가격" })).toContainText("5분 전 늦음");
  await expect(fresh.locator("li[data-late]")).toHaveCount(2);
  await assertNoForbiddenCopy(page, main);

  await topic(page, "실시간 허브").click();
  await expect(main).toContainText("25.5");
  await topic(page, "읽기").click();
  await expect(main).toContainText("시세 원천 조회 거절");
  await expect(main).toContainText("조건검색 사본 세대");
  await topic(page, "AI 보조").click();
  await expect(main.getByRole("table", { name: "AI 보조" })).toContainText("$0.1250");
  await topic(page, "종목 이야기").click();
  await expect(main.getByRole("table", { name: "종목 이야기 사용량" }).getByRole("row").nth(2)).toContainText("이야기 고치기");
  await assertNoForbiddenCopy(page, main);

  await tab(page, "시세 수신").click();
  await expect(topicTitles(page)).toHaveText(["받는 중", "시세 지연", "날짜별 자료", "종목 목록 변동", "관측일 판단", "디스크"]);
  await expect(main.getByRole("region", { name: "받는 중" })).toContainText("2,380/ 계획 2,600종목");
  await expect(main.getByRole("table", { name: "키별 상태" })).toBeVisible();
  await expect(main.getByRole("alert", { name: "감독 데몬" })).toHaveCount(0);
  await expect(main.getByRole("status", { name: "감독 데몬" })).toContainText("감독 데몬이 정상으로 돕니다");
  await assertNoForbiddenCopy(page, main);

  await topic(page, "날짜별 자료").click();
  const table = main.getByRole("table", { name: "날짜별 자료" });
  await expect(table.getByRole("row", { name: /2026-11-17/ })).toContainText("통과");
  await expect(table.getByRole("row", { name: /2026-11-17/ })).toContainText("2,588 / 2,600");
  await expect(table.getByRole("row", { name: /2026-11-17/ })).toContainText("20.0 GB");
  await expect(table.getByRole("row", { name: /2026-11-18/ })).toContainText("12.0 GB");
  await topic(page, "종목 목록 변동").click();
  await expect(main.getByRole("region", { name: "종목 목록 변동" })).toContainText("거래정지 시작");
  await topic(page, "관측일 판단").click();
  await expect(main.getByRole("region", { name: "관측일 판단" })).toContainText("평일이고 공휴일이 아니다");
  await topic(page, "디스크").click();
  await expect(main.getByRole("region", { name: "디스크" })).toContainText("여유 800 GB");
  await assertNoForbiddenCopy(page, main);

  for (const [name, content] of [
    ["공지·메시지", main.getByRole("heading", { name: "새 메시지" })],
    ["신고·제재", main.getByText("고른 신고가 없습니다")],
    ["요청사항", main.getByText("고른 요청이 없습니다")],
  ] as const) {
    await tab(page, name).click();
    await expect(content).toBeVisible();
    const listed = (await filter(page, /^(게시 중|신고|답할 것) /).boundingBox())!;
    expect((await content.boundingBox())!.x).toBeGreaterThan(listed.x + listed.width);
    await assertNoForbiddenCopy(page, main);
  }

  const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
  for (const path of ["/v1/ops/status", "/v1/ops/collector/status", "/v1/ops/collector/coverage", "/v1/ops/collector/disk"]) expect(paths).toContain(path);
  expect(paths).not.toContain("/api/collector/access");
  expect(writes(scenario)).toEqual([]);
});

test("확인할 것이 있는 항목이 이유와 함께 위에 오고 거르기와 탭 수가 따라간다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, {
    roles: ["operator"],
    opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, accounts: { count: { state: "known", value: 42 }, limit: 50 } } },
  });
  await page.goto("/ops");

  await expect(tab(page, "상태")).toHaveText("상태2");
  await expect(topicTitles(page)).toHaveText(["자료 시각", "공개와 가입", "접속과 거절", "실시간 허브", "읽기", "AI 보조", "종목 이야기", "로그인 메일"]);
  await expect(topic(page, "공개와 가입").locator("[data-tone=warn]")).toHaveText("계정 42 / 50");
  await expect(filter(page, /^전체 8$/)).toBeChecked();

  await filter(page, /^확인할 것 2$/).click();
  await expect(topicTitles(page)).toHaveText(["자료 시각", "공개와 가입"]);
  await filter(page, /^전체 8$/).click();
  await expect(topicTitles(page)).toHaveCount(8);

  await tab(page, "시세 수신").click();
  await expect(tab(page, "시세 수신")).toHaveText("시세 수신1");
  await expect(topic(page, "받는 중").locator("[data-tone=warn]")).toHaveText("190종목 끊김");
  await filter(page, /^확인할 것 1$/).click();
  await expect(topicTitles(page)).toHaveText(["받는 중"]);
});

test("확인할 것이 없으면 탭에 수가 없고 거른 목록은 비었다고 말한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: HEALTHY_STATUS }, collectorStatus: HEALTHY_COLLECTOR });
  await page.goto("/ops");

  await expect(topic(page, "자료 시각")).toContainText("정상");
  await expect(opsMain(page).getByRole("tablist", { name: "운영 탭" }).getByRole("tab")).toHaveText(["상태", "시세 수신", "공지·메시지", "신고·제재", "요청사항"]);
  await filter(page, /^확인할 것 0$/).click();
  await expect(opsMain(page)).toContainText("확인할 것이 없습니다");
  await expect(opsMain(page)).toContainText("고른 항목이 없습니다");
});

test("장이 끝나 쉬는 실시간 가격은 늦음이 아니라 체결 없는 시간으로 보인다", async ({ page, scenario }) => {
  const resting = { kind: "live_price", asOf: OPS_GENERATED_AT - 10_800, tradingSecsSince: 2 } as const;
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...HEALTHY_STATUS, sharedData: { state: "known", value: [resting] } } } });
  await page.goto("/ops");

  const row = opsMain(page).getByRole("list", { name: "자료 시각" }).getByRole("listitem").filter({ hasText: "실시간 가격" });
  await expect(row).toContainText("3시간 전 · 체결 없는 시간");
  await expect(row).not.toHaveAttribute("data-late");
  await expect(topic(page, "자료 시각")).toContainText("정상");
});

test("다시 조회해 목록 순서가 바뀌어도 고른 항목과 입력하던 값이 남는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: HEALTHY_STATUS } });
  await openTopic(page, "접속과 거절");
  await valueButton(page, "실시간 연결").click();
  await editorInput(page, "실시간 연결").fill("480");

  scenario.reply("/v1/ops/status", { body: { ...HEALTHY_STATUS, accounts: { count: { state: "known", value: 99 }, limit: 100 } } });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ signup: { gate: "open", maxAccounts: 100 } }) });
  await page.clock.runFor(11_000);

  await expect(topicTitles(page).first()).toHaveText("공개와 가입");
  await expect(topic(page, "접속과 거절")).toHaveAttribute("aria-current", "true");
  await expect(editorInput(page, "실시간 연결")).toHaveValue("480");
});

test("비운영자 세션은 레일에 운영이 없고 /ops 직접 접근은 없는 페이지처럼 작업 영역으로 이동한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: [] });
  await page.goto("/ops");

  await expectMarketWithoutOps(page);
  await expect(toasts(page)).toHaveCount(0);
  expect(scenario.requests.filter((req) => new URL(req.url()).pathname.startsWith("/v1/ops/"))).toEqual([]);
});

const NOT_FOUND = { status: 404, body: { code: "not_found", message: "없는 경로입니다" } } as const;

for (const path of ["/v1/ops/status", "/v1/ops/service-settings", "/v1/ops/collector/status"]) {
  test(`${path}가 404면 토스트 없이 작업 영역으로 조용히 이동한다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    scenario.reply(path, NOT_FOUND);
    await page.goto("/ops");

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("navigation", { name: "상단 메뉴" })).toBeVisible();
    await expect(toasts(page)).toHaveCount(0);
  });
}

test("보던 중에 운영자 권한이 회수되면 작업 영역으로 이탈한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.goto("/ops");
  await expect(topicTitles(page)).toHaveCount(8);

  for (const path of ["/v1/ops/collector/status", "/v1/ops/collector/coverage", "/v1/ops/collector/disk"]) scenario.reply(path, NOT_FOUND);
  await page.clock.runFor(61_000);

  await expect(page).toHaveURL(/\/$/);
  await expect(toasts(page)).toHaveCount(0);
});

test("날짜별 자료 한쪽을 받지 못하면 그 칸은 알 수 없음이고 이유를 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], collectorCoverage: SAMPLE_COLLECTOR_COVERAGE });
  scenario.reply("/v1/ops/collector/disk", { status: 503, body: { code: "daemon_down", message: "응답이 없습니다" } });
  await page.goto("/ops");
  await tab(page, "시세 수신").click();
  await topic(page, "날짜별 자료").click();

  const row = opsMain(page).getByRole("table", { name: "날짜별 자료" }).getByRole("row", { name: /2026-11-17/ });
  await expect(row).toContainText("2,588 / 2,600");
  await expect(row.getByRole("cell", { name: "알 수 없음" })).toHaveCount(2);
  await expect(opsMain(page)).toContainText("디스크 사용량을 받지 못했습니다");
});

test("공개 모드 시스템 설정 대화상자는 시세 수신 현황판 메뉴를 숨기고 /api/collector/access를 부르지 않는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.goto("/chart");

  await openSettingsTab(page, /^화면/);

  const dialog = page.getByRole("dialog", { name: "시스템 설정" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "화면" })).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "시세 수신 현황판" })).toHaveCount(0);
  expect(scenario.requests.filter((req) => new URL(req.url()).pathname === "/api/collector/access")).toEqual([]);
});

test("지금 서비스 설정과 쓰는 양, 거절 수를 보고 고른 적 없는 상한은 허브가 쓰는 값이다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "접속과 거절");

  await expect(valueButton(page, "실시간 연결")).toHaveAccessibleName("실시간 연결 상한 300, 바꾸기");
  await expect(valueButton(page, "방문자 연결")).toHaveAccessibleName("방문자 연결 상한 200, 바꾸기");
  await expect(settingsRegion(page)).toContainText("41 / 300");
  await expect(settingsRegion(page)).toContainText("12 / 200");
  await expect(valueButton(page, "방문자 종목")).toHaveText("2");
  await expect(valueButton(page, "같은 주소의 방문자 연결")).toHaveText("10");
  await expect(valueButton(page, "계정당 실시간 연결")).toHaveText("5");
  await expect(opsMain(page)).toContainText("실시간 연결 거절5건");
  await expect(opsMain(page)).toContainText("방문자 연결 거절2건");

  await topic(page, "공개와 가입").click();
  await expect(choice(page, "방문자 공개", "차트와 실시간")).toBeChecked();
  await expect(choice(page, "가입", "열림")).toBeChecked();
  await expect(valueButton(page, "계정")).toHaveText("50");

  await topic(page, "AI 보조").click();
  await expect(choice(page, "AI 보조", "켜짐")).toBeChecked();
  await expect(settingsRegion(page)).toContainText("$0.1350 / $10.00");
  await expect(valueButton(page, "계정별 AI 하루 횟수")).toHaveText("10");
  await expect(valueButton(page, "계정별 AI 한 달 횟수")).toHaveText("100");

  await topic(page, "로그인 메일").click();
  await expect(valueButton(page, "로그인 메일 하루 발송 수")).toHaveText("300");
  await assertNoForbiddenCopy(page, opsMain(page));
});

test("상한의 80%를 넘게 쓰면 그 줄의 수를 경고로 보인다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...HEALTHY_STATUS, connections: { state: "known", value: { connections: 250, limit: 300, rejected: 0 } } } } });
  await openTopic(page, "접속과 거절");

  await expect(settingsRegion(page).locator("[data-hot] .ops-lim-name")).toHaveText(["실시간 연결"]);
});

interface SettingSave {
  readonly setting: string;
  readonly topic: string;
  readonly path: string;
  readonly body: object;
  readonly patch: Partial<OpsServiceSettings>;
  save(page: Page): Promise<void>;
  shown(page: Page): Promise<void>;
}

const limitSave = (setting: string, topicName: string, typed: string, shownText: string, path: string, body: object, patch: Partial<OpsServiceSettings>): SettingSave => ({
  setting,
  topic: topicName,
  path,
  body,
  patch,
  save: (page) => editLimit(page, setting, typed),
  shown: async (page) => {
    await expect(valueButton(page, setting)).toHaveText(shownText);
    await expect(valueButton(page, setting)).toBeFocused();
  },
});

const switchSave = (setting: string, topicName: string, option: string, path: string, body: object, patch: Partial<OpsServiceSettings>): SettingSave => ({
  setting,
  topic: topicName,
  path,
  body,
  patch,
  save: (page) => choice(page, setting, option).click(),
  shown: (page) => expect(choice(page, setting, option)).toBeChecked(),
});

const assist = (patch: Partial<OpsServiceSettings["assist"]>) => ({ assist: { ...SAMPLE_SERVICE_SETTINGS.assist, ...patch } });
const feed = (patch: Partial<NonNullable<OpsServiceSettings["feedLimits"]>>) => ({ visitorSymbols: 2, visitorConnectionsPerAddress: 10, connectionsPerAccount: 5, ...patch });

const SAVES: readonly SettingSave[] = [
  switchSave("방문자 공개", "공개와 가입", "차트만", "/v1/ops/visitor-access", { visitorAccess: "charts" }, { visitorAccess: "charts" }),
  switchSave("가입", "공개와 가입", "멈춤", "/v1/ops/signup", { signup: "paused" }, { signup: { gate: "paused", maxAccounts: 50 } }),
  limitSave("계정", "공개와 가입", "80", "80", "/v1/ops/signup", { maxAccounts: 80 }, { signup: { gate: "open", maxAccounts: 80 } }),
  limitSave("실시간 연결", "접속과 거절", "500", "500", "/v1/ops/realtime-limits", { maxConnections: 500, maxVisitorConnections: 200 }, { realtimeLimits: { maxConnections: 500, maxVisitorConnections: 200 } }),
  limitSave("방문자 연결", "접속과 거절", "100", "100", "/v1/ops/realtime-limits", { maxConnections: 300, maxVisitorConnections: 100 }, { realtimeLimits: { maxConnections: 300, maxVisitorConnections: 100 } }),
  limitSave("방문자 종목", "접속과 거절", "3", "3", "/v1/ops/feed-limits", feed({ visitorSymbols: 3 }), { feedLimits: feed({ visitorSymbols: 3 }) }),
  limitSave("같은 주소의 방문자 연결", "접속과 거절", "20", "20", "/v1/ops/feed-limits", feed({ visitorConnectionsPerAddress: 20 }), { feedLimits: feed({ visitorConnectionsPerAddress: 20 }) }),
  limitSave("계정당 실시간 연결", "접속과 거절", "7", "7", "/v1/ops/feed-limits", feed({ connectionsPerAccount: 7 }), { feedLimits: feed({ connectionsPerAccount: 7 }) }),
  switchSave("AI 보조", "AI 보조", "꺼짐", "/v1/ops/assist", { enabled: false }, assist({ enabled: false })),
  limitSave("오늘 AI 비용", "AI 보조", "2.5", "$2.50", "/v1/ops/assist", { dailyBudgetMicros: 2_500_000 }, assist({ dailyBudgetMicros: 2_500_000 })),
  limitSave("계정별 AI 하루 횟수", "AI 보조", "20", "20", "/v1/ops/assist-calls", { dayCalls: 20, monthCalls: 100 }, { assistCalls: { dayCalls: 20, monthCalls: 100 } }),
  limitSave("계정별 AI 한 달 횟수", "AI 보조", "200", "200", "/v1/ops/assist-calls", { dayCalls: 10, monthCalls: 200 }, { assistCalls: { dayCalls: 10, monthCalls: 200 } }),
  limitSave("로그인 메일 하루 발송 수", "로그인 메일", "500", "500", "/v1/ops/mail-limit", { dailyLimit: 500 }, { mail: { serverConfigured: true, dailyLimit: 500 } }),
];

for (const { setting, topic: topicName, path, body, patch, save, shown } of SAVES) {
  test(`${setting} 설정을 저장하면 값을 보내고 서버가 돌려준 값을 보인다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    await openTopic(page, topicName);
    const held = scenario.hold(path);

    await save(page);

    expect((await held.received).postDataJSON()).toEqual(body);
    scenario.reply("/v1/ops/service-settings", { body: settingsWith(patch) });
    held.reply({ body: settingsWith(patch) });
    await shown(page);
    await expect(opsMain(page).getByRole("alert")).toHaveCount(0);
  });
}

test("저장하는 동안에는 입력과 다른 설정을 막고 상태를 다시 읽는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "공개와 가입");
  await expect(choice(page, "방문자 공개", "차트와 실시간")).toBeChecked();
  const held = scenario.hold("/v1/ops/visitor-access");
  const statusReads = () => scenario.requests.filter((request) => new URL(request.url()).pathname === "/v1/ops/status").length;

  await choice(page, "방문자 공개", "차트만").click();

  await expect(choice(page, "방문자 공개", "차트만")).toBeChecked();
  await expect(choice(page, "방문자 공개", "닫힘")).toBeDisabled();
  await expect(choice(page, "가입", "멈춤")).toBeDisabled();
  await expect(valueButton(page, "계정")).toBeDisabled();
  await held.received;
  const before = statusReads();
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ visitorAccess: "charts" }) });
  held.reply({ body: settingsWith({ visitorAccess: "charts" }) });

  await expect(choice(page, "방문자 공개", "닫힘")).toBeEnabled();
  await expect(valueButton(page, "계정")).toBeEnabled();
  await expect.poll(statusReads).toBeGreaterThan(before);
});

test("저장 전에 시작한 조회가 늦게 와도 저장한 값을 덮지 않는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/visitor-access", { body: settingsWith({ visitorAccess: "charts" }) });
  await openTopic(page, "공개와 가입");
  await expect(choice(page, "방문자 공개", "차트와 실시간")).toBeChecked();
  const stale = scenario.hold("/v1/ops/service-settings");
  await page.clock.runFor(11_000);
  await stale.received;

  await choice(page, "방문자 공개", "차트만").click();
  await expect(choice(page, "방문자 공개", "닫힘")).toBeEnabled();
  stale.reply({ body: SAMPLE_SERVICE_SETTINGS });

  await fixedWait(page, 500, "늦게 온 옛 응답이 화면을 되돌리지 않는 것을 본다");
  await expect(choice(page, "방문자 공개", "차트만")).toBeChecked();
});

test("저장에 실패하면 이전 값으로 돌아가고 그 설정 아래에 이유를 알린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/signup", { status: 409, body: { code: "legal_not_ready", message: "운영 주체 정보가 채워지기 전에는 가입 상한을 100 이상으로 올릴 수 없습니다" } });
  await openTopic(page, "공개와 가입");
  const held = scenario.hold("/v1/ops/visitor-access");

  await choice(page, "방문자 공개", "닫힘").click();
  await expect(choice(page, "방문자 공개", "닫힘")).toBeChecked();
  held.reply({ status: 503, body: { code: "writer_busy", message: "지금은 저장할 수 없습니다" } });

  await expect(settingsRegion(page).getByRole("alert")).toHaveText("저장하지 못했습니다. 지금은 저장할 수 없습니다");
  await expect(choice(page, "방문자 공개", "차트와 실시간")).toBeChecked();

  await editLimit(page, "계정", "100");

  await expect(settingsRegion(page).getByRole("alert")).toHaveText("저장하지 못했습니다. 운영 주체 정보가 채워지기 전에는 가입 상한을 100 이상으로 올릴 수 없습니다");
  await expect(editor(page, "계정")).toHaveCount(0);
  await expect(valueButton(page, "계정")).toHaveText("50");
});

test("Esc와 취소는 보내지 않고 닫아 값 단추로 초점을 돌린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "공개와 가입");

  await valueButton(page, "계정").click();
  await expect(editorInput(page, "계정")).toBeFocused();
  await editorInput(page, "계정").fill("70");
  await editorInput(page, "계정").press("Escape");
  await expect(editor(page, "계정")).toHaveCount(0);
  await expect(valueButton(page, "계정")).toBeFocused();
  await expect(valueButton(page, "계정")).toHaveText("50");

  await valueButton(page, "계정").click();
  await expect(editorInput(page, "계정")).toHaveValue("50");
  await editor(page, "계정").getByRole("button", { name: "취소" }).click();
  await expect(valueButton(page, "계정")).toBeFocused();
  expect(writes(scenario)).toEqual([]);
});

const INVALID: readonly (readonly [string, string, string, string])[] = [
  ["공개와 가입", "계정", "1.5", "0부터 4,294,967,295까지 입력하세요"],
  ["접속과 거절", "실시간 연결", "200", "방문자 연결 상한 200보다 커야 합니다"],
  ["접속과 거절", "방문자 연결", "0", "1부터 999까지 입력하세요"],
  ["접속과 거절", "방문자 종목", "101", "1부터 100까지 입력하세요"],
  ["AI 보조", "오늘 AI 비용", "101", "0보다 크고 100까지 입력하세요"],
  ["AI 보조", "계정별 AI 하루 횟수", "101", "한 달 횟수보다 클 수 없습니다"],
  ["로그인 메일", "로그인 메일 하루 발송 수", "0", "1부터 10,000까지 입력하세요"],
];

for (const [topicName, setting, text, message] of INVALID) {
  test(`${setting}에 ${text}를 넣으면 보내지 않고 이유를 알린다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    await openTopic(page, topicName);

    await editLimit(page, setting, text);

    await expect(editor(page, setting).getByRole("alert")).toHaveText(message);
    await expect(editorInput(page, setting)).toHaveValue(text);
    expect(writes(scenario)).toEqual([]);
  });
}

const statusWithLimits = (connections: number, visitors: number): OpsStatus => ({
  ...SAMPLE_OPS_STATUS,
  connections: { state: "known", value: { connections: 41, limit: connections, rejected: 5 } },
  visitors: { state: "known", value: { connections: 12, limit: visitors, rejected: 2 } },
});

test("저장한 상한이 허브에 아직 없으면 적용 대기를 알리고 적용되면 거둔다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ realtimeLimits: { maxConnections: 500, maxVisitorConnections: 200 } }) });
  await openTopic(page, "접속과 거절");

  await expect(valueButton(page, "실시간 연결")).toHaveText("500");
  const note = settingsRegion(page).getByRole("status");
  await expect(note).toHaveText("아직 적용되지 않았습니다. 1분 안에 다시 적용합니다");

  scenario.reply("/v1/ops/status", { body: statusWithLimits(500, 200) });
  await page.clock.runFor(11_000);
  await expect(note).toHaveCount(0);
});

test("상한을 저장하는 중 다른 항목을 보고 와도 실패 이유가 남고 다음 저장을 시작하면 사라진다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "공개와 가입");
  const held = scenario.hold("/v1/ops/signup");
  await editLimit(page, "계정", "100");
  await held.received;
  await topic(page, "로그인 메일").click();
  held.reply({ status: 409, body: { code: "legal_not_ready", message: "올릴 수 없습니다" } });
  await expect(valueButton(page, "로그인 메일 하루 발송 수")).toBeEnabled();

  await topic(page, "공개와 가입").click();
  await expect(settingsRegion(page).getByRole("alert")).toHaveText("저장하지 못했습니다. 올릴 수 없습니다");

  scenario.reply("/v1/ops/visitor-access", { body: settingsWith({ visitorAccess: "charts" }) });
  await choice(page, "방문자 공개", "차트만").click();
  await expect(settingsRegion(page).getByRole("alert")).toHaveCount(0);
});

test("운영 조회는 서버가 받는 두 건까지만 한꺼번에 보낸다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  let active = 0;
  let most = 0;
  const slow = (path: string, body: object) =>
    scenario.on(path, async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 60));
      active -= 1;
      return { body };
    });
  slow("/v1/ops/status", SAMPLE_OPS_STATUS);
  slow("/v1/ops/service-settings", SAMPLE_SERVICE_SETTINGS);
  slow("/v1/ops/traffic", sampleOpsTraffic("today"));
  slow("/v1/ops/collector/status", SAMPLE_COLLECTOR_STATUS_PAGE);
  slow("/v1/ops/collector/coverage", SAMPLE_COLLECTOR_COVERAGE);
  slow("/v1/ops/collector/disk", SAMPLE_COLLECTOR_DISK);
  await page.goto("/ops");
  await topic(page, "접속과 거절").click();
  await tab(page, "시세 수신").click();
  await expect(topic(page, "디스크")).toContainText("여유 800 GB");
  expect(most).toBe(2);
});

test("좁은 화면에서 줄 아래로 뜬 풍선을 눌러도 뒤에 있는 설정은 바뀌지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "공개와 가입");
  await settingsRegion(page).getByRole("button", { name: "방문자 공개 설명", exact: true }).click();
  const bubble = (await page.getByRole("tooltip").boundingBox())!;
  const pause = (await choice(page, "가입", "멈춤").boundingBox())!;
  expect(overlaps(bubble, pause)).toBe(true);
  await page.mouse.click(pause.x + pause.width / 2, pause.y + pause.height / 2);
  await expect(choice(page, "가입", "열림")).toBeChecked();
  expect(writes(scenario)).toEqual([]);
});

test("허브가 응답하지 않으면 적용됐는지 알 수 없고 짝의 값까지 입력해 저장한다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"], opsStatusReply: { body: { ...SAMPLE_OPS_STATUS, connections: { state: "unknown" }, visitors: { state: "unknown" } } } });
  await openTopic(page, "접속과 거절");

  await expect(valueButton(page, "실시간 연결")).toHaveText("알 수 없음");
  await valueButton(page, "실시간 연결").click();
  await editorInput(page, "실시간 연결").fill("500");
  await editor(page, "실시간 연결").getByRole("textbox", { name: "방문자 연결 상한" }).fill("250");
  const held = scenario.hold("/v1/ops/realtime-limits");
  await editor(page, "실시간 연결").getByRole("button", { name: "저장" }).click();

  expect((await held.received).postDataJSON()).toEqual({ maxConnections: 500, maxVisitorConnections: 250 });
  const saved = settingsWith({ realtimeLimits: { maxConnections: 500, maxVisitorConnections: 250 } });
  scenario.reply("/v1/ops/service-settings", { body: saved });
  held.reply({ body: saved });
  await expect(settingsRegion(page).getByRole("status")).toHaveText("적용됐는지 알 수 없습니다. 실시간 허브가 응답하면 저장한 값을 적용합니다");
});

test("허브 한도를 모르면 알 수 없다고 알리고 셋을 함께 입력받는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ feedLimits: null }) });
  await openTopic(page, "접속과 거절");

  await expect(settingsRegion(page)).toContainText("지금 값을 알 수 없습니다");
  await valueButton(page, "방문자 종목").click();
  await expect(editor(page, "방문자 종목").getByRole("textbox")).toHaveCount(3);
});

test("AI 키와 메일 서버가 없으면 그 설정을 끄고 이유를 보이며 예산은 바꿀 수 있다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { body: settingsWith({ assist: { ...SAMPLE_SERVICE_SETTINGS.assist, enabled: false, keyConfigured: false }, mail: { serverConfigured: false, dailyLimit: 300 } }) });
  await openTopic(page, "AI 보조");

  await expect(choice(page, "AI 보조", "켜짐")).toBeDisabled();
  await expect(settingsRegion(page)).toContainText("공급자 키가 없어 켤 수 없습니다");
  await expect(valueButton(page, "계정별 AI 하루 횟수")).toBeDisabled();
  await expect(valueButton(page, "계정별 AI 한 달 횟수")).toBeDisabled();
  await expect(settingsRegion(page)).toContainText("AI 공급자 키가 없어 바꿀 수 없습니다");
  await expect(valueButton(page, "오늘 AI 비용")).toBeEnabled();

  await topic(page, "로그인 메일").click();
  await expect(valueButton(page, "로그인 메일 하루 발송 수")).toBeDisabled();
  await expect(settingsRegion(page)).toContainText("메일 서버가 없어 바꿀 수 없습니다");
});

test("설정을 받지 못하면 설정 자리에만 이유를 보이고 상태는 남는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  scenario.reply("/v1/ops/service-settings", { status: 500, body: { code: "internal", message: "실패" } });
  await openTopic(page, "접속과 거절");

  await expect(settingsRegion(page)).toContainText("서비스 설정을 불러오지 못했습니다");
  await expect(trafficSection(page)).toBeVisible();
  await expect(topicTitles(page)).toHaveCount(8);
});

const HELP: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  ["접속과 거절", [
    ["실시간 연결", "실시간 시세를 받는 연결의 최대 수입니다"],
    ["방문자 연결", "로그인하지 않은 사람이 쓸 수 있는 몫입니다"],
    ["방문자 종목", "실시간으로 받는 종목 수입니다"],
    ["같은 주소의 방문자 연결", "같은 인터넷 주소(IP)에서"],
    ["계정당 실시간 연결", "계정 하나가 동시에 열 수 있는"],
  ]],
  ["공개와 가입", [
    ["방문자 공개", "로그인하지 않은 사람이 볼 수 있는 범위입니다"],
    ["가입", "새 가입을 받을지 정합니다"],
    ["계정", "만들 수 있는 계정의 최대 수입니다"],
  ]],
  ["AI 보조", [
    ["AI 보조", "AI 도우미를 켜고 끕니다"],
    ["오늘 AI 비용", "하루에 쓰는 AI 비용을 합친 상한입니다"],
    ["계정별 AI 하루 횟수", "하루에 AI 도우미를 쓸 수 있는 횟수입니다"],
    ["계정별 AI 한 달 횟수", "한 달에 AI 도우미를 쓸 수 있는 횟수입니다"],
  ]],
  ["로그인 메일", [["로그인 메일 하루 발송 수", "지난 24시간 동안 서버 전체가"]]],
];

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function setupOpsCommunity(page: Page, scenario: Scenario, seeds: Pick<CommunityFixtureOptions, "broadcasts" | "reports" | "sanctions" | "posts" | "chatMessages" | "chatPauses">): Promise<CommunityFixture> {
  await page.clock.setFixedTime(scenario.now);
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  return new CommunityFixture(scenario, { accountId: "acct-op", roles: ["operator"], now: () => scenario.now, ...seeds });
}

const sent = (scenario: Scenario, path: string) => writes(scenario).find((request) => new URL(request.url()).pathname === path)!;

const HOUR = 3_600_000;

function sampleMessages(now: number) {
  return [
    makeSampleBroadcast({ id: "bc-live", title: "연말 휴장 안내", severity: "important", visibleUntilMs: now + 24 * HOUR }),
    makeSampleBroadcast({ id: "bc-expired", title: "지표 코드 기능 추가", visibleUntilMs: now - HOUR }),
    makeSampleBroadcast({ id: "bc-retracted", title: "로그인 점검 안내", visibleUntilMs: now + HOUR, retractedAtMs: now - HOUR }),
  ];
}

const report = (now: number, patch: Partial<OpsReportItem> & Pick<OpsReportItem, "id" | "targetKind" | "targetPreview">): OpsReportItem => ({
  targetId: `target-${patch.id}`,
  reporterAccount: "acct-reporter",
  reason: "광고",
  status: "open",
  createdAtMs: now - HOUR,
  reviewedBy: null,
  reviewedAtMs: null,
  targetAuthorAccount: "acct-spammer",
  targetAuthorName: "새벽매매",
  targetHidden: false,
  targetFolded: false,
  targetEditorPick: false,
  targetReportCount: 1,
  ...patch,
});

const sampleReports = (now: number): readonly OpsReportItem[] => [
  report(now, { id: "rep-post", targetKind: "post", targetPreview: "오픈채팅으로 오시면 무료로 드립니다", targetReportCount: 3, targetFolded: true }),
  report(now, { id: "rep-comment", targetKind: "comment", targetPreview: "그따위로 할 거면 접어라", reason: "욕설", targetAuthorName: "단타왕", targetAuthorAccount: null }),
  report(now, { id: "rep-done", targetKind: "post", targetPreview: "이미 검토한 글", status: "reviewed" }),
];

const sampleSanctions = (now: number): readonly SanctionItem[] => [
  { id: "s-live", accountId: "usr_7c1e", duration: "7d", reason: "도배", expiresAtMs: now + 24 * HOUR, issuedBy: "acct-op", createdAtMs: now - HOUR, liftedAtMs: null, active: true },
  { id: "s-lifted", accountId: "usr_a04d", duration: "permanent", reason: "광고", expiresAtMs: null, issuedBy: "acct-op", createdAtMs: now - 2 * HOUR, liftedAtMs: now - HOUR, active: false },
];

test("공지·메시지는 게시 중과 지난 메시지를 거르고 다른 메시지를 보고 와도 초안을 지키며 보내고 거둔다", async ({ page, scenario }) => {
  await setupOpsCommunity(page, scenario, { broadcasts: sampleMessages(scenario.now) });
  await page.goto("/ops");
  await tab(page, "공지·메시지").click();
  const main = opsMain(page);
  const listed = main.getByRole("list", { name: "보낸 메시지" }).getByRole("button");

  await expect(filter(page, /^게시 중 1$/)).toBeChecked();
  await expect(listed).toHaveText([/연말 휴장 안내게시 중중요.*까지/]);
  await filter(page, /^지난 메시지 2$/).click();
  await expect(listed).toHaveText([/지표 코드 기능 추가만료.*만료/, /로그인 점검 안내거둠.*거둠/]);

  const title = main.getByRole("textbox", { name: "제목" });
  const preview = main.getByRole("region", { name: "사용자에게 보이는 모습" });
  await title.fill("점검 안내");
  await main.getByRole("textbox", { name: "본문" }).fill("내일 새벽에 점검합니다");
  await expect(preview).toContainText("점검 안내내일 새벽에 점검합니다알림 목록에만 보입니다");
  await main.getByRole("radiogroup", { name: "종류" }).getByRole("radio", { name: "둘 다" }).click();
  await main.getByRole("radiogroup", { name: "중요도" }).getByRole("radio", { name: "중요" }).click();
  await expect(preview).toContainText("띠로 한 번 뜨고 게시판 공지 글로도 올라갑니다");

  await listed.filter({ hasText: "지표 코드 기능 추가" }).click();
  await expect(main.getByRole("heading", { name: "지표 코드 기능 추가" })).toBeVisible();
  await main.getByRole("button", { name: "새 메시지" }).click();
  await expect(title).toHaveValue("점검 안내");

  await main.getByRole("button", { name: "발송", exact: true }).click();
  await page.getByRole("alertdialog", { name: "메시지를 발송할까요?" }).getByRole("button", { name: "발송" }).click();
  await expect(toasts(page)).toContainText("메시지를 발송했습니다");
  await expect(title).toHaveValue("");
  await expect(filter(page, /^게시 중 2$/)).toBeChecked();
  expect(sent(scenario, "/v1/ops/broadcasts").postDataJSON()).toMatchObject({ kind: "both", severity: "important", title: "점검 안내", body: "내일 새벽에 점검합니다" });

  await listed.filter({ hasText: "연말 휴장 안내" }).click();
  await main.getByRole("button", { name: "거두기" }).click();
  await page.getByRole("alertdialog", { name: "발송한 메시지를 거둘까요?" }).getByRole("button", { name: "거두기" }).click();
  await expect(filter(page, /^지난 메시지 3$/)).toBeVisible();
  await expect(main.getByRole("button", { name: "거두기" })).toHaveCount(0);
  expect(sent(scenario, "/v1/ops/broadcasts/bc-live/retract")).toBeDefined();
});

test("새 메시지의 도움말은 누르면 뜨고 그 줄의 고르기를 가리지 않는다", async ({ page, scenario }) => {
  await setupOpsCommunity(page, scenario, {});
  await page.goto("/ops");
  await tab(page, "공지·메시지").click();

  for (const [name, text] of [["종류", "어디에 보일지 정합니다"], ["중요도", "중요로 보내면 화면 위에 띠로도"], ["표시 기간", "이 기간이 지나면 메시지가 저절로 내려갑니다"]] as const) {
    const help = opsMain(page).getByRole("button", { name: `${name} 설명`, exact: true });
    await help.click();
    const bubble = page.getByRole("tooltip").filter({ hasText: text });
    await expect(bubble).toBeVisible();
    const bubbleBox = (await bubble.boundingBox())!;
    const control = help.locator("xpath=ancestor::*[@data-help-row]").getByRole("radiogroup");
    expect(overlaps(bubbleBox, (await control.boundingBox())!), name).toBe(false);
    await help.click();
    await expect(bubble).toHaveCount(0);
  }
});

test("신고·제재는 검토할 신고 수를 탭에 보이고 글을 숨기고 작성자를 제재한다", async ({ page, scenario }) => {
  await setupOpsCommunity(page, scenario, { reports: sampleReports(scenario.now), posts: [makeSamplePost({ id: "target-rep-post", title: "신고된 글" })] });
  await page.goto("/ops");
  const main = opsMain(page);
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재2");
  await tab(page, "신고·제재").click();

  await expect(filter(page, /^신고 2$/)).toBeChecked();
  const open = main.getByRole("list", { name: "열린 신고" }).getByRole("button");
  await expect(open).toHaveCount(2);
  await expect(open.filter({ hasText: "오픈채팅" })).toContainText("신고 3건게시글, 새벽매매");
  await expect(main.getByRole("list", { name: "검토한 신고" }).getByRole("button")).toContainText("검토 완료");

  await open.filter({ hasText: "접어라" }).click();
  await expect(main.getByRole("heading", { name: "단타왕의 댓글" })).toBeVisible();
  await expect(main.getByRole("textbox", { name: "숨김 사유" })).toHaveCount(0);
  await expect(main.getByRole("region", { name: "작성자 제재" })).toHaveCount(0);

  await open.filter({ hasText: "오픈채팅" }).click();
  await expect(main.getByRole("button", { name: "신고 해제" })).toBeVisible();
  await expect(main.getByRole("button", { name: "운영 추천", exact: true })).toBeVisible();
  await main.getByRole("textbox", { name: "숨김 사유" }).fill("광고 글");
  await main.getByRole("button", { name: "숨기기" }).click();
  await expect(toasts(page)).toContainText("글을 숨겼습니다");
  expect(sent(scenario, "/v1/ops/community/posts/target-rep-post/hide").postDataJSON()).toEqual({ hidden: true, reason: "광고 글" });
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재1");

  const sanction = main.getByRole("region", { name: "작성자 제재" });
  await expect(sanction.getByRole("textbox", { name: "제재 사유" })).toHaveValue("광고");
  await sanction.getByRole("radiogroup", { name: "제재 기간" }).getByRole("radio", { name: "7일" }).click();
  await sanction.getByRole("button", { name: "제재 적용" }).click();
  await expect(filter(page, /^제재 중 1$/)).toBeVisible();
  expect(sent(scenario, "/v1/ops/community/sanctions").postDataJSON()).toEqual({ accountId: "acct-spammer", duration: "7d", reason: "광고" });
});

const DAY = 24 * HOUR;

const sampleChat = (now: number): NonNullable<CommunityFixtureOptions["chatMessages"]> => ([
  { id: 1, accountId: "acct-turtle", authorName: "느린거북", body: "나흘 전에 한 말", createdAtMs: now - 4 * DAY },
  { id: 2, accountId: "acct-turtle", authorName: "느린거북", body: "이틀 전에 한 말", createdAtMs: now - 2 * DAY },
  { id: 3, accountId: "acct-spammer", authorName: "새벽매매", body: "광고 첫 번째", createdAtMs: now - 5 * HOUR },
  { id: 4, accountId: "acct-turtle", authorName: "느린거북", body: "광고 누르지 마세요", createdAtMs: now - HOUR / 2 },
  { id: 5, accountId: "acct-spammer", authorName: "새벽매매", body: "광고 두 번째", createdAtMs: now - HOUR / 3 },
] as const).map((message) => ({ ...message, authorIsOperator: false, isMine: false, hidden: false }));

async function openOpsChat(page: Page, scenario: Scenario) {
  await setupOpsCommunity(page, scenario, { chatMessages: sampleChat(scenario.now), reports: [report(scenario.now, { id: "rep-chat", targetKind: "chat", targetId: "3", targetPreview: "광고 첫 번째" })] });
  await page.goto("/ops");
  await tab(page, "신고·제재").click();
  await filter(page, /^채팅$/).click();
  const rows = opsMain(page).getByRole("list", { name: "채팅 메시지" }).locator(".ops-row");
  await expect(rows).toHaveCount(5);
  return rows;
}

const eraseRequest = (scenario: Scenario) => sent(scenario, "/v1/ops/community/chat/erase").postDataJSON();

test("채팅 보기에서 메시지를 찾아 고른 것만 지우고 한 사람의 메시지를 모두 지운다", async ({ page, scenario }) => {
  const rows = await openOpsChat(page, scenario);
  const main = opsMain(page);
  await expect(rows.first()).toContainText("광고 두 번째");
  await main.getByRole("searchbox", { name: "이름이나 내용으로 찾기" }).fill("느린거북");
  await expect(rows).toHaveCount(3);
  await main.getByRole("checkbox", { name: "느린거북: 나흘 전에 한 말 고르기" }).check();
  await main.getByRole("checkbox", { name: "느린거북: 이틀 전에 한 말 고르기" }).check();
  await main.getByRole("button", { name: "고른 2건 삭제" }).click();
  const chosen = page.getByRole("dialog", { name: "고른 메시지를 지울까요?" });
  await expect(chosen.getByRole("status")).toHaveText("2건을 모두에게서 지웁니다. 되돌릴 수 없습니다.");
  await chosen.getByRole("button", { name: "2건 지우기" }).click();
  await expect(toasts(page)).toContainText("메시지 2건을 지웠습니다");
  await expect(rows).toHaveCount(1);
  await expect(main.getByRole("button", { name: "비우기", exact: true })).toBeVisible();

  await main.getByRole("searchbox", { name: "이름이나 내용으로 찾기" }).fill("");
  await expect(rows).toHaveCount(3);
  await rows.filter({ hasText: "광고 첫 번째" }).click();
  await expect(main.getByRole("heading", { name: "새벽매매의 메시지" })).toBeVisible();
  await expect(main.getByRole("list", { name: "앞뒤 대화" }).getByRole("listitem")).toHaveCount(3);
  await main.getByRole("button", { name: "이 사람 메시지 모두 삭제 (2)" }).click();
  const author = page.getByRole("dialog", { name: "새벽매매의 메시지를 모두 지울까요?" });
  await expect(author.getByRole("status")).toContainText("이 가운데 1건은 신고된 메시지라");
  await author.getByRole("button", { name: "2건 지우기" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("광고 누르지 마세요");
});

for (const [range, count, scope] of [
  ["최근 1시간", 2, { kind: "recent", hours: 1 }],
  ["최근 24시간", 3, { kind: "recent", hours: 24 }],
  ["1일 지난 것", 2, { kind: "older", days: 1 }],
  ["3일 지난 것", 1, { kind: "older", days: 3 }],
] as const) {
  test(`채팅 비우기에서 ${range}을 고르면 그 범위의 건수를 보이고 지운다`, async ({ page, scenario }) => {
    const rows = await openOpsChat(page, scenario);
    await opsMain(page).getByRole("button", { name: "비우기", exact: true }).click();
    const drop = page.getByRole("dialog", { name: "채팅 비우기" });
    await drop.getByRole("radio", { name: range }).click();
    await expect(drop.getByRole("status")).toContainText(`${count}건을 모두에게서 지웁니다`);
    await drop.getByRole("button", { name: `${count}건 지우기` }).click();
    await expect(rows).toHaveCount(5 - count);
    expect(eraseRequest(scenario)).toEqual({ scope, asOfMs: scenario.now });
  });
}

test("채팅 전체 비우기는 비우기를 입력해야 지울 수 있다", async ({ page, scenario }) => {
  await openOpsChat(page, scenario);
  const main = opsMain(page);
  await main.getByRole("button", { name: "비우기", exact: true }).click();
  const drop = page.getByRole("dialog", { name: "채팅 비우기" });
  await drop.getByRole("radio", { name: "전체" }).click();
  const erase = drop.getByRole("button", { name: "5건 지우기" });
  await expect(erase).toBeDisabled();
  await drop.getByRole("textbox", { name: "확인하려면 비우기 입력" }).fill("비우기");
  await erase.click();
  await expect(main.getByText("채팅이 없습니다")).toBeVisible();
  await expect(main.getByText("고른 메시지가 없습니다")).toBeVisible();
});

test("휴대폰에서도 채팅 비우기와 메시지 상세가 화면을 넘지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize(PHONE.viewport);
  const rows = await openOpsChat(page, scenario);
  const main = opsMain(page);
  await main.getByRole("button", { name: "비우기", exact: true }).click();
  const drop = page.getByRole("dialog", { name: "채팅 비우기" });
  await expect(drop.getByRole("button", { name: "2건 지우기" })).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);
  await drop.getByRole("button", { name: "취소" }).click();
  await rows.first().click();
  await expect(main.getByRole("button", { name: "이 사람 메시지 모두 삭제 (2)" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await main.getByRole("button", { name: "메시지 삭제" }).click();
  await page.getByRole("dialog", { name: "메시지를 지울까요?" }).getByRole("button", { name: "1건 지우기" }).click();
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toBeVisible();
});

test("도배로 멈춘 채팅은 제재 목록에 보이고 세 번째부터 탭 수에 들어가며 풀거나 제재할 수 있다", async ({ page, scenario }) => {
  const now = scenario.now;
  await setupOpsCommunity(page, scenario, {
    chatPauses: [
      { id: "cps-third", accountId: "acct-spammer", authorName: "새벽매매", reason: "repeat", step: 3, startedAtMs: now - HOUR / 6, untilMs: now + (5 * HOUR) / 6, liftedAtMs: null, active: true },
      { id: "cps-first", accountId: "acct-turtle", authorName: "느린거북", reason: "burst", step: 1, startedAtMs: now - 30_000, untilMs: now + 30_000, liftedAtMs: null, active: true },
      { id: "cps-old", accountId: "acct-spammer", authorName: "새벽매매", reason: "repeat", step: 2, startedAtMs: now - HOUR, untilMs: now - (5 * HOUR) / 6, liftedAtMs: null, active: false },
    ],
  });
  await page.goto("/ops");
  const main = opsMain(page);
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재1");
  await tab(page, "신고·제재").click();
  await filter(page, /^제재 중 2$/).click();
  const paused = main.getByRole("list", { name: "도배로 멈춘 채팅" }).getByRole("button");
  await expect(paused.filter({ hasText: "느린거북" })).toContainText("자동 1분쉬지 않고 보냄, 24시간 안에 1번째");
  await expect(main.getByRole("list", { name: "최근 7일에 멈췄던 채팅" }).getByRole("button")).toContainText("끝남");

  await paused.filter({ hasText: "새벽매매" }).click();
  await expect(main.getByText("자동 1시간, ")).toBeVisible();
  await expect(main.getByRole("region", { name: "작성자 제재" }).getByRole("textbox", { name: "제재 사유" })).toHaveValue("채팅 도배");
  await main.getByRole("button", { name: "해제", exact: true }).click();
  await expect(toasts(page)).toContainText("채팅 멈춤을 해제했습니다");
  await expect(paused).toHaveCount(1);
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재");
});

test("처리하던 신고와 적던 제재는 새 신고가 와도 그대로 남고 새 신고 수는 탭에 보인다", async ({ page, scenario }) => {
  const fixture = await setupOpsCommunity(page, scenario, {
    reports: [report(scenario.now, { id: "rep-a", targetKind: "post", targetPreview: "가해 글", targetAuthorName: "가해자", targetAuthorAccount: "acct-a" })],
    posts: [makeSamplePost({ id: "target-rep-a", title: "가해 글" })],
  });
  await page.goto("/ops");
  const main = opsMain(page);
  await tab(page, "신고·제재").click();
  const sanction = main.getByRole("region", { name: "작성자 제재" });
  await sanction.getByRole("radio", { name: "영구" }).click();
  await sanction.getByRole("textbox", { name: "제재 사유" }).fill("반복 광고");

  fixture.reports.unshift(report(scenario.now, { id: "rep-new", targetKind: "post", targetPreview: "새 글", targetAuthorName: "무관한사람", targetAuthorAccount: "acct-b" }));
  await page.clock.runFor(31_000);

  await expect(tab(page, "신고·제재")).toHaveText("신고·제재2");
  await expect(main.getByRole("heading", { name: "가해자의 게시글" })).toBeVisible();
  await expect(sanction.getByRole("radio", { name: "영구" })).toBeChecked();
  await expect(sanction.getByRole("textbox", { name: "제재 사유" })).toHaveValue("반복 광고");
});

test("접히지 않은 게시글 신고도 해제하면 검토한 신고로 가고 탭 수가 준다", async ({ page, scenario }) => {
  await setupOpsCommunity(page, scenario, {
    reports: [report(scenario.now, { id: "rep-single", targetKind: "post", targetPreview: "한 번 신고된 글" })],
    posts: [makeSamplePost({ id: "target-rep-single", title: "한 번 신고된 글" })],
  });
  await page.goto("/ops");
  const main = opsMain(page);
  await tab(page, "신고·제재").click();
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재1");

  await main.getByRole("button", { name: "신고 해제" }).click();

  await expect(toasts(page)).toContainText("신고를 해제했습니다");
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재");
  await expect(main.getByRole("list", { name: "검토한 신고" }).getByRole("button")).toContainText("한 번 신고된 글");
  await expect(main.getByRole("button", { name: "신고 해제" })).toHaveCount(0);
});

test("지운 글의 신고는 숨기기와 운영 추천 없이 신고 해제만 할 수 있다", async ({ page, scenario }) => {
  await setupOpsCommunity(page, scenario, {
    reports: [report(scenario.now, { id: "rep-gone", targetKind: "post", targetPreview: null, targetAuthorName: null, targetAuthorAccount: null })],
  });
  await page.goto("/ops");
  const main = opsMain(page);
  await tab(page, "신고·제재").click();
  await expect(main.getByRole("heading", { name: "알 수 없음의 게시글" })).toBeVisible();
  await expect(main.getByRole("textbox", { name: "숨김 사유" })).toHaveCount(0);
  await expect(main.getByRole("button", { name: "숨기기" })).toHaveCount(0);
  await expect(main.getByRole("button", { name: "운영 추천", exact: true })).toHaveCount(0);

  await main.getByRole("button", { name: "신고 해제" }).click();

  await expect(toasts(page)).toContainText("신고를 해제했습니다");
  await expect(tab(page, "신고·제재")).toHaveText("신고·제재");
  await expect(main.getByRole("button", { name: "신고 해제" })).toHaveCount(0);
  expect(sent(scenario, "/v1/ops/community/posts/target-rep-gone/resolve-reports").method()).toBe("POST");
});

for (const [targetKind, label] of [["post", "게시글"], ["comment", "댓글"]] as const) {
  test(`지운 ${label}의 신고에서도 작성자를 보고 제재한다`, async ({ page, scenario }) => {
    await setupOpsCommunity(page, scenario, {
      reports: [report(scenario.now, { id: "rep-gone", targetKind, targetPreview: null })],
    });
    await page.goto("/ops");
    const main = opsMain(page);
    await tab(page, "신고·제재").click();
    await expect(main.getByRole("heading", { name: `새벽매매의 ${label}` })).toBeVisible();

    const sanction = main.getByRole("region", { name: "작성자 제재" });
    await sanction.getByRole("button", { name: "제재 적용" }).click();

    await expect(filter(page, /^제재 중 1$/)).toBeVisible();
    expect(sent(scenario, "/v1/ops/community/sanctions").postDataJSON()).toMatchObject({ accountId: "acct-spammer", reason: "광고" });
  });
}

for (const [targetKind, label, collection] of [["comment", "댓글", "comments"], ["chat", "채팅", "chat"]] as const) {
  test(`${label} 신고도 해제하면 검토한 신고로 가고 탭 수가 준다`, async ({ page, scenario }) => {
    await setupOpsCommunity(page, scenario, {
      reports: [
        report(scenario.now, { id: "rep-first", targetKind, targetPreview: "신고된 말", targetId: "target-talk", targetReportCount: 2 }),
        report(scenario.now, { id: "rep-second", targetKind, targetPreview: "신고된 말", targetId: "target-talk", targetReportCount: 2, reporterAccount: "acct-other" }),
        report(scenario.now, { id: "rep-rest", targetKind: "post", targetPreview: "남는 글" }),
      ],
    });
    await page.goto("/ops");
    const main = opsMain(page);
    await tab(page, "신고·제재").click();
    await expect(tab(page, "신고·제재")).toHaveText("신고·제재3");
    await expect(main.getByRole("heading", { name: `새벽매매의 ${label}` })).toBeVisible();

    await main.getByRole("button", { name: "신고 해제" }).click();

    await expect(toasts(page)).toContainText("신고를 해제했습니다");
    await expect(tab(page, "신고·제재")).toHaveText("신고·제재1");
    await expect(main.getByRole("list", { name: "검토한 신고" }).getByRole("button")).toHaveCount(2);
    await expect(main.getByRole("button", { name: "신고 해제" })).toHaveCount(0);
    expect(sent(scenario, `/v1/ops/community/${collection}/target-talk/resolve-reports`).method()).toBe("POST");
  });
}

test("제재 중 목록에서 새 제재를 걸고 해제한다", async ({ page, scenario }) => {
  await setupOpsCommunity(page, scenario, { sanctions: sampleSanctions(scenario.now) });
  await page.goto("/ops");
  await tab(page, "신고·제재").click();
  const main = opsMain(page);
  await filter(page, /^제재 중 1$/).click();
  const active = main.getByRole("list", { name: "적용 중인 제재" }).getByRole("button");
  await expect(active).toHaveText([/usr_7c1e7일도배.*까지/]);
  await expect(main.getByRole("list", { name: "끝난 제재" }).getByRole("button")).toHaveText([/usr_a04d해제됨광고기한 없음/]);

  await main.getByRole("button", { name: "새 제재" }).click();
  await main.getByRole("button", { name: "제재 적용" }).click();
  await expect(main.getByRole("alert")).toHaveText("계정 ID를 입력하세요");
  await main.getByRole("textbox", { name: "제재할 계정 ID" }).fill("usr_new");
  await main.getByRole("textbox", { name: "제재 사유" }).fill("욕설");
  await main.getByRole("button", { name: "제재 적용" }).click();
  await expect(main.getByRole("heading", { name: "usr_new" })).toBeVisible();
  await expect(active).toHaveCount(2);

  await main.getByRole("button", { name: "해제", exact: true }).click();
  await expect(toasts(page).filter({ hasText: "제재를 해제했습니다" })).toBeVisible();
  await expect(active).toHaveCount(1);
  await expect(main.getByRole("heading", { name: "usr_new" })).toBeVisible();
  await expect(main.getByRole("button", { name: "해제", exact: true })).toHaveCount(0);
});

for (const [topicName, helps] of HELP) {
  test(`${topicName}의 설정 도움말은 누르면 뜨고 그 줄의 수와 단추를 가리지 않는다`, async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    await openTopic(page, topicName);

    for (const [name, text] of helps) {
      const help = settingsRegion(page).getByRole("button", { name: `${name} 설명`, exact: true });
      await help.click();
      const bubble = page.getByRole("tooltip").filter({ hasText: text });
      await expect(bubble).toBeVisible();
      await expect(help).toHaveAttribute("aria-expanded", "true");
      const row = help.locator("xpath=ancestor::*[@data-help-row]");
      const bubbleBox = (await bubble.boundingBox())!;
      for (const control of await row.locator(".ops-lim-values, .ui-seg").all()) expect(overlaps(bubbleBox, (await control.boundingBox())!), name).toBe(false);
      await expect(editor(page, name)).toHaveCount(0);
      await help.click();
      await expect(bubble).toHaveCount(0);
    }
  });
}

test("도움말은 키보드 초점과 마우스로도 열리고 입력 중 Esc는 풍선만 닫는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "공개와 가입");
  const help = settingsRegion(page).getByRole("button", { name: "계정 설명", exact: true });
  const bubble = page.getByRole("tooltip").filter({ hasText: "만들 수 있는 계정의 최대 수입니다" });

  await choice(page, "가입", "열림").focus();
  await page.keyboard.press("Tab");
  await expect(help).toBeFocused();
  await expect(bubble).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(bubble).toHaveCount(0);

  await valueButton(page, "계정").click();
  await editorInput(page, "계정").fill("70");
  await help.hover();
  await expect(bubble).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
  await expect(editorInput(page, "계정")).toHaveValue("70");
  await page.keyboard.press("Escape");
  await expect(editor(page, "계정")).toHaveCount(0);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("공지·메시지와 신고·제재도 목록에서 내용으로 갔다가 돌아온다", async ({ page, scenario }) => {
    await setupOpsCommunity(page, scenario, { broadcasts: sampleMessages(scenario.now), reports: sampleReports(scenario.now), sanctions: sampleSanctions(scenario.now) });
    await page.goto("/ops");
    const main = opsMain(page);
    const back = main.getByRole("button", { name: "목록으로" });

    for (const [name, row, heading] of [
      ["공지·메시지", /^연말 휴장 안내/, "연말 휴장 안내"],
      ["신고·제재", /^그따위로/, "단타왕의 댓글"],
    ] as const) {
      await tab(page, name).click();
      const item = main.getByRole("button", { name: row });
      await expect(main.getByRole("heading", { name: heading })).toBeHidden();
      await item.click();
      await expect(main.getByRole("heading", { name: heading })).toBeVisible();
      await expect(item).toBeHidden();
      await expect(back).toBeFocused();
      await expectNoHorizontalScroll(page);
      await back.click();
      await expect(item).toBeFocused();
    }

    await tab(page, "공지·메시지").click();
    await main.getByRole("button", { name: "새 메시지" }).click();
    await main.getByRole("button", { name: "중요도 설명" }).click();
    await expect(page.getByRole("tooltip")).toContainText("중요로 보내면 화면 위에 띠로도");
    await expectNoHorizontalScroll(page);
  });

  test("내용을 보던 중 상태를 받지 못하면 그 자리에서 알리고 다시 받는다", async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    await page.goto("/ops");
    await topic(page, "실시간 허브").tap();
    scenario.reply("/v1/ops/status", { status: 500, body: { code: "internal", message: "실패" } });
    await page.clock.runFor(11_000);
    await expect(opsMain(page).getByText("서비스 상태를 불러오지 못했습니다")).toBeVisible();
    scenario.reply("/v1/ops/status", { body: SAMPLE_OPS_STATUS });
    await opsMain(page).getByRole("button", { name: "다시 시도" }).tap();
    await expect(opsMain(page)).toContainText("2,400");
  });

  test("목록을 먼저 보이고 항목을 누르면 내용으로 가며 목록으로 돌아오면 그 줄에 초점이 있다", async ({ page, scenario }) => {
    setupPublicOpsSession(scenario, { roles: ["operator"] });
    await page.goto("/ops");

    await expect(topicTitles(page)).toHaveCount(8);
    const back = opsMain(page).getByRole("button", { name: "목록으로" });
    await expect(back).toBeHidden();
    await expect(settingsRegion(page)).toBeHidden();

    await topic(page, "공개와 가입").tap();
    await expect(back).toBeVisible();
    await expect(topicTitles(page).first()).toBeHidden();
    const help = settingsRegion(page).getByRole("button", { name: "계정 설명", exact: true });
    await help.tap();
    await expect(page.getByRole("tooltip")).toContainText("만들 수 있는 계정의 최대 수입니다");
    await expect(editor(page, "계정")).toHaveCount(0);
    await help.tap();
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    await back.tap();
    await expect(topic(page, "공개와 가입")).toBeFocused();
    await expect(back).toBeHidden();
  });
});

function trafficSection(page: Page) {
  return opsMain(page).getByRole("region", { name: "접속과 거절" });
}

const TRAFFIC_AXIS_WIDTH = 44;

async function pointAtSlot(panel: Locator, slot: number, count: number) {
  const graph = panel.getByRole("img");
  const box = (await graph.boundingBox())!;
  await graph.hover({ position: { x: TRAFFIC_AXIS_WIDTH + ((slot + 0.5) / count) * (box.width - TRAFFIC_AXIS_WIDTH), y: 40 } });
}

test("접속과 거절: 기간을 바꾸면 그 range로 다시 받아 두 그래프가 바뀐다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "접속과 거절");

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
  await openTopic(page, "접속과 거절");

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
  await openTopic(page, "접속과 거절");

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
  await openTopic(page, "접속과 거절");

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
  await openTopic(page, "접속과 거절");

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
  await openTopic(page, "접속과 거절");

  const refusals = trafficSection(page).getByRole("group", { name: "거절 수", exact: true });
  await expect(refusals.getByRole("img")).toBeVisible();
  const lefts = await refusals.locator(".ops-traffic-axis").evaluateAll((labels) => labels.map((label) => (label as SVGTextElement).getBBox().x));
  expect(lefts.length).toBeGreaterThan(3);
  expect(Math.min(...lefts)).toBeGreaterThanOrEqual(0);
});

test("접속과 거절: 상태 조회가 실패해도 그래프와 고른 기간이 남는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await openTopic(page, "접속과 거절");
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
  await openTopic(page, "접속과 거절");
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

test("시세 지연: 가리킨 시각의 지연과 인터넷 응답, 키마다 마지막 1분을 보인다", async ({ page, scenario }) => {
  const status = SAMPLE_COLLECTOR_STATUS_PAGE.status!;
  const quote_lag = [{ minute: OPS_GENERATED_AT / 60 - 1.2, books: 9_120, median_secs: 15, max_secs: 37 }].map((lag) => ({ ...lag, minute: Math.floor(lag.minute) }));
  const keys = status.keys.map((key, index) => (index === 0 ? { ...key, quote_lag } : key));
  setupPublicOpsSession(scenario, { roles: ["operator"], collectorStatus: { ...SAMPLE_COLLECTOR_STATUS_PAGE, status: { ...status, keys } } });
  await page.goto("/ops");
  await tab(page, "시세 수신").click();
  await expect(topic(page, "시세 지연")).toContainText(`${status.keys[0]!.name} 15초 늦음`);
  await topic(page, "시세 지연").click();

  const section = opsMain(page).getByRole("region", { name: "시세 지연" });
  const delay = section.getByRole("group", { name: "호가 지연", exact: true });
  await pointAtSlot(delay, OPS_LATE_SLOT, sampleOpsTraffic("today").connections.length);
  await expect(delay).toContainText("09:01");
  await expect(delay.getByRole("definition")).toHaveText(["37초", "60초"]);
  await expect(section.getByRole("group", { name: "응답 없음", exact: true }).getByRole("definition")).toHaveText(["0번", "1번"]);
  await expect(opsMain(page).getByRole("table", { name: "키별 호가 지연" })).toContainText("15초");
  await assertNoForbiddenCopy(page, opsMain(page));
});
