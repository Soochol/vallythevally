import { describe, expect, test } from "vitest";
import type { StoredRule } from "../../session/accumulate";
import type { PresenceKey } from "../../stores/keyPresence";
import {
  hasActiveLiveAccumulateRule,
  hasStoredDeviceKeys,
  logoutWarningText,
  planDirectOpenOrders,
  summarizeOpenOrders,
} from "./logoutCheck";

const keyOf = (overrides: Partial<PresenceKey> = {}): PresenceKey => ({
  id: "A".repeat(43),
  broker: "kiwoom",
  alias: "주계좌",
  view: { type: "ready" },
  owner: "owned",
  ownerDetail: null,
  account: "5000000100",
  disabled: false,
  ...overrides,
});

const ruleOf = (expiresAtMs: number): StoredRule => ({
  version: 1,
  signed: {
    rule: {
      id: "rule-1",
      target: { broker: "kiwoom", brokerAccount: "5000000100" },
      symbol: "005930",
      basis: { kind: "amount", won: 100_000 },
      cycle: { kind: "daily" },
      atMinute: 570,
      orderKind: "market",
      priceCapWon: null,
      expiresAtMs,
    },
    deviceKey: "D".repeat(43),
    signedAtMs: 1_000,
    signature: "S".repeat(64),
  },
});

describe("로그아웃 사전 점검 순수 함수", () => {
  test("hasStoredDeviceKeys는 금고 보고와 키 목록으로 저장 키 존재 여부를 판별한다", () => {
    expect(hasStoredDeviceKeys({ vault: { type: "keys", count: 1 }, keys: [], appOnlyAccounts: [] })).toBe(true);
    expect(hasStoredDeviceKeys({ vault: { type: "keys", count: 0 }, keys: [keyOf()], appOnlyAccounts: [] })).toBe(false);
    expect(hasStoredDeviceKeys({ vault: { type: "silent" }, keys: [keyOf()], appOnlyAccounts: [] })).toBe(false);
    expect(hasStoredDeviceKeys({ vault: { type: "unknown" }, keys: [], appOnlyAccounts: [] })).toBe(false);
    expect(hasStoredDeviceKeys({ vault: { type: "unknown" }, keys: [keyOf()], appOnlyAccounts: [] })).toBe(true);
    expect(
      hasStoredDeviceKeys({
        vault: { type: "unknown" },
        keys: [],
        appOnlyAccounts: [{ id: "B".repeat(43), broker: "kis", brokerAccount: "12345678-01", alias: "한투" }],
      }),
    ).toBe(true);
  });

  test("planDirectOpenOrders는 앱 전용·비활성·정착 중·차단 키를 구분해 미체결 조회 계획을 세운다", () => {
    const appOnlyOnly = planDirectOpenOrders(
      {
        vault: { type: "keys", count: 1 },
        engine: "ready",
        keys: [],
        appOnlyAccounts: [{ id: "K".repeat(43), broker: "kis", brokerAccount: "12345678-01", alias: "한투" }],
      },
      (broker) => broker === "kiwoom",
    );
    expect(appOnlyOnly).toEqual({ kind: "none" });

    const disabledOnly = planDirectOpenOrders(
      {
        vault: { type: "keys", count: 1 },
        engine: "ready",
        keys: [keyOf({ disabled: true })],
        appOnlyAccounts: [],
      },
      (broker) => broker === "kiwoom",
    );
    expect(disabledOnly).toEqual({ kind: "none" });

    const settlingKis = planDirectOpenOrders(
      {
        vault: { type: "keys", count: 1 },
        engine: "ready",
        keys: [keyOf({ broker: "kis", account: "50112233-01", owner: "pending", view: { type: "issuing" } })],
        appOnlyAccounts: [],
      },
      () => true,
    );
    expect(settlingKis).toEqual({ kind: "checking" });

    const settlingKiwoomAccount = planDirectOpenOrders(
      {
        vault: { type: "keys", count: 1 },
        engine: "ready",
        keys: [keyOf({ broker: "kiwoom", account: null, owner: "owned", view: { type: "ready" } })],
        appOnlyAccounts: [],
      },
      (broker) => broker === "kiwoom",
    );
    expect(settlingKiwoomAccount).toEqual({ kind: "checking" });

    const readyAndBlocked = planDirectOpenOrders(
      {
        vault: { type: "keys", count: 2 },
        engine: "ready",
        keys: [
          keyOf({ id: "A".repeat(43), account: "5000000100" }),
          keyOf({ id: "B".repeat(43), account: "5000000200", view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } }),
        ],
        appOnlyAccounts: [],
      },
      (broker) => broker === "kiwoom",
    );
    expect(readyAndBlocked).toEqual({ kind: "query", targets: ["kiwoom:5000000100"], hasUncheckable: true });

    const unavailable = planDirectOpenOrders(
      {
        vault: { type: "keys", count: 1 },
        engine: "unavailable",
        keys: [],
        appOnlyAccounts: [],
      },
      (broker) => broker === "kiwoom",
    );
    expect(unavailable).toEqual({ kind: "failed" });
  });

  test("summarizeOpenOrders는 성공 합계와 실패·미확인 계좌 여부를 판별한다", () => {
    expect(summarizeOpenOrders([{ status: "fulfilled", value: 0 }])).toEqual({ kind: "none" });
    expect(summarizeOpenOrders([{ status: "fulfilled", value: 0 }], true)).toEqual({ kind: "failed", knownCount: 0 });
    expect(summarizeOpenOrders([{ status: "fulfilled", value: 2 }, { status: "fulfilled", value: 1 }])).toEqual({ kind: "open", count: 3 });
    expect(summarizeOpenOrders([{ status: "rejected", reason: new Error("down") }])).toEqual({ kind: "failed", knownCount: 0 });
    expect(summarizeOpenOrders([{ status: "fulfilled", value: 2 }, { status: "rejected", reason: new Error("down") }])).toEqual({ kind: "failed", knownCount: 2 });
  });

  test("hasActiveLiveAccumulateRule은 만료·빈 목록에서는 false, 유효 규칙이 있으면 true다", () => {
    expect(hasActiveLiveAccumulateRule([], 10_000)).toBe(false);
    expect(hasActiveLiveAccumulateRule([ruleOf(10_000)], 10_000)).toBe(false);
    expect(hasActiveLiveAccumulateRule([ruleOf(20_000)], 10_000)).toBe(true);
  });

  test("logoutWarningText는 키 삭제 여부와 보관 위치에 맞는 문구를 돌려준다", () => {
    expect(logoutWarningText("browser_vault", false)).toBe("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
    expect(logoutWarningText("keychain", false)).toBe("이 기기의 로그인이 끝납니다. 키는 이 PC 키체인에 남습니다.");
    expect(logoutWarningText("browser_vault", true)).toBe(
      "이 기기의 로그인이 끝나고, 이 계정의 증권사 키를 이 기기에서 지웁니다. 다른 계정 키와 서버 동기화 묶음은 남습니다.",
    );
  });
});
