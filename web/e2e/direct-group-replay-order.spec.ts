import { expect, pollSaved } from "./harness";
import { type Api, test, writesTo } from "./order-window";
import { barOf, clickTimelineAtSecond, CLOCK_START, GROUP_A, GROUP_B, openExplore, openPlan, orderOf, releaseFocus, secOfDay, saveShot } from "./group-replay-fixture";

test.use({ clockStart: CLOCK_START });

const LOCK_TEXT = "호가 복기를 해제해야 주문이 들어갑니다";
const cellIn = (root: ReturnType<typeof orderOf>, side: "buy" | "sell", price: number) => root.locator(`[data-order-cell][data-side="${side}"][data-price="${price}"]`);
const requestCount = (api: Api) => ({ writes: api.writes.length, kiwoom: api.kiwoomOrders.length });

async function replayA(page: Parameters<typeof openExplore>[0]) {
  await openExplore(page, "cell-0");
  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 2, 30));
  await expect(orderOf(page, "order-a")).toHaveAttribute("data-replay", "past");
}

test("복기 중인 그룹의 호가주문창은 클릭·키보드로 주문 요청이 0건이고 다른 그룹은 잠금 없이 1건 나가며 복기를 끄면 풀린다", async ({ page, scenario }) => {
  const api = await openPlan(page, scenario);
  const orderA = orderOf(page, "order-a");
  const orderB = orderOf(page, "order-b");
  await expect(orderA).toHaveAttribute("data-writable", "");
  await expect(orderB).toHaveAttribute("data-writable", "");

  await replayA(page);
  await expect(orderA).toHaveAttribute("data-replay-locked", "");
  await expect(orderA.getByTestId("order-replay-lock")).toBeVisible();
  await expect(orderB).not.toHaveAttribute("data-replay-locked");
  await expect(orderB.getByTestId("order-replay-lock")).toHaveCount(0);

  await cellIn(orderA, "buy", 71_000).dblclick();
  await expect(orderA.getByTestId("order-status")).toContainText(LOCK_TEXT);
  await cellIn(orderA, "sell", 71_300).dblclick();
  await cellIn(orderA, "buy", 71_000).hover();
  await releaseFocus(page);
  for (const key of ["Enter", "Space", "KeyB", "KeyS", "F9", "F10"]) await page.keyboard.press(key);
  expect(requestCount(api)).toEqual({ writes: 0, kiwoom: 0 });

  await cellIn(orderB, "buy", 189_700).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "buy", price: 189_700 });
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0]!.body).toMatchObject({ code: GROUP_B.code });
  await expect(orderA).toHaveAttribute("data-replay-locked", "");

  await orderA.getByTestId("order-replay-exit").click();
  await expect(orderA).not.toHaveAttribute("data-replay-locked");
  await expect(orderA.getByTestId("order-replay-lock")).toHaveCount(0);
  await expect(barOf(page, "cell-0")).toHaveCount(0);
  await expect(orderA).toHaveAttribute("data-writable", "");
  await cellIn(orderA, "buy", 71_000).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(2);
  expect(writesTo(api, "place")[1]!.body).toMatchObject({ side: "buy", price: 71_000, code: GROUP_A.code });
  await saveShot(page, "group-replay-6-order-lock-off");
});

test("복기 중인 그룹의 호가주문창은 미체결 칩과 지금 평단가 점을 숨기고 끄면 돌아오며 다른 그룹 창에는 그대로 있다", async ({ page, scenario }) => {
  await openPlan(page, scenario);
  const orderA = orderOf(page, "order-a");
  const orderB = orderOf(page, "order-b");
  const chipA = orderA.getByTestId("order-chip");
  const chipB = orderB.getByTestId("order-chip");
  const markA = orderA.getByTestId("ladder-mark");
  const markB = orderB.getByTestId("ladder-mark");
  await expect(chipA).toHaveCount(1);
  await expect(chipA).toHaveAttribute("data-price", String(GROUP_A.openOrderPrice));
  await expect(markA).toHaveCount(1);
  await expect(markA).toHaveAttribute("title", "평단가");
  await expect(chipB).toHaveCount(1);
  await expect(markB).toHaveCount(1);

  await replayA(page);
  await expect(cellIn(orderA, "buy", GROUP_A.openOrderPrice)).toHaveCount(1);
  await expect(orderA.locator(".mw-lr").filter({ hasText: GROUP_A.averagePrice.toLocaleString("ko-KR") })).toHaveCount(1);
  await expect(chipA).toHaveCount(0);
  await expect(markA).toHaveCount(0);
  await expect(orderA.getByTestId("summary-then-badge")).toHaveText("당시");
  await expect(orderA.getByTestId("summary-average")).not.toContainText(GROUP_A.averagePrice.toLocaleString("ko-KR"));
  await expect(chipB).toHaveCount(1);
  await expect(chipB).toHaveAttribute("data-price", String(GROUP_B.openOrderPrice));
  await expect(markB).toHaveCount(1);
  await expect(markB).toHaveAttribute("title", "평단가");

  await orderA.getByTestId("order-replay-exit").click();
  await expect(chipA).toHaveCount(1);
  await expect(chipA).toHaveAttribute("data-price", String(GROUP_A.openOrderPrice));
  await expect(markA).toHaveCount(1);
  await expect(chipB).toHaveCount(1);
  await expect(markB).toHaveCount(1);
});
