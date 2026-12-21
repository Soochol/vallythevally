import { expect, test } from "vitest";
import type { PresenceKey } from "../stores/keyPresence";
import { directConnectSummary } from "./vaultDriver";
import { problemOfKey } from "../features/direct-feed/brokerRows";
import { conditionOfKey, type KeyCondition } from "./keyStates";

const key = (overrides: Partial<PresenceKey>): PresenceKey => ({
  id: "k",
  broker: "kiwoom",
  alias: "k",
  view: null,
  owner: "owned",
  ownerDetail: null,
  account: null,
  disabled: false,
  ...overrides,
});

const blocked = (reason: "token_rejected" | "token_lost" | "in_use_elsewhere" | "ip_blocked") => ({ type: "blocked" as const, reason, sinceMs: 1 });

const CASES: readonly (readonly [Partial<PresenceKey>, KeyCondition, string | null, string])[] = [
  [{ disabled: true, owner: "elsewhere", view: blocked("token_rejected") }, "off", "쓰지 않음", "idle"],
  [{ disabled: true, view: blocked("ip_blocked") }, "off", "쓰지 않음", "idle"],
  [{ owner: "taken_over", view: blocked("token_rejected") }, "elsewhere", "다른 곳에서 쓰는 중", "key_in_use"],
  [{ view: blocked("in_use_elsewhere") }, "elsewhere", "다른 곳에서 쓰는 중", "key_in_use"],
  [{ view: blocked("ip_blocked") }, "ip_blocked", "IP 등록 필요", "ip_not_registered"],
  [{ view: blocked("token_rejected") }, "rejected", "키 확인 필요", "key_rejected"],
  [{ view: blocked("token_lost") }, "lost", "다시 연결 필요", "broker_unavailable"],
  [{ view: { type: "ready" } }, "active", null, "connected"],
  [{ owner: "pending", view: { type: "ready" } }, "issuing", "연결 중", "running"],
];

test.each(CASES)("설정 목록과 마법사가 같은 키를 같은 상태로 본다: %j", (overrides, condition, text, summarized) => {
  const subject = key(overrides);
  const summary = directConnectSummary({ engine: "ready", pool: { type: "running" }, keys: [subject] }, true);
  expect(conditionOfKey(subject)).toBe(condition);
  expect(problemOfKey(subject, null)?.text ?? null).toBe(text);
  expect(summary.refusal ?? summary.state).toBe(summarized);
});
