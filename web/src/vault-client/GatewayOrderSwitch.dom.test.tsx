// @vitest-environment happy-dom
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { OrdersAccount } from "../api/generated/OrdersAccount";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { GatewayOrderSwitch } from "./GatewayOrderSwitch";

resetDomAfterEach();

const kiwoomAccount: OrdersAccount = { keyId: "kiwoom:5012345611", broker: "kiwoom", alias: "주계좌", market: false, state: "on", accountRef: "kiwoom:5012345611", accountTail: "56" };
const secondAccount: OrdersAccount = { ...kiwoomAccount, keyId: "kiwoom:6000000177", alias: "보조", accountRef: "kiwoom:6000000177", accountTail: "00" };
const kisAccount: OrdersAccount = { keyId: "kis:6000000177", broker: "kis", alias: "한투 보조", market: false, state: "on", accountRef: "kis:6000000177", accountTail: "77" };

let directMeta: HTMLMetaElement;

beforeEach(() => {
  directMeta = document.createElement("meta");
  directMeta.name = "tikk-direct";
  directMeta.content = "on";
  document.head.append(directMeta);
});

afterEach(() => directMeta.remove());

function stubOrders(accounts: readonly OrdersAccount[], message = "") {
  stubFetch((call) =>
    call.pathname === "/api/system/orders"
      ? { body: { state: accounts.length > 0 ? "on" : "off", accountRef: accounts[0]?.accountRef ?? null, accountTail: accounts[0]?.accountTail ?? null, message, accounts } }
      : undefined,
  );
}

test("직결 모드의 계좌 칸은 웹 주문 계좌의 별칭과 끝자리만 줄로 보이고 켜는 것이 없다", async () => {
  stubOrders([kisAccount, kiwoomAccount, secondAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  expect((await screen.findAllByRole("listitem")).map((item) => item.textContent)).toEqual(["주계좌 · ****-**56", "보조 · ****-**00"]);
  for (const role of ["switch", "button", "textbox"]) expect(screen.queryByRole(role)).toBeNull();
  expect(document.body.textContent).not.toContain("주문");
  client.clear();
});

test("직결 모드에서 앱 전용 계좌만 있으면 앱에서 주문한다는 안내를 보인다", async () => {
  stubOrders([kisAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  expect(await screen.findByText("이 계좌는 데스크톱 앱에서 주문할 수 있습니다")).toBeTruthy();
  expect(document.body.textContent).not.toContain("****-**77");
  client.clear();
});

test("연결된 계좌가 없으면 상태 안내 문구를 보인다", async () => {
  stubOrders([], "연결되지 않아 주문할 수 없습니다");
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  expect(await screen.findByText("연결되지 않아 주문할 수 없습니다")).toBeTruthy();
  client.clear();
});
