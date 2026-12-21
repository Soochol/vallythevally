import { expect, test } from "vitest";
import type { Broker } from "../api/generated/contract/Broker";
import type { PresenceKey } from "../stores/keyPresence";
import type { EnginePoolView } from "../vault/engine/types";
import { directConnectSummary } from "./vaultDriver";

const key = (id: string, overrides: Partial<PresenceKey> = {}): PresenceKey => ({
  id,
  broker: "kiwoom",
  alias: id,
  view: null,
  owner: "owned",
  ownerDetail: null,
  account: null,
  disabled: false,
  ...overrides,
});

const KIS_STORED = [{ broker: "kis" as const, brokerAccount: null, alias: "한투" }];
const IP_NEEDED_POOL: EnginePoolView = { type: "ip_registration_needed", sinceMs: 1 };

const summaryOf = (
  keys: readonly PresenceKey[],
  broker?: Broker,
  appOnly: readonly { readonly broker: Broker }[] = [],
  pool: EnginePoolView = { type: "running" },
) => directConnectSummary({ engine: "ready", pool, keys, appOnly }, true, broker);

function withDesktopWindow(run: () => void): void {
  const hadWindow = "window" in globalThis;
  const prevWindow = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: {} }, configurable: true, writable: true });
  try {
    run();
  } finally {
    if (hadWindow) Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("한투 키만 있으면 브로커를 넘기지 않아도 저장됨으로 끝난다", () => {
  const summary = summaryOf([], undefined, KIS_STORED);
  expect(summary).toMatchObject({ state: "connected", targetKeyId: null });
});

test("키움 키가 모두 비활성이면 연결 확인 중에 머물지 않는다", () => {
  const summary = summaryOf([key("kiwoom-1", { disabled: true, view: { type: "disabled" } })]);
  expect(summary).toMatchObject({ state: "idle" });
  expect(summaryOf([key("kiwoom-1", { disabled: true })], undefined, KIS_STORED)).toMatchObject({ state: "connected", targetKeyId: null });
});

test("정해진 증권사의 키가 모두 비활성이어도 확인 중에 머물지 않는다", () => {
  expect(summaryOf([key("kiwoom-1", { disabled: true })], "kiwoom")).toMatchObject({ state: "idle" });
});

test("정상 키 뒤에 추가한 거절된 키의 오류를 연결됨이 가리지 않는다", () => {
  const ready = key("good", { view: { type: "ready" } });
  const typo = key("typo", { view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } });
  expect(summaryOf([ready, typo])).toMatchObject({ state: "failed", refusal: "key_rejected", targetKeyId: "typo", retryKind: "retry" });
  const lost = key("lost", { view: { type: "blocked", reason: "token_lost", sinceMs: 1 } });
  expect(summaryOf([ready, lost])).toMatchObject({ state: "failed", refusal: "broker_unavailable", targetKeyId: "lost" });
});

test("정상 키만 있으면 연결됨이고, 아직 보이지 않은 키는 확인 중이다", () => {
  expect(summaryOf([key("good", { view: { type: "ready" } })])).toMatchObject({ state: "connected", targetKeyId: "good" });
  expect(summaryOf([key("pending")])).toMatchObject({ state: "running" });
  expect(summaryOf([])).toMatchObject({ state: "running" });
});

test("한투 키가 있어도 정해진 증권사가 키움이면 한투 키는 그 증권사의 연결을 가리지 않는다", () => {
  expect(summaryOf([key("good", { view: { type: "ready" } })], "kiwoom", KIS_STORED)).toMatchObject({ state: "connected", targetKeyId: "good" });
  expect(summaryOf([], "kiwoom", KIS_STORED)).toMatchObject({ state: "running" });
});

test("데스크톱 앱 안에서는 한투 키의 실제 연결 상태를 추적한다", () => {
  withDesktopWindow(() => {
    expect(summaryOf([key("kis-1", { broker: "kis", view: null })], "kis")).toMatchObject({ state: "running" });
    expect(summaryOf([key("kis-1", { broker: "kis", view: { type: "ready" } })], "kis")).toMatchObject({ state: "connected", targetKeyId: "kis-1" });
    expect(summaryOf([key("kis-1", { broker: "kis", view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } })], "kis")).toMatchObject({ state: "failed", refusal: "key_rejected" });
  });
});

test("키움 풀이 IP 등록 대기여도 데스크톱 앱의 한투·토스 키 요약은 실제 상태를 반환한다", () => {
  withDesktopWindow(() => {
    const kiwoomActive = key("kiwoom-1", { view: { type: "ready" } });
    const kiwoomDisabled = key("kiwoom-off", { disabled: true, view: { type: "disabled" } });

    for (const broker of ["kis", "toss"] as const) {
      const ready = key(`${broker}-ready`, { broker, view: { type: "ready" } });
      const rejected = key(`${broker}-rejected`, { broker, view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } });
      const pending = key(`${broker}-pending`, { broker, view: null });

      expect(summaryOf([ready], broker, [], IP_NEEDED_POOL)).toMatchObject({ state: "connected", targetKeyId: ready.id });
      expect(summaryOf([kiwoomActive, ready], broker, [], IP_NEEDED_POOL)).toMatchObject({ state: "connected", targetKeyId: ready.id });
      expect(summaryOf([rejected], broker, [], IP_NEEDED_POOL)).toMatchObject({ state: "failed", refusal: "key_rejected", targetKeyId: rejected.id });
      expect(summaryOf([pending], broker, [], IP_NEEDED_POOL)).toMatchObject({ state: "running" });
      expect(summaryOf([kiwoomDisabled, ready], undefined, [], IP_NEEDED_POOL)).toMatchObject({ state: "connected", targetKeyId: ready.id });
    }
  });
});

test("활성 대상에 키움 키가 있으면 풀 IP 등록 대기 시 ip_not_registered를 반환한다", () => {
  const kiwoomReady = key("kiwoom-1", { view: { type: "ready" } });
  expect(summaryOf([kiwoomReady], "kiwoom", [], IP_NEEDED_POOL)).toMatchObject({
    state: "failed",
    refusal: "ip_not_registered",
    retryKind: "reconnect",
    targetKeyId: null,
  });
  expect(summaryOf([kiwoomReady], undefined, [], IP_NEEDED_POOL)).toMatchObject({
    state: "failed",
    refusal: "ip_not_registered",
    retryKind: "reconnect",
    targetKeyId: null,
  });
});

test("토스 키가 ip_blocked면 retry 대상 키와 함께 ip_not_registered를 반환하고 키움 요약은 가리지 않는다", () => {
  withDesktopWindow(() => {
    const kiwoomReady = key("kiwoom-1", { view: { type: "ready" } });
    const tossIpBlocked = key("toss-1", { broker: "toss", view: { type: "blocked", reason: "ip_blocked", sinceMs: 1 } });
    expect(summaryOf([tossIpBlocked], "toss")).toMatchObject({
      state: "failed",
      stage: 1,
      refusal: "ip_not_registered",
      detail: "증권사가 이 PC의 IP를 거절했습니다.",
      retryKind: "retry",
      targetKeyId: "toss-1",
    });
    expect(summaryOf([kiwoomReady, tossIpBlocked], undefined)).toMatchObject({
      state: "failed",
      stage: 1,
      refusal: "ip_not_registered",
      retryKind: "retry",
      targetKeyId: "toss-1",
    });
    expect(summaryOf([kiwoomReady, tossIpBlocked], "kiwoom")).toMatchObject({
      state: "connected",
      targetKeyId: "kiwoom-1",
    });
  });
});
