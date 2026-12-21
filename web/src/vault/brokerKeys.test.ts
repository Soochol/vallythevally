import { describe, expect, test } from "vitest";
import { BROKER_PROFILE } from "../api/generated/brokerProfiles";
import { BROKERS_IN_ORDER, isBroker, isBrokerAccount, takesKeyField } from "./brokerKeys";
import { parseCommand } from "./protocol";
import { validAccountNo, validHtsId } from "./store";

describe("프로필이 정하는 금고 입력 칸", () => {
  test("증권사 목록은 생성 프로필 순서이고 모르는 증권사는 거른다", () => {
    expect(BROKERS_IN_ORDER).toEqual(Object.keys(BROKER_PROFILE));
    expect(isBroker("kiwoom")).toBe(true);
    expect(isBroker("kis")).toBe(true);
    expect(isBroker("toString")).toBe(false);
    expect(isBroker("unknown")).toBe(false);
    expect(isBroker(1)).toBe(false);
  });

  test("한투 전용 칸은 프로필의 key_fields가 있는 증권사만 받는다", () => {
    expect(takesKeyField("kis", "hts_id")).toBe(true);
    expect(takesKeyField("kis", "account_no")).toBe(true);
    expect(takesKeyField("kiwoom", "hts_id")).toBe(false);
    expect(takesKeyField("kiwoom", "account_no")).toBe(false);
    expect(validHtsId("kis", "abc123")).toBe(true);
    expect(validHtsId("kiwoom", "abc123")).toBe(false);
    expect(validHtsId("kiwoom", "")).toBe(true);
    expect(validAccountNo("kis", "12345678-01")).toBe(true);
    expect(validAccountNo("kis", "1234567801")).toBe(true);
    expect(validAccountNo("kiwoom", "12345678-01")).toBe(false);
    expect(validAccountNo("kis", "12345")).toBe(false);
  });

  test("view 명령은 알려진 증권사만 싣고 모르는 증권사면 모르는 명령이다", () => {
    expect(parseCommand({ type: "view", id: 3, view: "keys", broker: "kis" })).toEqual({ type: "view", id: 3, view: "keys", broker: "kis" });
    expect(parseCommand({ type: "view", id: 3, view: "keys" })).toEqual({ type: "view", id: 3, view: "keys" });
    expect(parseCommand({ type: "view", id: 3, view: "keys", broker: "other" })).toEqual({ type: "unknown", id: 3 });
    expect(parseCommand({ type: "view", id: 3, view: "bogus", broker: "kis" })).toEqual({ type: "unknown", id: 3 });
  });

  test("add와 key 화면은 증권사와 지문 하나만 싣고 다른 모양은 모르는 명령이다", () => {
    const fingerprint = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
    expect(parseCommand({ type: "view", id: 4, view: "add", broker: "kis" })).toEqual({ type: "view", id: 4, view: "add", broker: "kis" });
    expect(parseCommand({ type: "view", id: 4, view: "add" })).toEqual({ type: "unknown", id: 4 });
    expect(parseCommand({ type: "view", id: 4, view: "add", broker: "other" })).toEqual({ type: "unknown", id: 4 });
    expect(parseCommand({ type: "view", id: 4, view: "add", broker: "kis", key: fingerprint })).toEqual({ type: "unknown", id: 4 });
    expect(parseCommand({ type: "view", id: 5, view: "key", key: fingerprint })).toEqual({ type: "view", id: 5, view: "key", key: fingerprint });
    expect(parseCommand({ type: "view", id: 5, view: "key" })).toEqual({ type: "unknown", id: 5 });
    expect(parseCommand({ type: "view", id: 5, view: "key", key: fingerprint.slice(1) })).toEqual({ type: "unknown", id: 5 });
    expect(parseCommand({ type: "view", id: 5, view: "key", key: fingerprint, broker: "kis" })).toEqual({ type: "unknown", id: 5 });
    expect(parseCommand({ type: "view", id: 5, view: "keys", key: fingerprint })).toEqual({ type: "unknown", id: 5 });
  });

  test("view 명령은 dark와 light 색만 싣고 다른 값은 모르는 명령이다", () => {
    expect(parseCommand({ type: "view", id: 6, view: "list", theme: "light" })).toEqual({ type: "view", id: 6, view: "list", theme: "light" });
    expect(parseCommand({ type: "view", id: 6, view: "keys", broker: "kis", theme: "dark" })).toEqual({ type: "view", id: 6, view: "keys", broker: "kis", theme: "dark" });
    expect(parseCommand({ type: "view", id: 6, view: "add", broker: "kiwoom", theme: "dark" })).toEqual({ type: "view", id: 6, view: "add", broker: "kiwoom", theme: "dark" });
    expect(parseCommand({ type: "view", id: 6, view: "list", theme: "#fff" })).toEqual({ type: "unknown", id: 6 });
    expect(parseCommand({ type: "view", id: 6, view: "list", theme: 1 })).toEqual({ type: "unknown", id: 6 });
  });

  test("계좌번호 형식은 숫자와 하이픈 1~20자만 받는다", () => {
    for (const ok of ["5000000100", "12345678-01", "1", "0".repeat(20)]) expect(isBrokerAccount(ok)).toBe(true);
    for (const bad of ["", "12a", "no good", "0".repeat(21), 123, null]) expect(isBrokerAccount(bad)).toBe(false);
  });
});
