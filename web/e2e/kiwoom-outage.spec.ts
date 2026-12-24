import type { PublicSession } from "./fixtures/public-mode-data";
import { maintenanceReply, savedBarsReply } from "./fixtures/kiwoom-outage";
import { cell, chartOf, expect, test, openShellAlert } from "./harness";
import { chartHead } from "./chart-head";

test.use({ clockStart: "20261109100000" });

const NOW_SECONDS = Date.parse("2026-11-09T10:00:00+09:00") / 1000;
const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const outageAlert = (page: import("@playwright/test").Page) => page.locator('[data-testid="shell-alert"][data-alert="outage"]');

test("시세 중단 응답이면 칸과 위 막대 경고가 알리고, 설명을 닫아도 경고는 남는다", async ({ page, scenario }) => {
  scenario.live.status({ realtime: "reconnecting", since: NOW_SECONDS, backfilling: false });
  scenario.reply("/api/bars", maintenanceReply(NOW_SECONDS + 30));
  await page.goto("/chart");
  const overlay = cell(page).getByRole("alert");
  await expect(overlay).toContainText("시세를 잠시 받지 못하고 있습니다");
  await expect(overlay).toContainText(/\d+초 뒤 다시 시도하세요/);
  await expect(overlay.getByRole("button", { name: "다시 시도" })).toBeVisible();
  await expect(outageAlert(page)).toHaveText("시세 조회 지연");
  const panel = await openShellAlert(page);
  await expect(panel).toContainText("실시간 시세가 잠시 멈췄습니다(10:00부터)");
  await expect(panel).toContainText("실시간 호가·주문은 잠시 쉽니다");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(outageAlert(page)).toBeVisible();
  await expect(overlay).toBeVisible();
});

test("조회만 막히고 실시간이 살아 있으면 시세 멈춤이라 하지 않고, 실시간도 끊기면 멈춤으로 바꾼다", async ({ page, scenario }) => {
  scenario.reply("/api/bars", maintenanceReply(NOW_SECONDS + 30));
  await page.goto("/chart");
  await expect(outageAlert(page)).toHaveText("일부 조회 지연");
  const panel = await openShellAlert(page);
  await expect(panel).toContainText("일부 조회가 잠시 늦습니다(10:00부터). 실시간 시세는 계속 들어옵니다.");
  await expect(panel).not.toContainText(/멈췄습니다|쉽니다|키움|점검/);
  await expect(page.getByRole("contentinfo")).toContainText("실시간 연결됨");
  scenario.live.status({ realtime: "reconnecting", since: NOW_SECONDS, backfilling: false });
  await expect(panel).toContainText("실시간 시세가 잠시 멈췄습니다(10:00부터)");
  await expect(panel).toContainText("실시간 호가·주문은 잠시 쉽니다");
});

test("공개 모드에서도 시세 중단 경고가 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.reply("/api/bars", maintenanceReply(null));
  await page.goto("/chart");
  await expect(outageAlert(page)).toBeVisible();
  await expect(await openShellAlert(page)).toContainText("실시간 시세가 잠시 멈췄습니다");
  await expect(cell(page).getByRole("alert")).toContainText("잠시 뒤 다시 시도하세요");
});

test("받아 둔 봉이 있으면 다시 받기가 시세 중단으로 실패해도 봉을 지우지 않고, 다시 시도로 복구하면 경고를 거둔다", async ({ page, scenario }) => {
  let down = false;
  scenario.on("/api/bars", () => (down ? maintenanceReply(NOW_SECONDS + 20) : { body: scenario.market.page({ symbol: "086520" }) }));
  await page.goto("/chart?symbol=086520");
  const chart = chartOf(cell(page));
  await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const count = await chart.getAttribute("data-bar-count");
  const subscription = scenario.live.subscriptions().find((s) => s.symbol === "086520" && s.period === "D");
  expect(subscription).toBeDefined();
  down = true;
  scenario.live.emit({ type: "reload", sub: subscription!.sub, seq: 1_000_000, reason: "replaced", from: null });
  const kept = cell(page).getByTestId("cell-kept-bars");
  await expect(kept).toContainText("새 봉을 잠시 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.");
  await expect(chart).toHaveAttribute("data-bar-count", count!);
  await expect(outageAlert(page)).toBeVisible();
  down = false;
  await kept.getByRole("button", { name: "다시 시도" }).click();
  await expect(kept).toHaveCount(0);
  await expect(outageAlert(page)).toHaveCount(0);
  await expect(chart).toHaveAttribute("data-bar-count", count!);
});

const SAVED_BARS = 20;
const savedBadge = (page: import("@playwright/test").Page) => page.getByTestId("saved-badge");

test("저장 자료로 받으면 배지·종가선·마감 표시가 보이고 실시간 표시는 없다", async ({ page, scenario }) => {
  scenario.on("/api/bars", () => savedBarsReply(scenario.market.page({ symbol: "086520" }), SAVED_BARS));
  await page.goto("/chart?symbol=086520");
  const chart = chartOf(cell(page));
  await expect(chart).toHaveAttribute("data-bar-count", String(SAVED_BARS));
  await expect(chart).toHaveAttribute("data-origin", "saved");
  await expect(savedBadge(page)).toHaveText("저장 자료 · 12/04(금) 마감 · KRX 기준");
  await expect(chartHead(page).locator("[data-closed-tag]")).toBeVisible();
  await expect(cell(page).getByTestId("saved-edge")).toContainText("이전은 복구 뒤");
  const panel = await openShellAlert(page);
  await expect(panel).toContainText("일부 차트는 저장된 자료입니다");
  await page.keyboard.press("Escape");
  await expect(cell(page).getByText("조회 값")).toBeHidden();
  await savedBadge(page).click();
  const detail = page.getByTestId("saved-badge-detail");
  await expect(detail).toContainText("실시간이 아닙니다");
  await expect(detail).toContainText("오늘 진행 중인 봉은 없습니다");
  await expect(detail).toContainText(/다음 확인 \d+초 뒤/);
});

test("시세가 돌아오면 0~20초 흩어진 한 번의 다시 받기로 저장 자료를 교체하고 표시를 거둔다", async ({ page, scenario }) => {
  let recovered = false;
  const afterRecovery: number[] = [];
  scenario.on("/api/bars", (input) => {
    if (!recovered) return savedBarsReply(scenario.market.page({ symbol: "086520" }), SAVED_BARS);
    if (!new URL(input.url()).searchParams.has("before")) afterRecovery.push(1);
    return { body: scenario.market.page({ symbol: "086520" }) };
  });
  await page.clock.install({ time: new Date("2026-12-07T10:00:00+09:00") });
  await page.goto("/chart?symbol=086520");
  const chart = chartOf(cell(page));
  await expect(savedBadge(page)).toBeVisible();
  recovered = true;
  await page.clock.fastForward(40_000);
  await expect(savedBadge(page)).toHaveCount(0);
  await expect(chart).not.toHaveAttribute("data-bar-count", String(SAVED_BARS));
  await expect(chart).not.toHaveAttribute("data-origin", "saved");
  await expect(cell(page).getByTestId("saved-edge")).toHaveCount(0);
  await expect(chartHead(page).locator("[data-closed-tag]")).toBeHidden();
  await expect(outageAlert(page)).toHaveCount(0);
  expect(afterRecovery.length).toBeLessThanOrEqual(2);
});

test("공개 모드의 봉 갱신은 실패가 이어지면 간격을 늘려 다시 묻는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const polls: number[] = [];
  scenario.on("/api/bars", (input) => {
    const query = new URL(input.url()).searchParams;
    if (query.get("limit") !== "2") return { body: scenario.market.page({ symbol: "086520" }) };
    if (query.get("symbol") === "086520") polls.push(1);
    return maintenanceReply(null);
  });
  await page.clock.install({ time: new Date("2026-12-07T10:00:00+09:00") });
  await page.goto("/chart?symbol=086520");
  await expect.poll(() => polls.length).toBeGreaterThanOrEqual(1);
  const first = polls.length;
  await page.clock.runFor(19_000);
  await expect.poll(() => polls.length).toBe(first + 1);
  await page.clock.runFor(36_000);
  await expect.poll(() => polls.length).toBe(first + 2);
  await page.clock.runFor(10_000);
  expect(polls.length).toBe(first + 2);
});
