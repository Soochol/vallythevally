import type { CollectorAccessState } from "../src/api/generated/CollectorAccessState";
import type { CollectorCoverage } from "../src/api/generated/CollectorCoverage";
import type { CollectorDisk } from "../src/api/generated/CollectorDisk";
import type { CollectorStatus } from "../src/api/generated/CollectorStatus";
import type { CollectorStatusPage } from "../src/api/generated/CollectorStatusPage";
import type { DaemonJudgment } from "../src/api/generated/DaemonJudgment";
import { expect, test, type Scenario } from "./harness";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";

const GB = 1024 ** 3;
const RECEIVED_AT = Date.parse("2026-11-18T09:30:12+09:00") / 1000;

const STATUS: CollectorStatus = {
  date: 20261118,
  phase: "collecting",
  today: { planned_stocks: 2600, receiving_stocks: 2380, register_failed_batches: 1, disconnected_stocks: 190, handed_off_stocks: 30, excluded_stocks: 12 },
  keys: [
    { name: "수집-01", app_key_hash_prefix: "a1b2c3d4", role: "collecting", state: "receiving", stocks: 190, messages_per_second: 412.5, register_failures: 0, restarts: 0, rest: { planned_jobs: 0, finished_jobs: 0 } },
  ],
  universe_changes: { added: [], removed: [], renamed: [], halt_started: [], halt_lifted: [] },
  observation_day: { verdict: "observed", reasons: ["평일이고 공휴일이 아니다"] },
  alerts: [],
};

const COVERAGE: CollectorCoverage = { sent_at: "2026-11-18T09:30:12+09:00", days: [] };
const DISK: CollectorDisk = { sent_at: "2026-11-18T09:30:12+09:00", disk: { filesystem: { free_bytes: 800 * GB, total_bytes: 2048 * GB }, raw: [], store: [] } };
const statusPage = (judgment: DaemonJudgment, status: CollectorStatus | null = STATUS): CollectorStatusPage => ({
  judgment,
  status,
  sent_at: status ? "2026-11-18T09:30:12+09:00" : null,
  received_at: status ? RECEIVED_AT : null,
});

function serve(scenario: Scenario, access: CollectorAccessState, status: CollectorStatusPage = statusPage("healthy")) {
  scenario.reply("/api/collector/access", { body: { access } });
  scenario.reply("/api/collector/status", { body: status });
  scenario.reply("/api/collector/coverage", { body: COVERAGE });
  scenario.reply("/api/collector/disk", { body: DISK });
}

test.describe("360px 폭", () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test("현황판 페이지는 가로로 스크롤되지 않는다", async ({ page: p, scenario }) => {
    serve(scenario, "allowed", statusPage("down"));
    await p.goto("/collector");
    await expect(p.getByRole("table", { name: "키별 상태" })).toBeVisible();
    await expect.poll(() => p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });

  test("공백 없는 긴 낱말이 있어도 현황판 main이 가로로 넘치지 않는다", async ({ page: p, scenario }) => {
    const long = "가".repeat(120) + "A".repeat(120);
    const status: CollectorStatus = {
      ...STATUS,
      observation_day: { verdict: "observed", reasons: [long] },
      alerts: [{ at: "2026-11-18T07:35:00+09:00", kind: "plan_note", message: long }],
    };
    serve(scenario, "allowed", statusPage("healthy", status));
    await p.goto("/collector");
    await expect(p.getByRole("list", { name: "관측일 판단 근거" })).toContainText(long);
    await expect.poll(() => p.locator("main").evaluate((main) => main.scrollWidth - main.clientWidth)).toBe(0);
  });

  test("공백 없는 긴 모르는 판단·단계·판정·경보 종류가 있어도 현황판 main이 가로로 넘치지 않는다", async ({ page: p, scenario }) => {
    const long = "x".repeat(240);
    const status = {
      ...STATUS,
      phase: long,
      observation_day: { verdict: long, reasons: [] },
      alerts: [{ at: "2026-11-18T07:35:00+09:00", kind: long, message: "알 수 없는 종류" }],
    } as unknown as CollectorStatus;
    serve(scenario, "allowed", statusPage(long as DaemonJudgment, status));
    await p.goto("/collector");
    await expect(p.getByRole("status", { name: "감독 데몬" })).toContainText(long);
    await expect.poll(() => p.locator("main").evaluate((main) => main.scrollWidth - main.clientWidth)).toBe(0);
  });
});

test("F5: 수집 현황판 계정 메뉴에서 키 등록 마법사를 열고 로컬 로그아웃 시 홈으로 벗어난다", async ({ page: p, scenario }) => {
  scenario.live.account = {
    state: "signed_in",
    provider: "google",
    accountId: "0123456789abcdef0123",
    signedInAt: RECEIVED_AT,
    sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
  };
  scenario.live.kiwoomLink = { ...scenario.live.kiwoomLink, state: "noKey" };
  scenario.on(
    (url, req) => url.pathname === "/api/account/logout" && req.method() === "POST",
    () => {
      scenario.live.setAccount({ state: "signed_out" });
      return { body: { state: "signed_out" } };
    },
  );
  serve(scenario, "allowed");
  await p.goto("/collector");
  await expect(p.getByRole("heading", { name: "수집 현황판" })).toBeVisible();

  await p.getByTestId("account-menu-button").click();
  await p.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" }).click();
  const wizard = p.getByRole("dialog", { name: "처음 설정" });
  await expect(wizard).toBeVisible();
  await wizard.getByRole("button", { name: "나중에 하기" }).click();
  await expect(wizard).toBeHidden();

  await p.getByTestId("account-menu-button").click();
  const menu = p.getByRole("menu", { name: "계정 메뉴" });
  await menu.getByRole("menuitem", { name: "로그아웃" }).click();
  await menu.getByRole("alertdialog", { name: "로그아웃 확인" }).getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(p).toHaveURL(/\/$/);
  await expect(p.getByTestId("landing")).toBeVisible();
});

test("공개 모드 운영자는 /ops 수집 현황판 탭에서 /v1/ops/collector/*를 읽고 /api/collector/access는 호출하지 않는다", async ({ page: p, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await p.goto("/ops");

  const main = p.getByRole("main", { name: "운영" });
  await main.getByRole("tab", { name: "수집 현황판" }).click();
  await expect(main.getByRole("table", { name: "키별 상태" })).toBeVisible();
  await expect(main.getByRole("region", { name: "디스크 사용량" })).toContainText("800 GB");

  const paths = scenario.requests.map((req) => new URL(req.url()).pathname);
  expect(paths).toContain("/v1/ops/collector/status");
  expect(paths).toContain("/v1/ops/collector/coverage");
  expect(paths).toContain("/v1/ops/collector/disk");
  expect(paths).not.toContain("/api/collector/access");
  expect(paths).not.toContain("/api/collector/status");
});
