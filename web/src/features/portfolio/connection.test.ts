import { expect, test } from "vitest";
import type { PresenceKey } from "../../stores/keyPresence";
import { connectionText, engineConnection, gatewayConnection, lostText, shownConnection } from "./connection";

const key = (over: Partial<PresenceKey>): PresenceKey => ({ id: "k", broker: "kiwoom", alias: "주", view: { type: "ready" }, owner: "owned", ownerDetail: null, account: "1111111100", disabled: false, ...over });

test("엔진 키 보기와 풀 상태가 연결 배지 문구로 옮겨진다", () => {
  const running = { type: "running" } as const;
  expect(engineConnection(key({}), running, "ready")).toBe("connected");
  expect(engineConnection(key({ view: { type: "issuing" } }), running, "ready")).toBe("reconnecting");
  expect(engineConnection(key({ view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } }), running, "ready")).toBe("reauth");
  expect(engineConnection(key({ view: { type: "blocked", reason: "token_lost", sinceMs: 1 } }), running, "ready")).toBe("reauth");
  expect(engineConnection(key({ view: { type: "blocked", reason: "in_use_elsewhere", sinceMs: 1 } }), running, "ready")).toBe("elsewhere");
  expect(engineConnection(key({}), { type: "ip_registration_needed", sinceMs: 1 }, "ready")).toBe("ip");
  expect(engineConnection(key({ disabled: true }), running, "ready")).toBe("off");
  expect(engineConnection(undefined, running, "ready")).toBe("lost");
  expect(engineConnection(key({}), null, "unavailable")).toBe("lost");
  expect(engineConnection(key({}), null, "starting")).toBe("reconnecting");
});

test("게이트웨이 길은 세션 사건이 링크 상태보다 앞선다", () => {
  expect(gatewayConnection("open", undefined)).toBe("connected");
  expect(gatewayConnection("backoff", undefined)).toBe("reconnecting");
  expect(gatewayConnection("closed", undefined)).toBe("lost");
  expect(gatewayConnection("open", "auth_blocked")).toBe("reauth");
  expect(gatewayConnection("open", "key_in_use_elsewhere")).toBe("elsewhere");
});

test("연결은 되어 있어도 마지막 받기가 실패했으면 끊김으로 보이고 문구에 값의 나이가 붙는다", () => {
  expect(shownConnection("connected", true)).toBe("lost");
  expect(shownConnection("reauth", true)).toBe("reauth");
  expect(connectionText("connected", 12)).toBe("연결됨");
  expect(connectionText("lost", 75)).toBe("연결 끊김 · 01:15 전 값");
  expect(lostText(null)).toBe("연결 끊김");
});
