import type { Request } from "@playwright/test";
import { FakeGateway, GATEWAY_TARGET, showGatewayMeta } from "./fixtures/gateway";
import { cell, expect, test as base, windowTabs } from "./harness";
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
