import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import type { MoveReasonDirection } from "../src/api/generated/MoveReasonDirection";
import type { MoveReasonHistory } from "../src/api/generated/MoveReasonHistory";
import type { MoveReasonList } from "../src/api/generated/MoveReasonList";
import type { MoveReasonListEntry } from "../src/api/generated/MoveReasonListEntry";
import type { MoveReasons } from "../src/api/generated/MoveReasons";
import { FAKE_KIWOOM_CATALOG } from "../dev/fakeHeatmapBoard";
import { CommunityFixture } from "./fixtures/community";
import { type HeatmapTable, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { homeSection, openHome, pageFitsWidth } from "./fixtures/home-page";
import { serveMarketRankings } from "./fixtures/market-data";
import type { Scenario } from "./fixtures/scenario";
import { expect, test } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const LABEL_OUTLINE_PX = 4;
const AT_09_41 = Date.parse("2026-11-09T09:41:00+09:00") / 1000;

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const TABLE: HeatmapTable = {
  "005930": { rate: 12, traded: 900_000 },
  "000660": { rate: 24, traded: 300_000 },
  "028260": { rate: -9, traded: 200_000 },
  "086520": { rate: -4, traded: 10_000 },
};

const THEMES: HeatmapThemes = {
  revision: 1,
  themes: [
    { id: "holding", name: "지주", symbols: ["028260", "086520"] },
    { id: "chips", name: "반도체", symbols: ["005930", "000660"] },
  ],
};

const news = (symbol: string, name: string, direction: MoveReasonDirection, reason: string, disclosure = false): MoveReasonListEntry => ({
  symbol,
  name,
  direction,
  changePct: direction === "up" ? 10 : -9,
  changePctAt: AT_09_41,
  since: AT_09_41,
  primary: { kind: "news", reason, press: "이데일리", articleTime: "09:40:00", ...(disclosure && { disclosure }) },
});

const ENTRIES: Readonly<Record<MoveReasonDirection, readonly MoveReasonListEntry[]>> = {
  up: [news("005930", "삼성전자", "up", "단일판매ㆍ공급계약체결", true), news("000660", "SK하이닉스", "up", "HBM 공급 계약 확대")],
  down: [news("028260", "삼성물산", "down", "건설 부문 원가 상승")],
};

function seed(scenario: Scenario): void {
  serveMarketRankings(scenario);
  seedHeatmapThemes(scenario, TABLE, THEMES);
  scenario.on(
    (url) => url.pathname === "/api/move-reasons",
    (request) => {
      const direction = new URL(request.url()).searchParams.get("direction") === "down" ? "down" : "up";
      return { body: { direction, items: [...ENTRIES[direction]] } satisfies MoveReasonList };
    },
  );
}

const reasonRequests = (scenario: Scenario): number =>
  scenario.requests.filter((request) => /\/move-reasons?(\/|$)/.test(new URL(request.url()).pathname)).length;

test("오른 테마 아래에 내린 테마를 이어 보이고 이유는 그 종목 이름 옆에 붙인다", async ({ page, scenario }) => {
  seed(scenario);
  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();

  const rising = themes.getByRole("region", { name: "오른 테마" });
  const falling = themes.getByRole("region", { name: "내린 테마" });
  await expect(rising.locator("[data-home-theme]")).toHaveCount(1);
  await expect(falling.locator("[data-home-theme]")).toHaveCount(1);
  await expect(themes).toContainText("반도체 테마가 15.0%로 가장 많이 올랐고, 지주 테마가 8.8%로 가장 많이 내렸습니다");
  await expect(rising.locator(".home-theme-reason")).toHaveText("HBM 공급 계약 확대");
  await expect(falling.locator(".home-theme-reason")).toHaveText("건설 부문 원가 상승");
  await expect(rising.getByRole("button")).toHaveAccessibleName(/SK하이닉스 HBM 공급 계약 확대/);

  const place = async (group: typeof rising, name: string) => {
    const reason = (await group.locator(".home-theme-reason").boundingBox())!;
    const label = (await group.locator("text.home-theme-label", { hasText: name }).boundingBox())!;
    return { reason: { from: reason.x + LABEL_OUTLINE_PX, to: reason.x + reason.width - LABEL_OUTLINE_PX }, label: { from: label.x + LABEL_OUTLINE_PX, to: label.x + label.width - LABEL_OUTLINE_PX } };
  };
  const up = await place(rising, "SK하이닉스");
  expect(up.reason.to).toBeLessThan(up.label.from);
  const down = await place(falling, "삼성물산");
  expect(down.reason.from).toBeGreaterThan(down.label.to);
  expect((await falling.boundingBox())!.y).toBeGreaterThan((await rising.boundingBox())!.y);
  expect(await pageFitsWidth(page)).toBe(true);

  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-theme-reasons.png") });
});

test("종목 원을 가리키면 가격 아래에 오늘 이유와 지난 이유를 보인다", async ({ page, scenario }) => {
  seed(scenario);
  scenario.on("/api/symbols/000660/move-reason", () => ({
    body: {
      symbol: "000660",
      direction: "up",
      items: [{ since: AT_09_41, detail: { kind: "news", reason: "HBM 공급 계약 확대", press: "이데일리", articleTime: "09:40:00", title: "제목" } }],
    } satisfies MoveReasons,
  }));
  scenario.on("/api/symbols/000660/move-reasons/history", () => ({
    body: {
      symbol: "000660",
      days: [
        {
          date: "2026-11-05",
          moves: [
            {
              direction: "down",
              peakChangePct: -4.2,
              reasons: [{ since: AT_09_41 - 4 * 86_400, heldSecs: 600, detail: { kind: "news", reason: "수출 통제 우려", press: "이데일리", articleTime: "09:40:00", title: "제목" } }],
            },
          ],
        },
      ],
    } satisfies MoveReasonHistory,
  }));

  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();
  const tip = page.locator(".tip-drop");
  const reasons = tip.getByTestId("home-theme-reasons");
  await expect(async () => {
    await page.mouse.move(0, 0);
    await themes.locator("[data-theme-dot='000660']").hover();
    await expect(reasons).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(reasons).toContainText("HBM 공급 계약 확대");
  await expect(reasons).toContainText("지난 이유");
  await expect(reasons).toContainText("11월 5일");
  await expect(reasons).not.toContainText("2026년");
  await expect(reasons).toContainText("수출 통제 우려");
  await expect
    .poll(async () => {
      const outer = (await tip.boundingBox())!;
      const inner = (await reasons.boundingBox())!;
      return inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height && inner.x + inner.width <= outer.x + outer.width;
    })
    .toBe(true);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-theme-reasons-tip.png") });
});

test("로그아웃 홈은 테마만 보이고 이유를 묻지 않는다", async ({ page, scenario }) => {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  scenario.kiwoomCatalog = FAKE_KIWOOM_CATALOG;
  scenario.publicMode.enable(null);
  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();
  const dot = themes.locator("[data-theme-dot]").first();
  await dot.scrollIntoViewIfNeeded();
  await dot.hover({ force: true });
  await expect(page.locator(".tip-drop")).toBeVisible();
  await expect(themes.locator(".home-theme-reason")).toHaveCount(0);
  expect(reasonRequests(scenario)).toBe(0);
});
