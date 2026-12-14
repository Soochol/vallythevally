import { describe, expect, it } from "vitest";
import type { KiwoomKey } from "../../api/generated/KiwoomKey";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import { accountNumberText, canPick, chooseAccount, optionNote, optionText } from "./orderAccount";
import { orderAccessOf } from "./useOrderData";

const account = (keyId: string, patch: Partial<OrdersAccount> = {}): OrdersAccount => ({ keyId, broker: "kiwoom", alias: keyId, market: false, state: "on", accountRef: `ref-${keyId}`, accountTail: "12", ...patch });
const status = (accounts: OrdersAccount[], patch: Partial<OrdersStatus> = {}): OrdersStatus => ({ state: "on", accountRef: "ref-a", accountTail: "01", message: "", accounts, ...patch });
const accounts = [account("a", { market: true, accountTail: "01" }), account("b", { accountTail: "05" }), account("c", { state: "off", accountTail: null, accountRef: null })];

describe("호가주문창이 쓸 계좌 고르기", () => {
  it("고른 계좌가 없으면 시세 키 계좌다", () => {
    const choice = chooseAccount(status(accounts), null);
    expect(choice.current?.ref).toBe("ref-a");
    expect(choice.current?.keyId).toBe("a");
    expect(choice.fellBack).toBe(false);
  });
  it("주문이 켜진 고른 계좌를 그대로 쓴다", () => {
    const choice = chooseAccount(status(accounts), "ref-b");
    expect(choice.current).toMatchObject({ keyId: "b", ref: "ref-b", tail: "05", state: "on" });
    expect(choice.fellBack).toBe(false);
  });
  it("고른 계좌가 목록에 없으면 시세 키 계좌로 돌아가고 알린다", () => {
    const choice = chooseAccount(status(accounts), "ref-gone");
    expect(choice.current?.ref).toBe("ref-a");
    expect(choice.fellBack).toBe(true);
    expect(choice.forget).toBe(true);
  });
  it("고른 계좌의 주문 사용이 꺼졌거나 계좌가 바뀌었으면 돌아간다", () => {
    expect(chooseAccount(status([accounts[0]!, account("b", { state: "off" })]), "ref-b").fellBack).toBe(true);
    expect(chooseAccount(status([accounts[0]!, account("b", { state: "account_changed" })]), "ref-b").fellBack).toBe(true);
  });
  it("상태를 받기 전에는 돌아가지 않는다", () => {
    expect(chooseAccount(undefined, "ref-b")).toEqual({ accounts: [], current: null, fellBack: false, forget: false });
  });
  it("엔진 계좌가 아직 모이는 중이면 고른 계좌가 아직 없어도 시세 키로 되돌리지 않는다", () => {
    expect(chooseAccount(status([]), "ref-b", "settling")).toEqual({ accounts: [], current: null, fellBack: false, forget: false });
    expect(chooseAccount(status([accounts[0]!]), "ref-b", "settling")).toEqual({ accounts: [accounts[0]!], current: null, fellBack: false, forget: false });
    expect(chooseAccount(status(accounts), "ref-b", "settling")).toMatchObject({ current: { keyId: "b", ref: "ref-b" }, fellBack: false, forget: false });
    expect(chooseAccount(status([accounts[0]!]), "ref-b", "settled")).toMatchObject({ current: { keyId: "a", ref: "ref-a" }, fellBack: true, forget: true });
  });
  it("계좌 확정이 늦어지면 시세 키로 돌아가 알리되 고른 계좌는 지우지 않는다", () => {
    expect(chooseAccount(status([accounts[0]!]), "ref-b", "overdue")).toMatchObject({ current: { keyId: "a", ref: "ref-a" }, fellBack: true, forget: false });
    expect(chooseAccount(status([]), "ref-b", "overdue")).toMatchObject({ current: { keyId: null, ref: "ref-a" }, fellBack: true, forget: false });
    expect(chooseAccount(status(accounts), "ref-b", "overdue")).toMatchObject({ current: { keyId: "b", ref: "ref-b" }, fellBack: false, forget: false });
    expect(chooseAccount(status([accounts[0]!]), null, "overdue")).toMatchObject({ current: { keyId: "a", ref: "ref-a" }, fellBack: false, forget: false });
    expect(chooseAccount(status([accounts[0]!]), null, "settling")).toMatchObject({ current: { keyId: "a", ref: "ref-a" }, fellBack: false, forget: false });
  });
  it("시세 키 계좌가 꺼져 있으면 위쪽 상태의 꺼짐과 문구를 그대로 쓴다", () => {
    const choice = chooseAccount(status(accounts, { state: "off", accountRef: null, accountTail: null, message: "주문 사용이 꺼져 있습니다" }), null);
    expect(choice.current).toMatchObject({ state: "off", ref: null, message: "주문 사용이 꺼져 있습니다" });
  });
  it("키가 둘 이상일 때만 고를 수 있다", () => {
    expect(canPick(accounts)).toBe(true);
    expect(canPick([accounts[0]!])).toBe(false);
    expect(canPick([])).toBe(false);
  });
  it("시세 계좌가 없으면 첫 번째 주문 가능한 계좌를 고른다", () => {
    const kisOnly = [account("kis1", { broker: "kis", alias: "한투 1", market: false, state: "on", accountRef: "ref-kis1", accountTail: "34" })];
    const choice = chooseAccount(status(kisOnly, { state: "off", accountRef: null, accountTail: null, message: "주문 사용이 꺼져 있습니다" }), null);
    expect(choice.current).toEqual({ keyId: "kis1", broker: "kis", brokerTag: null, ref: "ref-kis1", tail: "34", state: "on", message: "" });
    expect(choice.fellBack).toBe(false);

    const mixedKis = [
      account("kis-off", { broker: "kis", market: false, state: "off", accountRef: null, accountTail: null }),
      account("kis-on", { broker: "kis", market: false, state: "on", accountRef: "ref-kis-on", accountTail: "56" }),
    ];
    expect(chooseAccount(status(mixedKis, { state: "off", accountRef: null, accountTail: null }), null).current).toMatchObject({ keyId: "kis-on", broker: "kis", ref: "ref-kis-on", tail: "56", state: "on" });
    expect(chooseAccount(status(mixedKis, { state: "off", accountRef: null, accountTail: null }), "ref-gone")).toMatchObject({ current: { keyId: "kis-on", broker: "kis", ref: "ref-kis-on", state: "on" }, fellBack: true });
  });
  it("시세 계좌와 주문 가능한 계좌가 모두 없으면 유일한 계좌를 고른다", () => {
    const soleOffKis = [account("kis1", { broker: "kis", market: false, state: "off", accountRef: null, accountTail: "34" })];
    const choice = chooseAccount(status(soleOffKis, { state: "off", accountRef: null, accountTail: null, message: "한투 주문 꺼짐" }), null);
    expect(choice.current).toEqual({ keyId: "kis1", broker: "kis", brokerTag: null, ref: null, tail: "34", state: "off", message: "한투 주문 꺼짐" });
    expect(choice.fellBack).toBe(false);
  });
  it("단독 한투 시세 계좌가 켜져 있으면 그대로 고른다", () => {
    const kisMarket = [account("kis1", { broker: "kis", alias: "한투 1", market: true, state: "on", accountRef: "ref-kis1", accountTail: "34" })];
    const choice = chooseAccount(status(kisMarket, { state: "on", accountRef: "ref-kis1", accountTail: "34", message: "주문 사용이 켜져 있습니다" }), null);
    expect(choice.current).toEqual({ keyId: "kis1", broker: "kis", brokerTag: null, ref: "ref-kis1", tail: "34", state: "on", message: "주문 사용이 켜져 있습니다" });
    expect(choice.fellBack).toBe(false);
  });
});

describe("계좌 목록 글자", () => {
  it("증권사가 하나면 이름 없이 끝 2자리만 보인다", () => {
    expect(accountNumberText(null, "12")).toBe("****-**12");
    expect(accountNumberText(null, null)).toBe("계좌 —");
    expect(accountNumberText("증권사 2", "34")).toBe("증권사 2 ****-**34");
    expect(accountNumberText("증권사 2", null)).toBe("증권사 2 —");
    expect(optionText(account("b", { alias: "위탁 2", accountTail: "05" }), accounts)).toBe("위탁 2 · ****-**05");
    expect(optionText(account("c", { alias: "연금", accountTail: null }), accounts)).toBe("연금 · 계좌 미확인");
  });
  it("증권사가 둘이면 끝자리가 같아도 증권사 번호로 가르고 고른 계좌의 참조와 증권사를 쓴다", () => {
    const withKis = [accounts[0]!, account("kis", { broker: "kis", alias: "둘째", accountTail: "01" })];
    expect(withKis.map((entry) => optionText(entry, withKis))).toEqual(["a · 증권사 1 ****-**01", "둘째 · 증권사 2 ****-**01"]);
    expect(chooseAccount(status(withKis), "ref-kis").current?.brokerTag).toBe("증권사 2");
    expect(chooseAccount(status(withKis), null).current?.brokerTag).toBe("증권사 1");
    expect(chooseAccount(status(withKis), "ref-kis").current).toMatchObject({ keyId: "kis", broker: "kis", ref: "ref-kis", tail: "01" });
    expect(chooseAccount(status(withKis), null).current?.broker).toBe("kiwoom");
  });
  it("시세 키는 시세, 주문이 꺼진 계좌는 주문 꺼짐이다", () => {
    expect(optionNote(accounts[0]!)).toBe("시세");
    expect(optionNote(accounts[1]!)).toBeNull();
    expect(optionNote(accounts[2]!)).toBe("주문 꺼짐");
    expect(optionNote(account("d", { state: "account_changed" }))).toBe("계좌 바뀜");
  });
});

const linkOf = (state: KiwoomLinkStatus["state"]): KiwoomLinkStatus => ({
  environment: "real",
  keySource: "file",
  appKeyTail: "1234",
  credentialId: "c1",
  state,
  problem: null,
  message: "",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: null,
  symbolCount: null,
  registeredIp: null,
  atStart: null,
});

const keyOf = (keyId: string, state: KiwoomLinkStatus["state"], patch: Partial<KiwoomKey> = {}): KiwoomKey => ({
  keyId,
  alias: keyId,
  broker: "kiwoom",
  source: "file",
  appKeyTail: "1234",
  market: false,
  disabled: false,
  blocked: null, reconnectAt: null,
  link: linkOf(state),
  kisAccount: null,
  ...patch,
});

describe("선택한 계좌 연결 기준 주문 접근", () => {
  it("시세 키가 끊겨도 연결된 비시세 키움 계좌는 열려 있다", () => {
    const choice = chooseAccount(status(accounts), "ref-b");
    const keys = [keyOf("a", "disconnected", { market: true }), keyOf("b", "connected")];
    expect(orderAccessOf(choice, linkOf("disconnected"), keys)).toEqual({ open: true, reason: null });
  });
  it("시세 키가 연결돼 있어도 비시세 키움 계좌가 끊겼으면 잠근다", () => {
    const choice = chooseAccount(status(accounts), "ref-b");
    const keys = [keyOf("a", "connected", { market: true }), keyOf("b", "disconnected")];
    expect(orderAccessOf(choice, linkOf("connected"), keys)).toEqual({ open: false, reason: "연결되지 않아 주문할 수 없습니다" });
  });
  it("시세 키움 계좌가 끊기면 잠근다", () => {
    const choice = chooseAccount(status(accounts), null);
    const keys = [keyOf("a", "disconnected", { market: true }), keyOf("b", "connected")];
    expect(orderAccessOf(choice, linkOf("disconnected"), keys)).toEqual({ open: false, reason: "연결되지 않아 주문할 수 없습니다" });
  });
  it("한투 계좌도 자기 키 연결 상태를 따른다", () => {
    const kisOnly = [account("kis1", { broker: "kis", market: true, state: "on", accountRef: "ref-kis1", accountTail: "34" })];
    const choice = chooseAccount(status(kisOnly, { state: "on", accountRef: "ref-kis1", accountTail: "34" }), null);
    expect(orderAccessOf(choice, linkOf("disconnected"), [keyOf("kis1", "connected", { broker: "kis", market: true })])).toEqual({ open: true, reason: null });
    expect(orderAccessOf(choice, linkOf("connected"), [keyOf("kis1", "disconnected", { broker: "kis", market: true })])).toEqual({ open: false, reason: "연결되지 않아 주문할 수 없습니다" });
  });
  it("키 목록이 아직 없을 때 비시세 키움 계좌는 시세 키 끊김만으로 잠그지 않는다", () => {
    const choice = chooseAccount(status(accounts), "ref-b");
    expect(orderAccessOf(choice, linkOf("disconnected"), undefined)).toEqual({ open: true, reason: null });
    expect(orderAccessOf(chooseAccount(status(accounts), null), linkOf("disconnected"), undefined)).toEqual({ open: false, reason: "연결되지 않아 주문할 수 없습니다" });
  });
});
