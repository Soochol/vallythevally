import type { Request } from "@playwright/test";
import { FakeGateway, GATEWAY_TARGET, showGatewayMeta, showVaultMeta } from "./fixtures/gateway";
import { cell, chartOf, expect, test as base, windowTabs } from "./harness";
import { BASE, CODE, cellAt, openOrderWindow, status, win } from "./order-window";

const test = base.extend<{ gateway: FakeGateway; legacyTrading: Request[] }>({
  gateway: async ({ context }, use) => {
    const gateway = await FakeGateway.start();
    await showGatewayMeta(context, gateway.url);
    await gateway.routeApi(context);
    await use(gateway);
    await gateway.close();
  },
  legacyTrading: async ({ context }, use) => {
    const seen: Request[] = [];
    context.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/trading/") || path.startsWith("/api/system/orders")) seen.push(request);
    });
    await use(seen);
  },
});

test("주문 창은 게이트웨이 계좌 WSS로 계좌를 읽고, 기기 서명한 주문을 한 번 보낸다", async ({ page, scenario, gateway, legacyTrading }) => {
  await openOrderWindow(page, scenario);
  await expect(page.getByTestId("order-gate")).toHaveCount(0);
  await expect.poll(() => gateway.calls("accounts").length).toBeGreaterThan(0);
  await expect.poll(() => gateway.calls("open_orders").length).toBeGreaterThan(0);

  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("접수 · 매수 10 · 70,000원");
  const orders = gateway.calls("order");
  expect(orders).toHaveLength(1);
  expect(gateway.forged).toHaveLength(0);
  expect(orders[0]!.order.idempotencyKey).toMatch(/^cmd-[0-9a-f-]{36}$/);
  expect(orders[0]!.order.command).toEqual({ type: "place", target: GATEWAY_TARGET, symbol: CODE, side: "buy", venue: "sor", price: { kind: "limit", price: BASE }, quantity: 10 });
  expect(legacyTrading.map((request) => new URL(request.url()).pathname)).toEqual([]);
  expect(gateway.connections).toHaveLength(1);
});

test("탭 두 개가 게이트웨이 계좌 WSS 하나와 입장권 하나를 나눈다", async ({ page, context, scenario, gateway }) => {
  await openOrderWindow(page, scenario);
  await expect.poll(() => gateway.calls("open_orders").length).toBeGreaterThan(0);
  const second = await context.newPage();
  await second.setViewportSize({ width: 1440, height: 1500 });
  await second.goto("/");
  await expect(cell(second)).toHaveAttribute("aria-busy", "false");
  await windowTabs(second).getByRole("tab", { name: /^호가주문/ }).click();
  await expect(win(second)).toBeVisible();
  const before = gateway.calls("open_orders").length;
  await expect.poll(() => gateway.calls("open_orders").length).toBeGreaterThan(before);
  expect(gateway.connections).toHaveLength(1);
  expect(gateway.issued).toHaveLength(1);
});

test("계좌 알림이 오면 폴링을 기다리지 않고 미체결을 다시 읽는다", async ({ page, scenario, gateway }) => {
  await openOrderWindow(page, scenario);
  await expect.poll(() => gateway.calls("watch_account")).toEqual([{ type: "watch_account", target: GATEWAY_TARGET }]);
  const fetched = gateway.calls("open_orders").length;
  await expect.poll(() => gateway.calls("open_orders").length).toBeGreaterThan(fetched);
  const settled = gateway.calls("open_orders").length;
  gateway.open = [{ orderNo: "0000777", symbol: CODE, side: "buy", price: { kind: "limit", price: BASE - 100 }, quantity: 5, remainingQuantity: 5, placedAtMs: Date.now() }];
  gateway.push({ type: "account", target: GATEWAY_TARGET, update: { type: "order_changed", orderNo: "0000777" } });
  await expect.poll(() => gateway.calls("open_orders").length, { timeout: 2_000 }).toBeGreaterThan(settled);
  await expect(cellAt(page, "buy", BASE - 100).getByTestId("order-chip")).toBeVisible();
});

test("체결 탭과 매수 한도는 게이트웨이의 당일 체결과 주문 가능 금액에서 온다", async ({ page, scenario, gateway, legacyTrading }) => {
  gateway.fills = [{ orderNo: "0000321", symbol: CODE, side: "buy", quantity: 4, price: BASE, filledAtMs: Date.now(), venue: "krx" }];
  gateway.buyingPower = { cashWon: BASE * 5, cashQuantity: 5, depositWon: BASE * 5, unpaidWon: 0 };
  await openOrderWindow(page, scenario);
  await page.getByTestId("account-tab-fills").click();
  await expect(page.getByTestId("account-fill")).toHaveCount(1);
  await expect(page.getByTestId("account-fill")).toContainText("4");
  await page.keyboard.press("Escape");
  await expect.poll(() => gateway.calls("buying_power").length).toBeGreaterThan(0);
  expect(gateway.calls("buying_power")[0]).toMatchObject({ target: GATEWAY_TARGET, symbol: CODE });

  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("최대 5");
  expect(gateway.calls("order")).toHaveLength(0);
  expect(legacyTrading.map((request) => new URL(request.url()).pathname)).toEqual([]);
});

test("게이트웨이 모드의 설정 화면에서 계좌 끝자리를 확인해야 주문을 켠다", async ({ page, context, gateway }) => {
  gateway.orderSwitch = false;
  await showVaultMeta(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  if ((await page.getByTestId("key-connect").count()) === 0) await dialog.getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  const panel = page.getByTestId("gateway-orders");
  await expect(panel.getByTestId("gateway-orders-state")).toContainText("주문 사용 꺼짐");
  await expect(panel).toContainText("키움 합성 · ****-**90");
  await panel.getByRole("textbox").fill("11");
  await panel.getByRole("button", { name: "주문 켜기" }).click();
  await expect(panel.getByRole("alert")).toContainText("끝자리");
  expect(gateway.calls("order_switch")).toHaveLength(0);
  await panel.getByRole("textbox").fill("90");
  await panel.getByRole("button", { name: "주문 켜기" }).click();
  await expect(panel.getByTestId("gateway-orders-state")).toContainText("주문 사용 켜짐");
  expect(gateway.calls("order_switch").map((call) => call.switch.enabled)).toEqual([true]);
  expect(gateway.orderSwitch).toBe(true);
});

test("운영자 키로 봉을 받지 못하면 게이트웨이 내 키로 받아 차트를 그린다", async ({ page, scenario, gateway }) => {
  const day = 86_400;
  const start = Math.floor(Date.parse("2025-11-24T00:00:00+09:00") / 1000);
  gateway.bars = [0, 1, 2].map((offset) => ({ t: start + offset * day, openCenti: 7_000_000, highCenti: 7_200_000, lowCenti: 6_900_000, closeCenti: 7_100_000, volume: 1000 }));
  scenario.on((url) => url.pathname === "/api/bars", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "운영자 키 없음", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/?symbol=086520");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", "3");
  expect(gateway.calls("bars")[0]).toMatchObject({ type: "bars", symbol: "086520", venue: "combined", cursor: null });
});
