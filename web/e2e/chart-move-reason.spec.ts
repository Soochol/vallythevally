import type { MoveReasons } from "../src/api/generated/MoveReasons";
import { chartHead } from "./chart-head";
import { expect, openChart, test } from "./harness";

const NEWS_AT = Date.parse("2026-11-09T09:41:00+09:00") / 1000;
const THEME_AT = Date.parse("2026-11-09T09:45:00+09:00") / 1000;

const isMoveReason = (url: URL) => /^\/api\/symbols\/[^/]+\/move-reason$/.test(url.pathname);

const rising = (symbol: string): MoveReasons => ({
  symbol,
  direction: "up",
  items: [
    { since: NEWS_AT, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "[특징주] HBM 공급 계약에 강세" } },
    { since: THEME_AT, detail: { kind: "theme", source: "recommended", themeName: "반도체", memberCount: 12, sameDirectionCount: 10, averageChangePct: 2.1, peers: [{ code: "000660", name: "SK하이닉스", changePct: 4.4 }] } },
  ],
});

test("차트 등락률 옆 뱃지에 올리면 오른 이유 카드가 뜨고 누르면 고정된다", async ({ page, scenario }) => {
  scenario.on(isMoveReason, (request) => ({ body: rising(decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "")) }));
  await openChart(page, "/?symbol=005930");
  const badge = chartHead(page).getByTestId("move-reason-badge");
  await expect(badge).toHaveText("왜 올랐지?");

  await badge.hover();
  const card = page.getByRole("dialog", { name: "오른 이유" });
  await expect(card).toBeVisible();
  await expect(card.getByTestId("move-reason-row")).toHaveText([
    /뉴스.*09:41부터.*HBM 공급 계약.*이데일리 09:40 · \[특징주\] HBM 공급 계약에 강세/,
    /추천 테마.*09:45부터.*반도체 12종목 중 10종목 상승.*테마 평균 \+2\.10%.*SK하이닉스 \+4\.40%/,
  ]);

  await page.mouse.move(0, 0);
  await page.clock.fastForward(1_000);
  await expect(card).toHaveCount(0);

  await badge.click();
  await expect(badge).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(0, 0);
  await page.clock.fastForward(1_000);
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
});

test("테마만 함께 움직이면 테마 이름으로 동반 하락을 보인다", async ({ page, scenario }) => {
  scenario.on(isMoveReason, (request) => ({
    body: {
      symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""),
      direction: "down",
      items: [{ since: THEME_AT, detail: { kind: "theme", source: "kiwoom", themeName: "로봇", memberCount: 26, sameDirectionCount: 24, averageChangePct: -1.8, peers: [] } }],
    } satisfies MoveReasons,
  }));
  await openChart(page, "/?symbol=005930");
  await expect(chartHead(page).getByTestId("move-reason-badge")).toHaveText("로봇 동반 하락");
});

test("이유가 없으면 뱃지가 없다", async ({ page }) => {
  const asked = page.waitForResponse((response) => isMoveReason(new URL(response.url())));
  await openChart(page, "/?symbol=005930");
  await asked;
  await expect(chartHead(page).getByTestId("move-reason-badge")).toHaveCount(0);
});
