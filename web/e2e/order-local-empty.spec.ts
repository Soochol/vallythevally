import { expect, test } from "./harness";
import { openOrderWindow, win } from "./order-window";

const FORBIDDEN_COPY = /키움|한투|한국투자|점검|장애/;

test("로컬 모드에서 주문창은 중립 빈 상태를 보이고 /api/trading 요청을 보내지 않는다", async ({ page, scenario }) => {
  await openOrderWindow(page, scenario, false, "krx", { upper: 91_000, lower: 49_000 }, false, undefined, (w) => w, false);

  const window = win(page);
  await expect(window).toBeVisible();
  await expect(window).toContainText("연결 안 됨");
  await expect(window.getByTestId("price-ladder")).toHaveCount(0);
  await expect(window.getByRole("button", { name: /^(매수|매도|일괄 취소)/ })).toHaveCount(0);
  expect(await window.innerText()).not.toMatch(FORBIDDEN_COPY);

  const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(paths.filter((path) => path.startsWith("/api/trading"))).toEqual([]);
  expect(paths.filter((path) => path.startsWith("/api/system/orders"))).toEqual([]);
  expect(paths.filter((path) => path.startsWith("/api/accumulate"))).toEqual([]);
});
