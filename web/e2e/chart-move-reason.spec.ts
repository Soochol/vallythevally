import type { MoveReasons } from "../src/api/generated/MoveReasons";
import { chartHead, chartPriceRow } from "./chart-head";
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

test("차트 종목명 옆 뱃지에 올리면 이유 카드가 뜨고 누르면 고정된다", async ({ page, scenario }) => {
  scenario.on(isMoveReason, (request) => ({ body: rising(decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "")) }));
  await openChart(page, "/chart?symbol=005930");
  const badge = chartHead(page).getByTestId("move-reason-badge");
  await expect(badge).toHaveText("왜 움직였지?");

  await badge.hover();
  const card = page.getByRole("dialog", { name: "왜 움직였지?" });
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

test("테마만 함께 움직여도 뱃지가 내림을 알리고 테마는 카드에서 보인다", async ({ page, scenario }) => {
  scenario.on(isMoveReason, (request) => ({
    body: {
      symbol: decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? ""),
      direction: "down",
      items: [{ since: THEME_AT, detail: { kind: "theme", source: "kiwoom", themeName: "로봇", memberCount: 26, sameDirectionCount: 24, averageChangePct: -1.8, peers: [] } }],
    } satisfies MoveReasons,
  }));
  await openChart(page, "/chart?symbol=005930");
  const badge = chartHead(page).getByTestId("move-reason-badge");
  await expect(badge).toHaveText("왜 움직였지?");
  await badge.hover();
  await expect(page.getByRole("dialog", { name: "왜 움직였지?" }).getByTestId("move-reason-row")).toContainText("로봇 26종목 중 24종목 하락");
});

test("과거 봉을 짚어 가격이 바뀌어도 뱃지는 제자리에 있다", async ({ page, scenario }) => {
  scenario.on(isMoveReason, (request) => ({ body: rising(decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "")) }));
  await openChart(page, "/chart?symbol=005930");
  const badge = chartHead(page).getByTestId("move-reason-badge");
  await expect(badge).toBeVisible();
  const left = async () => (await badge.boundingBox())?.x;
  const start = await left();
  const price = await chartPriceRow(page).textContent();
  const cell = await page.locator("[data-cell]").first().boundingBox();
  if (!cell) throw new Error("차트 칸이 없다");
  for (const ratio of [0.15, 0.3, 0.45, 0.6]) {
    await page.mouse.move(cell.x + cell.width * ratio, cell.y + cell.height * 0.4);
    await expect(chartPriceRow(page)).not.toHaveText(price ?? "");
    expect(await left()).toBe(start);
  }
});

test("이유가 없어도 뱃지는 방향 없이 남고 이유가 있을 때와 너비가 같다", async ({ page, scenario }) => {
  await openChart(page, "/chart?symbol=005930");
  const badge = chartHead(page).getByTestId("move-reason-badge");
  await expect(badge).toHaveText("왜 움직였지?");
  await expect(badge).not.toHaveAttribute("data-direction");
  const width = (await badge.boundingBox())?.width;

  scenario.on(isMoveReason, (request) => ({ body: rising(decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "")) }));
  await page.reload();

  await expect(badge).toHaveAttribute("data-direction", "up");
  expect((await badge.boundingBox())?.width).toBe(width);
});
