import { BROKERS } from "../src/features/system-settings/brokers";
import { showDirectMeta } from "./fixtures/direct-app";
import { FakeGateway, showGatewayMeta } from "./fixtures/gateway";
import { expect, test as base } from "./harness";
import { BASE, cellAt, openOrderWindow, win } from "./order-window";

const KIS_TARGET = { broker: "kis", brokerAccount: "5011223344" } as const;
const LOCK_TEXT = "이 계좌는 데스크톱 앱에서 주문할 수 있습니다";

const test = base.extend<{ gateway: FakeGateway }>({
  gateway: async ({ context }, use) => {
    const gateway = await FakeGateway.start();
    gateway.accountTarget = KIS_TARGET;
    gateway.capabilities = BROKERS.kis.trading;
    await showGatewayMeta(context, gateway.url);
    await gateway.routeApi(context);
    await use(gateway);
    await gateway.close();
  },
});

test("직결이 켜져 있으면 한투 계좌는 호가를 보이되 안내 띠가 뜨고 주문은 나가지 않는다", async ({ page, context, scenario, gateway }) => {
  await showDirectMeta(context);
  await openOrderWindow(page, scenario);
  await expect(page.getByTestId("order-lock-band")).toHaveText(LOCK_TEXT);
  await expect(win(page).getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(win(page)).not.toHaveAttribute("data-writable", "");
  await expect(win(page).getByTestId("order-gate")).toHaveCount(0);
  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => gateway.calls("accounts").length).toBeGreaterThan(0);
  expect(gateway.calls("order")).toHaveLength(0);
});

test("직결 표시가 없으면 한투 계좌도 지금처럼 주문할 수 있고 안내 띠가 없다", async ({ page, scenario, gateway }) => {
  await openOrderWindow(page, scenario);
  await expect(page.getByTestId("order-lock-band")).toHaveCount(0);
  await expect(win(page)).toHaveAttribute("data-writable", "");
  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => gateway.calls("order").length).toBe(1);
});
