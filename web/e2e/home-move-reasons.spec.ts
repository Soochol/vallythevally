import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { MoveReasonDirection } from "../src/api/generated/MoveReasonDirection";
import type { MoveReasonList } from "../src/api/generated/MoveReasonList";
import type { MoveReasonListEntry } from "../src/api/generated/MoveReasonListEntry";
import type { MoveReasons } from "../src/api/generated/MoveReasons";
import { CommunityFixture } from "./fixtures/community";
import { serveMarketRankings } from "./fixtures/market-data";
import type { Scenario } from "./fixtures/scenario";
import { cell, expect, fixedWait, test } from "./harness";
import { chartHead } from "./chart-head";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const AT_09_41 = Date.parse("2026-11-09T09:41:00+09:00") / 1000;
const AT_09_45 = Date.parse("2026-11-09T09:45:00+09:00") / 1000;
const AT_09_50 = Date.parse("2026-11-09T09:50:00+09:00") / 1000;

const entry = (
  symbol: string,
  name: string,
  direction: MoveReasonDirection,
  changePct: number,
  since: number,
  primary: MoveReasonListEntry["primary"],
): MoveReasonListEntry => ({
  symbol,
  name,
  direction,
  changePct,
  changePctAt: since,
  since,
  primary,
});

const UP_ENTRIES: readonly MoveReasonListEntry[] = [
  entry("035720", "카카오", "up", 4.1, AT_09_45, { kind: "news", reason: "자회사 실적 개선 기대", press: "매일경제", articleTime: "09:44:00" }),
  entry("000660", "SK하이닉스", "up", 9.8, AT_09_41, { kind: "news", reason: "HBM 공급 계약 확대", press: "이데일리", articleTime: "09:40:00" }),
  entry("005930", "삼성전자", "up", 6.5, AT_09_45, { kind: "theme", source: "kiwoom", themeName: "로봇", sameDirectionCount: 9 }),
  entry("051910", "LG화학", "up", 2.2, AT_09_50, { kind: "news", reason: "배터리 수주 공시", press: "한국경제", articleTime: "09:49:00" }),
  entry("005380", "현대차", "up", 7.4, AT_09_41, { kind: "news", reason: "북미 판매 신기록", press: "연합인포맥스", articleTime: "09:40:00" }),
  entry("035420", "NAVER", "up", 5.3, AT_09_50, { kind: "news", reason: "AI 검색 개편 발표", press: "", articleTime: "09:49:00" }),
];

const DOWN_ENTRIES: readonly MoveReasonListEntry[] = [
  entry("068270", "셀트리온", "down", -3.9, AT_09_45, { kind: "news", reason: "유럽 허가 일정 지연", press: "이데일리", articleTime: "09:44:00" }),
  entry("207940", "삼성바이오로직스", "down", -8.4, AT_09_41, { kind: "news", reason: "실적 가이던스 하향 조정", press: "연합인포맥스", articleTime: "09:40:00" }),
  entry("006400", "삼성SDI", "down", -5.8, AT_09_45, { kind: "theme", source: "recommended", themeName: "로봇", sameDirectionCount: 7 }),
  entry("000270", "기아", "down", -1.9, AT_09_50, { kind: "news", reason: "환율 하락 부담", press: "매일경제", articleTime: "09:49:00" }),
  entry("028260", "삼성물산", "down", -6.7, AT_09_41, { kind: "news", reason: "건설 부문 원가 상승", press: "한국경제", articleTime: "09:40:00" }),
  entry("105560", "KB금융", "down", -4.6, AT_09_50, { kind: "news", reason: "배당 기준일 경과", press: "서울경제", articleTime: "09:49:00" }),
];

const LONG_UP_ENTRIES: readonly MoveReasonListEntry[] = [
  entry("0000D0", "TIGER 엔비디아미국채커버드콜밸런스(합성) 장기테스트종목명", "up", 12.34, AT_09_41, {
    kind: "news",
    reason: "글로벌 인공지능 데이터센터 증설 수요 폭증으로 차세대 고대역폭메모리 대규모 장기 공급 계약 체결 소식",
    press: "연합인포맥스",
    articleTime: "09:40:00",
  }),
  ...UP_ENTRIES.slice(0, 4),
];

const LONG_DOWN_ENTRIES: readonly MoveReasonListEntry[] = [
  entry("0000E0", "KODEX 미국나스닥100레버리지선물환헤지(합성) 매우긴종목이름", "down", -11.25, AT_09_45, {
    kind: "news",
    reason: "대규모 유상증자 결정 및 단기 차입금 증가 공시에 따른 투자심리 위축과 기관 매도세 확대 우려",
    press: "한국경제TV",
    articleTime: "09:44:00",
  }),
  ...DOWN_ENTRIES.slice(0, 4),
];

function serveMoveReasons(
  scenario: Scenario,
  up: readonly MoveReasonListEntry[] = UP_ENTRIES,
  down: readonly MoveReasonListEntry[] = DOWN_ENTRIES,
): void {
  scenario.on(
    (url, request) => url.pathname === "/api/move-reasons" && request.method() === "GET",
    (request) => {
      const parsed = new URL(request.url());
      const direction = parsed.searchParams.get("direction") === "down" ? "down" : "up";
      const rawLimit = Number(parsed.searchParams.get("limit") ?? "20");
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : 20;
      const source = direction === "down" ? down : up;
      const items = source
        .toSorted(
          (a, b) =>
            Math.abs(b.changePct) - Math.abs(a.changePct)
            || a.since - b.since
            || a.symbol.localeCompare(b.symbol),
        )
        .slice(0, limit);
      return {
        body: {
          direction,
          items,
        } satisfies MoveReasonList,
      };
    },
  );
}

const moveReasonRequests = (scenario: Scenario): URL[] =>
  scenario.requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.pathname === "/api/move-reasons");

async function openHome(page: Page): Promise<Locator> {
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(home.locator("[data-home-index='kospi']")).toContainText("2,650.12");
  return home;
}

test("등락 이유 구획은 왜 올랐지·왜 내렸지 두 목록을 나란히 두고 절댓값 상위 5개와 뉴스·테마·시각을 보인다", async ({
  page,
  scenario,
}) => {
  serveMarketRankings(scenario);
  serveMoveReasons(scenario);
  const home = await openHome(page);
  const section = home.locator("[data-home-section='move-reasons']");
  await section.scrollIntoViewIfNeeded();

  const upCard = section.locator("[data-home-move-reason-list='up']");
  const downCard = section.locator("[data-home-move-reason-list='down']");
  await expect(upCard).toContainText("왜 올랐지?");
  await expect(downCard).toContainText("왜 내렸지?");

  const upRows = upCard.locator(".home-move-reason-row");
  const downRows = downCard.locator(".home-move-reason-row");
  await expect(upRows).toHaveCount(5);
  await expect(downRows).toHaveCount(5);

  await expect(upRows.nth(0)).toHaveAttribute("data-home-symbol", "000660");
  await expect(upRows.nth(1)).toHaveAttribute("data-home-symbol", "005380");
  await expect(upRows.nth(2)).toHaveAttribute("data-home-symbol", "005930");
  await expect(upRows.nth(3)).toHaveAttribute("data-home-symbol", "035420");
  await expect(upRows.nth(4)).toHaveAttribute("data-home-symbol", "035720");
  await expect(upCard.locator("[data-home-symbol='051910']")).toHaveCount(0);

  await expect(upRows.nth(0)).toContainText("SK하이닉스");
  await expect(upRows.nth(0).locator(".home-row-rate")).toHaveText("+9.80%");
  await expect(upRows.nth(0).locator(".home-row-rate")).toHaveAttribute("data-tone", "up");
  await expect(upRows.nth(0)).toContainText("HBM 공급 계약 확대");
  await expect(upRows.nth(0)).toContainText("이데일리");
  await expect(upRows.nth(0)).toContainText("09:41부터");

  await expect(upRows.nth(2)).toContainText("삼성전자");
  await expect(upRows.nth(2)).toContainText("로봇 동반 상승");
  await expect(upRows.nth(2)).toContainText("09:45부터");

  await expect(downRows.nth(0)).toHaveAttribute("data-home-symbol", "207940");
  await expect(downRows.nth(1)).toHaveAttribute("data-home-symbol", "028260");
  await expect(downRows.nth(2)).toHaveAttribute("data-home-symbol", "006400");
  await expect(downRows.nth(3)).toHaveAttribute("data-home-symbol", "105560");
  await expect(downRows.nth(4)).toHaveAttribute("data-home-symbol", "068270");
  await expect(downCard.locator("[data-home-symbol='000270']")).toHaveCount(0);

  await expect(downRows.nth(0)).toContainText("삼성바이오로직스");
  await expect(downRows.nth(0).locator(".home-row-rate")).toHaveText("−8.40%");
  await expect(downRows.nth(0).locator(".home-row-rate")).toHaveAttribute("data-tone", "down");
  await expect(downRows.nth(0)).toContainText("실적 가이던스 하향 조정");
  await expect(downRows.nth(0)).toContainText("연합인포맥스");
  await expect(downRows.nth(0)).toContainText("09:41부터");

  await expect(downRows.nth(2)).toContainText("삼성SDI");
  await expect(downRows.nth(2)).toContainText("로봇 동반 하락");
  await expect(downRows.nth(2)).toContainText("09:45부터");

  const boxes = await section.locator(".home-columns").evaluate((grid) =>
    [...grid.querySelectorAll("[data-home-move-reason-list]")].map((card) => {
      const rect = card.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right };
    }),
  );
  expect(boxes).toHaveLength(2);
  expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThanOrEqual(1);
  expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.right - 1);
});

test("등락 이유 행을 누르면 작업 영역 차트로 이동해 종목과 차트 뱃지를 보인다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  serveMoveReasons(scenario);
  scenario.on(
    (url) => url.pathname === "/api/symbols/000660/move-reason",
    () => ({
      body: {
        symbol: "000660",
        direction: "up",
        items: [
          {
            since: AT_09_41,
            detail: {
              kind: "news",
              reason: "HBM 공급 계약 확대",
              press: "이데일리",
              articleTime: "09:40:00",
              title: "[특징주] SK하이닉스 강세",
            },
          },
        ],
      } satisfies MoveReasons,
    }),
  );

  const home = await openHome(page);
  const section = home.locator("[data-home-section='move-reasons']");
  await section.scrollIntoViewIfNeeded();
  await section.locator("[data-home-move-reason-list='up'] [data-home-symbol='000660']").click();

  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(chartHead(page).getByTestId("move-reason-badge")).toHaveText("왜 올랐지?");
});

test("등락 이유 조회는 화면에 보이기 전에는 나가지 않고 노출 뒤 60초 주기로 다시 조회한다", async ({
  page,
  scenario,
}) => {
  serveMarketRankings(scenario);
  serveMoveReasons(scenario);
  await page.clock.install({ time: scenario.now });

  const home = await openHome(page);
  await fixedWait(page, 400, "등락 이유 구획이 화면 밖일 때 요청이 나가지 않는지 확인");
  expect(moveReasonRequests(scenario)).toHaveLength(0);

  const section = home.locator("[data-home-section='move-reasons']");
  await section.scrollIntoViewIfNeeded();
  await expect(section.locator("[data-home-move-reason-list='up'] [data-home-symbol='000660']")).toBeVisible();
  await expect(section.locator("[data-home-move-reason-list='down'] [data-home-symbol='207940']")).toBeVisible();

  const initial = moveReasonRequests(scenario);
  expect(
    initial.some((url) => url.searchParams.get("direction") === "up" && url.searchParams.get("limit") === "5"),
  ).toBe(true);
  expect(
    initial.some((url) => url.searchParams.get("direction") === "down" && url.searchParams.get("limit") === "5"),
  ).toBe(true);

  const initialUp = initial.filter((url) => url.searchParams.get("direction") === "up").length;
  const initialDown = initial.filter((url) => url.searchParams.get("direction") === "down").length;

  await page.clock.fastForward(60_000);
  await expect
    .poll(() => {
      const urls = moveReasonRequests(scenario);
      return {
        up: urls.filter((url) => url.searchParams.get("direction") === "up").length,
        down: urls.filter((url) => url.searchParams.get("direction") === "down").length,
      };
    })
    .toEqual({ up: initialUp + 1, down: initialDown + 1 });
});

test("등락 이유 구획은 이유가 잡힌 종목이 없으면 빈 안내를 보인다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  const home = await openHome(page);
  const section = home.locator("[data-home-section='move-reasons']");
  await section.scrollIntoViewIfNeeded();

  await expect(section.locator("[data-home-move-reason-list='up']")).toContainText("오늘 오른 이유가 잡힌 종목이 없습니다");
  await expect(section.locator("[data-home-move-reason-list='down']")).toContainText("오늘 내린 이유가 잡힌 종목이 없습니다");
});

test("등락 이유 조회가 실패하면 오류 안내를 보이고 다시 시도로 복구한다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  let fail = true;
  scenario.on(
    (url, request) => url.pathname === "/api/move-reasons" && request.method() === "GET",
    (request) => {
      if (fail) {
        return {
          status: 503,
          body: {
            error: {
              code: "kiwoom_unavailable",
              message: "받지 못했습니다",
              reason: null,
              retryAt: null,
              manualActionRequired: false,
            },
          },
        };
      }
      const direction = new URL(request.url()).searchParams.get("direction") === "down" ? "down" : "up";
      return {
        body: {
          direction,
          items: direction === "down" ? [...DOWN_ENTRIES] : [...UP_ENTRIES],
        } satisfies MoveReasonList,
      };
    },
  );

  const home = await openHome(page);
  const section = home.locator("[data-home-section='move-reasons']");
  await section.scrollIntoViewIfNeeded();

  const upCard = section.locator("[data-home-move-reason-list='up']");
  const downCard = section.locator("[data-home-move-reason-list='down']");
  await expect(upCard).toContainText("등락 이유를 받지 못했습니다");
  await expect(downCard).toContainText("등락 이유를 받지 못했습니다");

  fail = false;
  await upCard.getByRole("button", { name: "다시 시도" }).click();
  await expect(upCard.locator("[data-home-symbol='000660']")).toBeVisible();
  await downCard.getByRole("button", { name: "다시 시도" }).click();
  await expect(downCard.locator("[data-home-symbol='207940']")).toBeVisible();
});

test("공개 모드 로그아웃 홈은 등락 이유 구획과 바로가기를 그리지 않고 요청하지 않는다", async ({
  page,
  scenario,
}) => {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  scenario.publicMode.enable(null);

  const home = await openHome(page);
  await home.locator("[data-home-section='themes']").scrollIntoViewIfNeeded();
  await home.locator("[data-home-section='investors']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-section='move-reasons']")).toHaveCount(0);
  await expect(home.locator("[data-home-nav='move-reasons']")).toHaveCount(0);
  await expect(home).not.toContainText("로그인하면");
  await fixedWait(page, 400, "로그아웃 상태에서 아래까지 내려도 등락 이유 API를 요청하지 않는지 확인");
  expect(moveReasonRequests(scenario)).toHaveLength(0);
});

test("홈 구획 바로가기의 등락 이유 단추를 누르면 해당 구획으로 이동하고 현재 구획으로 표시한다", async ({
  page,
  scenario,
}) => {
  serveMarketRankings(scenario);
  serveMoveReasons(scenario);
  const home = await openHome(page);
  const nav = home.getByRole("navigation", { name: "홈 구획 바로가기" });
  const navButton = nav.locator("[data-home-nav='move-reasons']");
  await expect(navButton).toHaveText("등락 이유");

  await home.locator("[data-home-section='ranking']").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await navButton.click();
  const section = home.locator("[data-home-section='move-reasons']");
  const gapBelowNav = async () =>
    (await section.locator(".home-list-title").first().evaluate((el) => el.getBoundingClientRect().top))
    - (await nav.locator("ul").evaluate((el) => el.getBoundingClientRect().bottom));
  await expect.poll(gapBelowNav).toBeLessThan(120);
  expect(await gapBelowNav()).toBeGreaterThanOrEqual(0);
  await expect(navButton).toHaveAttribute("aria-current", "true");
  await expect(section.locator("[data-home-move-reason-list='up'] [data-home-symbol='000660']")).toBeVisible();
});

for (const viewport of [
  { width: 1280, height: 800, shot: "home-move-reasons-1280.png" },
  { width: 1440, height: 900, shot: "home-move-reasons-1440.png" },
] as const) {
  test(`${viewport.width}×${viewport.height}에서 긴 종목명과 긴 뉴스 이유가 가로로 넘치지 않는다`, async ({
    page,
    scenario,
  }) => {
    serveMarketRankings(scenario);
    serveMoveReasons(scenario, LONG_UP_ENTRIES, LONG_DOWN_ENTRIES);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const home = await openHome(page);
    const section = home.locator("[data-home-section='move-reasons']");
    await section.scrollIntoViewIfNeeded();
    await expect(section.locator("[data-home-move-reason-list='up'] [data-home-symbol='0000D0']")).toBeVisible();
    await expect(section.locator("[data-home-move-reason-list='down'] [data-home-symbol='0000E0']")).toBeVisible();

    const overflow = await page.evaluate(() => {
      const stage = document.querySelector(".page-stage");
      const moveSection = document.querySelector("[data-home-section='move-reasons']");
      return {
        docOk: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        stageOk: stage ? stage.scrollWidth <= stage.clientWidth : true,
        sectionOk: moveSection ? moveSection.scrollWidth <= moveSection.clientWidth + 1 : false,
      };
    });
    expect(overflow).toEqual({ docOk: true, stageOk: true, sectionOk: true });

    await section.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await expect(home.locator("[data-home-nav='move-reasons']")).toHaveAttribute("aria-current", "true");
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, viewport.shot) });
  });
}
