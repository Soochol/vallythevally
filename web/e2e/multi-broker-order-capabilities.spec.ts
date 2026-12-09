import type { Request } from "@playwright/test";
import { BROKERS } from "../src/features/system-settings/brokers";
import { FakeGateway, GATEWAY_TARGET, showGatewayMeta } from "./fixtures/gateway";
import { expect, test as base } from "./harness";
import { BASE, CODE, cellAt, center, chipAt, dragChip, openOrderWindow, status, win } from "./order-window";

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

const routeButton = (page: import("@playwright/test").Page) => page.getByTestId("order-settings-button");

test("계좌가 NXT·SOR를 지원하지 않으면 경로 칸에서 숨기고 KRX로 바꿔 한 줄 안내한 뒤 그 경로로 주문한다", async ({ page, scenario, gateway }) => {
  gateway.capabilities = { ...BROKERS.kiwoom.trading, venues: ["krx"] };
  await openOrderWindow(page, scenario, false, "combined");
  await expect(win(page)).toHaveAttribute("data-venue", "krx");
  await expect(status(page)).toContainText("이 계좌는 SOR 경로를 지원하지 않아 KRX로 바꿨습니다");
  await routeButton(page).click();
  const routes = page.getByTestId("order-settings").getByRole("group", { name: "주문 경로" });
  await expect(routes.getByRole("button")).toHaveText(["KRX"]);
  await page.keyboard.press("Escape");
  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => gateway.calls("order").length).toBe(1);
  expect(gateway.calls("order")[0]!.order.command).toMatchObject({ type: "place", target: GATEWAY_TARGET, venue: "krx" });
});

test("모든 경로를 지원하는 계좌는 경로 칸이 그대로이고 안내가 없다", async ({ page, scenario }) => {
  await openOrderWindow(page, scenario, false, "combined");
  await expect(win(page)).toHaveAttribute("data-venue", "combined");
  await expect(status(page)).toHaveCount(0);
  await routeButton(page).click();
  await expect(page.getByTestId("order-settings").getByRole("group", { name: "주문 경로" }).getByRole("button")).toHaveText(["SOR", "KRX", "NXT"]);
});

test("정정을 지원하지 않는 계좌에서 주문을 다른 가격으로 끌면 놓을 수 없다고 알리고 놓아도 보내지 않는다", async ({ page, scenario, gateway, legacyTrading }) => {
  gateway.capabilities = { ...BROKERS.kiwoom.trading, amend: "none" };
  gateway.open = [{ orderNo: "0000777", symbol: CODE, side: "buy", price: { kind: "limit", price: BASE - 100 }, quantity: 5, remainingQuantity: 5, placedAtMs: Date.now() }];
  await openOrderWindow(page, scenario);
  await expect(chipAt(page, "buy", BASE - 100)).toBeVisible();
  await dragChip(page, chipAt(page, "buy", BASE - 100), await center(cellAt(page, "buy", BASE - 200)), false);
  await expect(page.getByTestId("order-ghost")).toContainText("이 계좌는 정정할 수 없습니다");
  await page.mouse.up();
  await expect(page.getByTestId("order-ghost")).toHaveCount(0);
  await expect(page.getByText("이 계좌는 정정을 지원하지 않습니다")).toHaveCount(0);
  expect(gateway.calls("order")).toHaveLength(0);
  expect(legacyTrading).toHaveLength(0);
});

test("가격만 정정하는 계좌에서는 정정 끌기가 그대로 게이트웨이로 나간다", async ({ page, scenario, gateway }) => {
  gateway.capabilities = { ...BROKERS.kiwoom.trading, amend: "price_only" };
  gateway.open = [{ orderNo: "0000777", symbol: CODE, side: "buy", price: { kind: "limit", price: BASE - 100 }, quantity: 5, remainingQuantity: 5, placedAtMs: Date.now() }];
  await openOrderWindow(page, scenario);
  await expect(chipAt(page, "buy", BASE - 100)).toBeVisible();
  await dragChip(page, chipAt(page, "buy", BASE - 100), await center(cellAt(page, "buy", BASE - 200)));
  await expect.poll(() => gateway.calls("order").length).toBe(1);
  expect(gateway.calls("order")[0]!.order.command).toMatchObject({ type: "amend", originalOrderNo: "0000777", price: { kind: "limit", price: BASE - 200 }, quantity: 5 });
});
