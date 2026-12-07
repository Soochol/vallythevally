// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { OrdersAccount } from "../api/generated/OrdersAccount";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { GatewayOrderSwitch } from "./GatewayOrderSwitch";

resetDomAfterEach();

const kiwoomAccount: OrdersAccount = { keyId: "kiwoom:5000000100", broker: "kiwoom", alias: "주계좌", market: false, state: "off", accountRef: "kiwoom:5000000100", accountTail: "00" };
const kisAccount: OrdersAccount = { keyId: "kis:6000000177", broker: "kis", alias: "한투 보조", market: false, state: "off", accountRef: "kis:6000000177", accountTail: "77" };

let directMeta: HTMLMetaElement;

beforeEach(() => {
  directMeta = document.createElement("meta");
  directMeta.name = "tikk-direct";
  directMeta.content = "on";
  document.head.append(directMeta);
});

afterEach(() => directMeta.remove());

function stubOrders(accounts: readonly OrdersAccount[]) {
  return stubFetch((call) => {
    if (call.pathname === "/api/system/orders") return { body: { state: "off", accountRef: accounts[0]?.accountRef ?? null, accountTail: accounts[0]?.accountTail ?? null, message: "", accounts } };
    return undefined;
  });
}

test("직결 모드에서 앱 전용 계좌만 있으면 주문 켜기 입력을 만들지 않는다", async () => {
  stubOrders([kisAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  expect(await screen.findByText("이 계좌는 데스크톱 앱에서 주문할 수 있습니다")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "주문 켜기" })).toBeNull();
  expect(screen.queryByText(/계좌번호 끝 2자리/)).toBeNull();
  expect(document.body.textContent).not.toContain("****-**77");
  client.clear();
});

test("직결 모드에서 앱 전용 계좌가 앞에 와도 확인 입력은 웹 주문 계좌 기준이다", async () => {
  stubOrders([kisAccount, kiwoomAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  expect(await screen.findByText("주계좌 계좌번호 끝 2자리")).toBeTruthy();
  expect(document.body.textContent).not.toContain("한투 보조");
  expect(screen.queryByText("한투 보조 계좌번호 끝 2자리")).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "00" } });
  expect((screen.getByRole("button", { name: "주문 켜기" }) as HTMLButtonElement).disabled).toBe(false);
  client.clear();
});
