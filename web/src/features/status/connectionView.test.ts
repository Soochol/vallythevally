import { describe, expect, test } from "vitest";
import type { ConnectionStatus } from "../../api/generated/ConnectionStatus";
import type { Connection } from "../../api/connection";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { connectionView, OFFLINE_TEXT, RECOVERY_SHOW_MS, recoveredText, SERVER_DOWN_RED_AFTER_SECONDS, WORSENED_PULSE_COUNT, worsenedPulseCount } from "./connectionView";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const MON_1000 = kst("2026-11-09T10:00:00");
const open = (status: Partial<ConnectionStatus>): Connection => ({
  socket: "open",
  status: { realtime: "live", since: kst("2026-11-09T14:02:00"), backfilling: false, ...status },
});

test.each<[string, Connection, number, Omit<ReturnType<typeof connectionView>, "action" | "pulse" | "recovered">]>([
  ["연결 중", { socket: "connecting" }, MON_1000, { tone: "amber", text: "서버에 다시 연결하는 중", brief: "서버 재연결" }],
  ["끊김", { socket: "closed" }, MON_1000, { tone: "amber", text: "서버에 다시 연결하는 중", brief: "서버 재연결" }],
  ["live, 장중", open({}), MON_1000, { tone: "mint", text: "실시간 연결됨", brief: "실시간" }],
  ["live, 08:00 정각은 장중", open({}), kst("2026-11-09T08:00:00"), { tone: "mint", text: "실시간 연결됨", brief: "실시간" }],
  ["live, 20:00은 장 마감", open({}), kst("2026-11-09T20:00:00"), { tone: "mint", text: "장 마감: 체결 없음", brief: "체결 없음" }],
  ["live, 07:59는 장 마감", open({}), kst("2026-11-09T07:59:00"), { tone: "mint", text: "장 마감: 체결 없음", brief: "체결 없음" }],
  ["live, 토요일", open({}), kst("2026-11-07T10:00:00"), { tone: "mint", text: "휴장: 체결 없음", brief: "체결 없음" }],
  ["live, 일요일", open({}), kst("2026-11-08T10:00:00"), { tone: "mint", text: "휴장: 체결 없음", brief: "체결 없음" }],
  ["live, 평일 공휴일(WS)", open({ marketClosedToday: true }), MON_1000, { tone: "mint", text: "휴장: 체결 없음", brief: "체결 없음" }],
  ["live, 주말 open override(WS)", open({ marketClosedToday: false }), kst("2026-11-07T10:00:00"), { tone: "mint", text: "실시간 연결됨", brief: "실시간" }],
  ["live, 주말 open override 장 마감 뒤", open({ marketClosedToday: false }), kst("2026-11-07T20:05:00"), { tone: "mint", text: "장 마감: 체결 없음", brief: "체결 없음" }],
  [
    "reconnecting은 since를 보인다",
    open({ realtime: "reconnecting" }),
    MON_1000,
    { tone: "amber", text: "시세에 다시 연결하는 중 (14:02부터)", brief: "재연결 중" },
  ],
  ["backfilling", open({ backfilling: true }), MON_1000, { tone: "amber", text: "끊긴 구간 메우는 중", brief: "끊김 메움 중" }],
  [
    "reconnecting이 backfilling보다 먼저",
    open({ realtime: "reconnecting", backfilling: true }),
    MON_1000,
    { tone: "amber", text: "시세에 다시 연결하는 중 (14:02부터)", brief: "재연결 중" },
  ],
  ["연결 안 함은 회색", open({ realtime: "notConnected" }), MON_1000, { tone: "gray", text: "시세에 연결하지 않았습니다", brief: "연결 전" }],
])("%s", (_name, c, now, expected) => {
  const { notice: _notice, ...view } = connectionView(c, now);
  expect(view).toEqual({ ...expected, action: null, pulse: null, recovered: false });
});

test("실시간이 멈추면 서버를 다시 켜지 않고 다시 연결하는 단추를 준다", () => {
  expect(connectionView(open({ realtime: "halted", backfilling: true }), MON_1000)).toEqual({
    pulse: null,
    recovered: false,
    tone: "red",
    
    text: "실시간 멈춤: 실시간 다시 연결을 누르세요",
    brief: "실시간 멈춤",
    action: { kind: "restart", label: "실시간 다시 연결", enabled: true },
  });
});

const link = (patch: Partial<KiwoomLinkStatus>): KiwoomLinkStatus => ({
  environment: "real", keySource: "file", appKeyTail: "1234", credentialId: null, state: "connected", problem: null, message: "서버 문장", retryAt: null, needsAcknowledgement: false,
  step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, registeredIp: null, atStart: "connects", ...patch,
});

test.each<[string, Partial<KiwoomLinkStatus>, Omit<ReturnType<typeof connectionView>, "action" | "pulse" | "recovered">]>([
  ["키 없음", { state: "noKey" }, { tone: "gray", text: "시세 키가 없습니다: 시스템 설정에서 넣으세요", brief: "키 없음" }],
  ["연결 안 함, 시작 때 연결", { state: "disconnected", atStart: "connects" }, { tone: "gray", text: "키는 저장됨 · 연결하지 않았습니다", brief: "연결 전" }],
  ["연결 안 함, 끊어 둠", { state: "disconnected", atStart: "keptDisconnected" }, { tone: "gray", text: "연결을 끊어 두었습니다", brief: "연결 전" }],
  ["연결 중", { state: "connecting" }, { tone: "amber", text: "시세에 연결하는 중", brief: "연결 중" }],
  ["연결 중, 단계 이름", { state: "connecting", step: "token" }, { tone: "amber", text: "시세에 연결하는 중 · 토큰", brief: "연결 중" }],
  ["연결 중, 대기 단계", { state: "connecting", step: "issueInterval", retryAt: MON_1000 + 432 }, { tone: "amber", text: "발급 간격 대기 · 7:12 뒤 저절로 연결", brief: "발급 대기" }],
  ["발급 간격 대기", { state: "failed", problem: "issueIntervalWait" }, { tone: "amber", text: "토큰 발급 간격을 기다리는 중", brief: "발급 대기" }],
  ["인증 불확실", { state: "failed", problem: "authUncertain" }, { tone: "amber", text: "인증을 확신할 수 없습니다: 시스템 설정에서 확인하세요", brief: "인증 확인 필요" }],
  ["네트워크 오류", { state: "failed", problem: "network" }, { tone: "amber", text: "시세 연결에 닿지 못했습니다: 네트워크를 확인하세요", brief: "끊김" }],
  ["인증 차단", { state: "failed", problem: "authBlocked8050" }, { tone: "red", text: "시세 인증 차단: 시스템 설정에서 확인하세요", brief: "인증 차단" }],
  ["키 확인 필요", { state: "failed", problem: "keyNeedsCheck" }, { tone: "red", text: "키 확인 필요: 시스템 설정에서 확인하세요", brief: "키 확인 필요" }],
  ["토큰 파일 사용 불가", { state: "failed", problem: "tokenFileUnusable" }, { tone: "red", text: "토큰 파일을 쓸 수 없습니다: 시스템 설정에서 확인하세요", brief: "토큰 파일 오류" }],
  ["경로 멈춤", { state: "failed", problem: "pathStopped" }, { tone: "red", text: "실시간 멈춤: 서버를 다시 켜야 합니다", brief: "실시간 멈춤" }],
  ["사유 없는 실패는 서버 문장 없이 중립 문구", { state: "failed", problem: null }, { tone: "red", text: "시세에 연결하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요", brief: "연결 실패" }],
  ["연결됨은 실시간 문장 그대로", { state: "connected" }, { tone: "mint", text: "실시간 연결됨", brief: "실시간" }],
])("연결 상태 저장소: %s", (_name, patch, expected) => {
  expect(connectionView(open({}), MON_1000, link(patch))).toMatchObject(expected);
});

test("연결 상태가 연결됨이면 재연결·끊긴 구간 문장을 그대로 쓴다", () => {
  expect(connectionView(open({ backfilling: true }), MON_1000, link({ state: "connected" }))).toMatchObject({ tone: "amber", text: "끊긴 구간 메우는 중" });
});

test("서버 소켓이 닫혔으면 연결 상태보다 서버 재연결 문장이 먼저다", () => {
  expect(connectionView({ socket: "closed" }, MON_1000, link({ state: "noKey" })).text).toBe("서버에 다시 연결하는 중");
});

const actionOf = (patch: Partial<KiwoomLinkStatus>) => connectionView(open({}), MON_1000, link(patch)).action;

describe("상태 줄의 바로 연결 단추", () => {
  test.each<[string, Partial<KiwoomLinkStatus>]>([
    ["시작 때 연결", { state: "disconnected", atStart: "connects" }],
    ["끊어 둠", { state: "disconnected", atStart: "keptDisconnected" }],
  ])("연결 안 함(%s)은 연결 단추가 있다", (_name, patch) => {
    expect(actionOf(patch)).toEqual({ kind: "connect", label: "연결", enabled: true });
  });

  test("네트워크 실패는 간격이 지났으면 다시 시도, 안 지났으면 꺼진 남은 시간 단추다", () => {
    expect(actionOf({ state: "failed", problem: "network", retryAt: null })).toEqual({ kind: "retry", label: "다시 시도", enabled: true });
    expect(actionOf({ state: "failed", problem: "network", retryAt: MON_1000 - 1 })).toEqual({ kind: "retry", label: "다시 시도", enabled: true });
    expect(actionOf({ state: "failed", problem: "network", retryAt: MON_1000 + 65 })).toEqual({ kind: "retry", label: "1:05 뒤 다시 시도", enabled: false });
  });

  test.each<[string, Partial<KiwoomLinkStatus>]>([
    ["키 없음", { state: "noKey" }],
    ["연결 중", { state: "connecting", step: "token" }],
    ["대기 단계", { state: "connecting", step: "issueInterval", retryAt: MON_1000 + 60 }],
    ["8050", { state: "failed", problem: "authBlocked8050" }],
    ["확인이 필요한 네트워크 실패", { state: "failed", problem: "network", needsAcknowledgement: true }],
    ["키 확인 필요", { state: "failed", problem: "keyNeedsCheck" }],
    ["토큰 파일 사용 불가", { state: "failed", problem: "tokenFileUnusable" }],
    ["키 파일 사용 불가", { state: "failed", problem: "keyFileUnusable" }],
    ["연결됨", { state: "connected" }],
  ])("%s에는 단추가 없다", (_name, patch) => {
    expect(actionOf(patch)).toBeNull();
  });

  test("대기 단계의 남은 시간은 서버 시각을 따라 줄고 0이면 곧 연결한다고 말한다", () => {
    const waiting = link({ state: "connecting", step: "issueInterval", retryAt: MON_1000 + 600 });
    expect(connectionView(open({}), MON_1000 + 1, waiting).text).toBe("발급 간격 대기 · 9:59 뒤 저절로 연결");
    expect(connectionView(open({}), MON_1000 + 600, waiting).text).toBe("발급 간격 대기 · 곧 저절로 연결");
  });
});

describe("서버 끊김은 경고색이고 오래가면 위험색이다", () => {
  test("10초 전까지는 amber, 10초부터는 red이고 문장은 같다", () => {
    const closed = { socket: "closed" } as const;
    const calm = (serverDownSeconds: number) => connectionView(closed, MON_1000, null, { offline: false, serverDownSeconds });
    expect(calm(0)).toMatchObject({ tone: "amber", text: "서버에 다시 연결하는 중" });
    expect(calm(SERVER_DOWN_RED_AFTER_SECONDS - 1).tone).toBe("amber");
    expect(calm(SERVER_DOWN_RED_AFTER_SECONDS)).toMatchObject({ tone: "red", text: "서버에 다시 연결하는 중" });
  });

  test("브라우저가 오프라인이면 소켓 상태와 상관없이 즉시 red 인터넷 연결 없음이다", () => {
    expect(connectionView(open({}), MON_1000, null, { offline: true, serverDownSeconds: 0 })).toMatchObject({ tone: "red", text: OFFLINE_TEXT, action: null });
    expect(connectionView({ socket: "closed" }, MON_1000, null, { offline: true, serverDownSeconds: 0 }).text).toBe(OFFLINE_TEXT);
  });
});

describe("악화 순간 맥동", () => {
  test("정상에서 경고·위험으로, 경고에서 위험으로 나빠질 때만 3회다", () => {
    expect(worsenedPulseCount("mint", "amber")).toBe(WORSENED_PULSE_COUNT);
    expect(worsenedPulseCount("mint", "red")).toBe(WORSENED_PULSE_COUNT);
    expect(worsenedPulseCount("amber", "red")).toBe(WORSENED_PULSE_COUNT);
    expect(worsenedPulseCount("amber", "mint")).toBe(0);
    expect(worsenedPulseCount("red", "amber")).toBe(0);
    expect(worsenedPulseCount("gray", "amber")).toBe(0);
    expect(worsenedPulseCount("mint", "gray")).toBe(0);
    expect(worsenedPulseCount("mint", "mint")).toBe(0);
  });
});

describe("복구 확인", () => {
  test("끊김 시간을 초와 분으로 말하고 4초 보인다", () => {
    expect(recoveredText(12)).toBe("다시 연결됨 · 12초 끊김 메움");
    expect(recoveredText(0.2)).toBe("다시 연결됨 · 1초 끊김 메움");
    expect(recoveredText(125)).toBe("다시 연결됨 · 2분 끊김 메움");
    expect(recoveredText(59.4)).toBe("다시 연결됨 · 59초 끊김 메움");
    expect(recoveredText(59.6)).toBe("다시 연결됨 · 1분 끊김 메움");
    expect(recoveredText(59.99)).toBe("다시 연결됨 · 1분 끊김 메움");
    expect(RECOVERY_SHOW_MS).toBe(4000);
  });
});
