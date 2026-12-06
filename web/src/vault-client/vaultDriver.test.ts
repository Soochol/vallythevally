import { expect, test } from "vitest";
import type { PresenceKey } from "../stores/keyPresence";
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

const summaryOf = (keys: readonly PresenceKey[], broker?: "kiwoom" | "kis") => directConnectSummary({ engine: "ready", pool: { type: "running" }, keys }, true, broker);

test("한투 키만 있으면 브로커를 넘기지 않아도 저장됨으로 끝난다", () => {
  const summary = summaryOf([key("kis-1", { broker: "kis", view: { type: "unsupported" } })]);
  expect(summary).toMatchObject({ state: "connected", statusText: "저장됨 · 데스크톱 앱에서 주문" });
});

test("키움 키가 모두 비활성이면 연결 확인 중에 머물지 않는다", () => {
  const summary = summaryOf([key("kiwoom-1", { disabled: true, view: { type: "disabled" } })]);
  expect(summary).toMatchObject({ state: "idle", statusText: "사용 중지됨" });
  expect(summaryOf([key("kiwoom-1", { disabled: true }), key("kis-1", { broker: "kis" })]).statusText).toBe("저장됨 · 데스크톱 앱에서 주문");
});

test("정해진 증권사의 키가 모두 비활성이어도 확인 중에 머물지 않는다", () => {
  expect(summaryOf([key("kiwoom-1", { disabled: true })], "kiwoom")).toMatchObject({ state: "idle", statusText: "사용 중지됨" });
});

test("정상 키 뒤에 추가한 거절된 키의 오류를 연결됨이 가리지 않는다", () => {
  const ready = key("good", { view: { type: "ready" } });
  const typo = key("typo", { view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } });
  expect(summaryOf([ready, typo])).toMatchObject({ state: "failed", refusal: "key_rejected", targetKeyId: "typo", retryKind: "retry" });
  const lost = key("lost", { view: { type: "blocked", reason: "token_lost", sinceMs: 1 } });
  expect(summaryOf([ready, lost])).toMatchObject({ state: "failed", refusal: "broker_unavailable", targetKeyId: "lost" });
});

test("정상 키만 있으면 연결됨이고, 아직 보이지 않은 키는 확인 중이다", () => {
  expect(summaryOf([key("good", { view: { type: "ready" } })])).toMatchObject({ state: "connected", statusText: "연결됨", targetKeyId: "good" });
  expect(summaryOf([key("pending")])).toMatchObject({ state: "running", statusText: "연결 확인 중" });
  expect(summaryOf([])).toMatchObject({ state: "running", statusText: "연결 확인 중" });
});
