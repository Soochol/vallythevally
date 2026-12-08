// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { OrdersAccount } from "../api/generated/OrdersAccount";
import type { OrdersState } from "../api/generated/OrdersState";
import { errorResponse, renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { GatewayOrderSwitch } from "./GatewayOrderSwitch";

resetDomAfterEach();

const kiwoomAccount: OrdersAccount = { keyId: "kiwoom:5012345611", broker: "kiwoom", alias: "주계좌", market: false, state: "off", accountRef: "kiwoom:5012345611", accountTail: "56" };
const secondAccount: OrdersAccount = { ...kiwoomAccount, keyId: "kiwoom:6000000177", alias: "보조", accountRef: "kiwoom:6000000177", accountTail: "00" };
const kisAccount: OrdersAccount = { keyId: "kis:6000000177", broker: "kis", alias: "한투 보조", market: false, state: "off", accountRef: "kis:6000000177", accountTail: "77" };

let directMeta: HTMLMetaElement;

beforeEach(() => {
  directMeta = document.createElement("meta");
  directMeta.name = "tikk-direct";
  directMeta.content = "on";
  document.head.append(directMeta);
});

afterEach(() => directMeta.remove());

function stubOrders(accounts: readonly OrdersAccount[], initial: OrdersState = "off", refusal: string | null = null) {
  let state = initial;
  const statusBody = () => ({ state, accountRef: accounts[0]?.accountRef ?? null, accountTail: accounts[0]?.accountTail ?? null, message: "", accounts });
  return stubFetch((call) => {
    if (call.pathname !== "/api/system/orders") return undefined;
    if (call.method === "PUT") {
      if (refusal !== null) return errorResponse(refusal, { code: "conflict", status: 409 });
      state = (call.json() as { enabled: boolean }).enabled ? "on" : "off";
    }
    return { body: statusBody() };
  });
}

const orderSwitch = () => screen.findByRole("switch", { name: "주문 사용" });
const confirmDialog = () => screen.getByRole("dialog", { name: "실전 주문 켜기" });
const enableButton = () => within(confirmDialog()).getByRole("button", { name: "실전 주문 켜기" }) as HTMLButtonElement;
const typeTail = (value: string) => fireEvent.change(within(confirmDialog()).getByRole("textbox"), { target: { value } });

test("직결 모드에서 앱 전용 계좌만 있으면 주문 스위치를 만들지 않는다", async () => {
  stubOrders([kisAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  expect(await screen.findByText("이 계좌는 데스크톱 앱에서 주문할 수 있습니다")).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(document.body.textContent).not.toContain("****-**77");
  client.clear();
});

test("직결 모드에서 앱 전용 계좌가 앞에 와도 확인 창은 웹 주문 계좌 기준이다", async () => {
  stubOrders([kisAccount, kiwoomAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  fireEvent.click(await orderSwitch());
  expect(confirmDialog().textContent).toContain("주계좌 · ****-**56");
  expect(confirmDialog().textContent).not.toContain("한투 보조");
  expect(confirmDialog().textContent).not.toContain("모두 적용");
  client.clear();
});

test("스위치를 켜면 요청 없이 실제 체결 경고 창이 먼저 뜨고, 취소하면 아무것도 보내지 않는다", async () => {
  const api = stubOrders([kiwoomAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  const toggle = await orderSwitch();
  expect(screen.queryByText(/실제 체결/)).toBeNull();
  fireEvent.click(toggle);
  expect(within(confirmDialog()).getByText("실제 체결됩니다")).toBeTruthy();
  expect(enableButton().className).toContain("btn-danger");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(within(confirmDialog()).getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.callsTo("PUT", "/api/system/orders")).toHaveLength(0);
  client.clear();
});

test("숫자 2자리를 넣어야 켜지고, 켜지면 창이 닫힌다", async () => {
  const api = stubOrders([kiwoomAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  const toggle = await orderSwitch();
  fireEvent.click(toggle);
  expect(enableButton().disabled).toBe(true);
  typeTail("5a");
  expect(enableButton().disabled).toBe(true);
  typeTail("5a6");
  expect(enableButton().disabled).toBe(false);
  fireEvent.click(enableButton());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(api.callsTo("PUT", "/api/system/orders").map((call) => call.json())).toEqual([{ enabled: true, confirmAccountTail: "56", keyId: kiwoomAccount.keyId }]);
  client.clear();
});

test("켜기가 거절되면 창 안에 사유를 보이고 스위치는 꺼진 채다", async () => {
  stubOrders([kiwoomAccount], "off", "계좌번호 끝자리가 맞지 않습니다");
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  const toggle = await orderSwitch();
  fireEvent.click(toggle);
  typeTail("11");
  fireEvent.click(enableButton());
  expect((await within(confirmDialog()).findByRole("alert")).textContent).toBe("계좌번호 끝자리가 맞지 않습니다");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  client.clear();
});

test("끄기는 확인 창 없이 바로 보낸다", async () => {
  const api = stubOrders([kiwoomAccount], "on");
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  const toggle = await orderSwitch();
  fireEvent.click(toggle);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(api.callsTo("PUT", "/api/system/orders").map((call) => call.json())).toEqual([{ enabled: false, confirmAccountTail: null, keyId: kiwoomAccount.keyId }]);
  client.clear();
});

test("웹 주문 계좌가 여럿이면 확인 창이 모두에 적용됨을 알린다", async () => {
  stubOrders([kiwoomAccount, secondAccount]);
  const { client } = renderWithProviders(<GatewayOrderSwitch />);
  fireEvent.click(await orderSwitch());
  expect(confirmDialog().textContent).toContain("실제 체결됩니다 · 연결된 계좌 2개에 모두 적용");
  client.clear();
});
