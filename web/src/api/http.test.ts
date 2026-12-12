import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installAppApiSession } from "../session/apiSession";
import { useKiwoomStore } from "../stores/kiwoom";
import { useOutageStore } from "./outage/outageStore";
import { useKiwoomLinkStore } from "../stores/kiwoomLink";
import type { KiwoomLinkStatus } from "./generated/KiwoomLinkStatus";
import { serverNow, useServerClock } from "./serverClock";
import { resetSourceHealth } from "./outage/sourceHealth";
import { ApiRequestError, deleteJson, getJson, resetApiSession } from "./http";

beforeEach(() => installAppApiSession(async () => true));

afterEach(() => {
  resetApiSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useKiwoomStore.setState({ stopped: null, notice: null });
  useOutageStore.setState({ outage: null, recoveries: 0 });
  resetSourceHealth();
  useKiwoomLinkStore.setState({ status: null });
  useServerClock.setState({ serverTimeOrigin: null });
});

const reply = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

test("사람이 고쳐야 하는 실패는 어느 요청에서 오든 연결 상태에 원인과 조치를 남긴다", async () => {
  const message = "키움이 지정단말기 인증 실패([8050])로 거절했습니다. 지금 공인 IP를 키움 포털에 등록하세요";
  const resume = { reason: "auth_blocked", retryAt: null, manualActionRequired: true } as const;
  reply(502, { error: { code: "kiwoom_auth_failed", message, ...resume } });
  const shown = "등록되지 않은 위치에서 접속해 막혔습니다. 시스템 설정에서 접속 IP를 확인하세요";
  await expect(getJson("/api/symbols/005930")).rejects.toMatchObject({ code: "kiwoom_auth_failed", message: shown, serverMessage: message, ...resume });
  expect(useKiwoomStore.getState().stopped).toBe(shown);
});

test("다시 보낼 수 있는 오류는 연결 상태를 멈춤으로 바꾸지 않는다", async () => {
  reply(503, { error: { code: "kiwoom_unavailable", message: "잠시 뒤", reason: "rate_limited", retryAt: 1, manualActionRequired: false } });
  await expect(getJson("/api/bars")).rejects.toBeInstanceOf(ApiRequestError);
  expect(useKiwoomStore.getState().stopped).toBeNull();
});

test("키움 응답 시간 초과는 상태 줄에 안내를 남기고, 다음 성공에서 지운다", async () => {
  const message = "키움 응답이 15초 안에 오지 않았습니다(ka10095, 응답 대기 단계)";
  reply(503, { error: { code: "kiwoom_unavailable", message, reason: "kiwoom_timeout", retryAt: 1, manualActionRequired: false } });
  await expect(getJson("/api/quotes?symbols=005930")).rejects.toBeInstanceOf(ApiRequestError);
  expect(useKiwoomStore.getState().notice).toBe("응답이 늦어지고 있습니다. 잠시 뒤 다시 시도하세요");
  reply(200, []);
  await getJson("/api/quotes?symbols=005930");
  expect(useKiwoomStore.getState().notice).toBeNull();
});

test("오류 본문의 사유, 다시 보낼 시각, 사람 조치 여부를 그대로 읽는다", async () => {
  reply(503, { error: { code: "kiwoom_unavailable", message: "m", reason: "rate_limited", retryAt: 1_794_182_430, manualActionRequired: false } });
  const e = await getJson("/api/quotes?symbols=005930").catch((x: unknown) => x);
  expect(e).toMatchObject({ code: "kiwoom_unavailable", reason: "rate_limited", retryAt: 1_794_182_430, manualActionRequired: false });
});

test("연결 전 조회의 사유 not_connected를 그대로 읽는다", async () => {
  reply(503, { error: { code: "kiwoom_unavailable", message: "키움에 연결하지 않았습니다", reason: "not_connected", retryAt: null, manualActionRequired: false } });
  const e = await getJson("/api/bars").catch((x: unknown) => x);
  expect(e).toMatchObject({ code: "kiwoom_unavailable", reason: "not_connected", retryAt: null, manualActionRequired: false });
});

const sentAt = Date.parse("2026-11-11T10:42:00+09:00");
const serverNowSeen = () => serverNow(useServerClock.getState().serverTimeOrigin);
const dated = (date: number, status = 200, body: unknown = {}) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { Date: new Date(date).toUTCString() } })));

test("응답의 Date 헤더로 브라우저 시계가 앞서든 뒤처지든 서버의 지금을 안다", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  for (const browserAheadMs of [60_000, -60_000]) {
    useServerClock.setState({ serverTimeOrigin: null });
    vi.setSystemTime(sentAt + browserAheadMs);
    dated(sentAt);
    await getJson("/api/screener/status");
    expect(serverNowSeen()).toBe(sentAt);
  }
  useServerClock.setState({ serverTimeOrigin: null });
  dated(sentAt, 503, { error: { code: "kiwoom_unavailable", message: "m", reason: "rate_limited", retryAt: 1, manualActionRequired: false } });
  await expect(getJson("/api/screener/status")).rejects.toBeInstanceOf(ApiRequestError);
  expect(serverNowSeen()).toBe(sentAt);
});

test("늦게 온 옛 응답은 서버의 지금을 뒤로 돌리지 않고, 서버의 지금은 흐른 시간만큼 나아간다", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  dated(sentAt);
  await getJson("/api/screener/status");
  vi.advanceTimersByTime(30_000);
  dated(sentAt - 20_000);
  await getJson("/api/bars");
  expect(serverNowSeen()).toBe(sentAt + 30_000);
  dated(sentAt + 31_000);
  await getJson("/api/symbols?q=a");
  expect(serverNowSeen()).toBe(sentAt + 31_000);
});

test("브라우저 벽시계를 바꿔도 서버의 지금은 그대로 흐른다", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  vi.setSystemTime(sentAt);
  dated(sentAt);
  await getJson("/api/screener/status");
  vi.setSystemTime(sentAt - 3_600_000);
  vi.advanceTimersByTime(1_000);
  expect(serverNowSeen()).toBe(sentAt + 1_000);
  vi.setSystemTime(sentAt + 3_600_000);
  expect(serverNowSeen()).toBe(sentAt + 1_000);
});

test("Date 헤더가 없는 응답은 서버의 지금을 바꾸지 않고, 표본이 하나도 없으면 브라우저 시계를 쓴다", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  vi.setSystemTime(sentAt);
  reply(200, {});
  await getJson("/api/screener/status");
  expect(serverNowSeen()).toBe(sentAt);
  dated(sentAt - 60_000);
  await getJson("/api/screener/status");
  reply(200, {});
  await getJson("/api/screener/status");
  expect(serverNowSeen()).toBe(sentAt - 60_000);
});

test("사유 unsupported는 모의투자에서만 모의 문구로 바꾼다", async () => {
  const body = { error: { code: "bad_request", message: "키움이 지원하지 않는 요청입니다", reason: "unsupported", retryAt: null, manualActionRequired: false } };
  reply(400, body);
  await expect(getJson("/api/x")).rejects.toMatchObject({ message: "키움이 지원하지 않는 요청입니다" });
  useKiwoomLinkStore.setState({ status: { environment: "real" } as KiwoomLinkStatus });
  await expect(getJson("/api/x")).rejects.toMatchObject({ message: "키움이 지원하지 않는 요청입니다" });
  useKiwoomLinkStore.setState({ status: { environment: "mock" } as KiwoomLinkStatus });
  await expect(getJson("/api/x")).rejects.toMatchObject({ code: "bad_request", reason: "unsupported", message: "모의투자에서 지원하지 않는 기능입니다" });
});

test("deleteJson은 JSON Content-Type과 전달한 헤더·옵션을 함께 보낸다", async () => {
  const send = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  const controller = new AbortController();

  await deleteJson("/api/layouts/L1");
  await deleteJson("/api/drawings/D1", { keepalive: true, signal: controller.signal, headers: { "X-Custom": "1" } });

  expect(send).toHaveBeenNthCalledWith(1, "/api/layouts/L1", {
    method: "DELETE",
    signal: undefined,
    keepalive: undefined,
    headers: { Accept: "application/json", "Content-Type": "application/json" },
  });
  expect(send).toHaveBeenNthCalledWith(2, "/api/drawings/D1", {
    method: "DELETE",
    signal: controller.signal,
    keepalive: true,
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Custom": "1" },
  });
});

test("JSON이 아닌 429·503 응답도 일시 오류 코드와 사유를 보존한다", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("too many", { status: 429 })));
  await expect(getJson("/api/quotes/fresh-walls")).rejects.toMatchObject({ code: "internal", reason: "rate_limited" });

  vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
  await expect(getJson("/api/quotes/fresh-walls")).rejects.toMatchObject({ code: "collector_unavailable" });
});

test("모르는 사유는 키움 조회 실패에서만 kiwoom_error로 읽고 다른 코드에서는 비운다", async () => {
  reply(503, { error: { code: "kiwoom_unavailable", message: "m", reason: "reason_from_the_future", retryAt: 5, manualActionRequired: false } });
  await expect(getJson("/api/bars")).rejects.toMatchObject({ code: "kiwoom_unavailable", reason: "kiwoom_error", retryAt: 5 });
  reply(400, { error: { code: "bad_request", message: "m", reason: "reason_from_the_future", retryAt: null, manualActionRequired: false } });
  await expect(getJson("/api/x")).rejects.toMatchObject({ code: "bad_request", reason: null });
});

test("점검 응답은 점검 시작 시각과 다음 확인 시각을 점검 상태에 남기고, 다시 받은 같은 사유로는 시작 시각을 바꾸지 않는다", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  vi.setSystemTime(sentAt);
  const body = (retryAt: number) => ({ error: { code: "kiwoom_unavailable", message: "m", reason: "upstream_maintenance", retryAt, manualActionRequired: false } });
  reply(503, body(sentAt / 1000 + 30));
  await expect(getJson("/api/bars")).rejects.toMatchObject({ reason: "upstream_maintenance" });
  expect(useOutageStore.getState().outage).toEqual({ since: sentAt / 1000, reportedAt: sentAt / 1000, retryAt: sentAt / 1000 + 30, saved: false, dismissed: false });
  vi.setSystemTime(sentAt + 40_000);
  reply(503, body(sentAt / 1000 + 100));
  await expect(getJson("/api/bars")).rejects.toMatchObject({ reason: "upstream_maintenance" });
  expect(useOutageStore.getState().outage).toEqual({ since: sentAt / 1000, reportedAt: sentAt / 1000 + 40, retryAt: sentAt / 1000 + 100, saved: false, dismissed: false });
});

const VENDOR_TEXT = "키움 한투 점검 장애 ka10095 [8050] return_msg=RC4003";
const SHOWN_FORBIDDEN = /키움|한투|ka\d{5}|\[\d+\]|RC\d+|점검|장애|return_msg/;

test("증권사에서 온 실패는 어느 사유·코드로 와도 화면에 쓰는 message에 서버 문장과 증권사 코드가 없다", async () => {
  const reasons = ["kiwoom_unreachable", "kiwoom_timeout", "kiwoom_error", "token_invalid", "auth_blocked", "auth_indeterminate", "issue_interval", "token_file", "business_rejected", "upstream_maintenance", "unknown_failure", null] as const;
  for (const code of ["kiwoom_unavailable", "kiwoom_auth_failed"] as const) {
    for (const reason of reasons) {
      for (const manualActionRequired of [false, true]) {
        reply(503, { error: { code, message: VENDOR_TEXT, reason, retryAt: null, manualActionRequired } });
        const error = (await getJson("/api/quotes?symbols=005930").catch((x: unknown) => x)) as ApiRequestError;
        expect(error.message, `${code}/${reason}/${manualActionRequired}`).not.toMatch(SHOWN_FORBIDDEN);
        expect(error.serverMessage).toBe(VENDOR_TEXT);
      }
    }
  }
  expect(useKiwoomStore.getState().stopped ?? "").not.toMatch(SHOWN_FORBIDDEN);
});

test("증권사와 무관한 실패의 서버 문장은 그대로 둔다", async () => {
  reply(400, { error: { code: "bad_request", message: "계좌번호 끝자리가 맞지 않습니다", reason: null, retryAt: null, manualActionRequired: false } });
  await expect(getJson("/api/trading/orders")).rejects.toMatchObject({ message: "계좌번호 끝자리가 맞지 않습니다", serverMessage: null });
});

test("우리 서버가 거는 호출 한도(rate_limited)의 안내 문장은 증권사 코드로 와도 그대로 둔다", async () => {
  reply(429, { error: { code: "kiwoom_unavailable", message: "백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요", reason: "rate_limited", retryAt: 1, manualActionRequired: false } });
  await expect(getJson("/api/backtest/run")).rejects.toMatchObject({ message: "백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요", serverMessage: null });
});

test("증권사 자체 한도 응답이 rate_limited로 와도 증권사 표지가 있으면 원문을 가리고 중립 문구를 쓴다", async () => {
  reply(429, { error: { code: "kiwoom_unavailable", message: "키움이 요청이 너무 잦다고 답했습니다(ka10095, HTTP 429)", reason: "rate_limited", retryAt: 1, manualActionRequired: false } });
  const error = (await getJson("/api/quotes?symbols=005930").catch((x: unknown) => x)) as ApiRequestError;
  expect(error.message).toBe("공용 조회가 몰렸습니다. 잠시 뒤 다시 시도하세요");
  expect(error.message).not.toMatch(SHOWN_FORBIDDEN);
  expect(error.serverMessage).toContain("ka10095");
});

test("계정 한도(account_read_limit)는 서버 문장 대신 모든 창에서 같은 중립 문구가 된다", async () => {
  reply(429, { error: { code: "kiwoom_unavailable", message: "이 계정의 조회 몫을 다 썼습니다", reason: "account_read_limit", retryAt: 1, manualActionRequired: false } });
  const first = (await getJson("/api/quotes?symbols=005930").catch((x: unknown) => x)) as ApiRequestError;
  reply(429, { error: { code: "internal", message: "다른 문장", reason: "account_read_limit", retryAt: 2, manualActionRequired: false } });
  const second = (await getJson("/api/symbols/005930/order-book").catch((x: unknown) => x)) as ApiRequestError;
  expect(first).toMatchObject({ reason: "account_read_limit", retryAt: 1 });
  expect(first.message).toBe("요청이 잠시 많아 곧 다시 불러옵니다. 바로 받으려면 다시 시도하세요");
  expect(second.message).toBe(first.message);
  expect(first.message).not.toContain("공용");
  expect(first.message).not.toMatch(SHOWN_FORBIDDEN);
});

const REJECTIONS: readonly (readonly [string, string])[] = [
  ["키움이 이 조회를 거절했습니다(kt00010, HTTP 200, return_code 20, 상세 [2000](571489)): 장이 열리지 않는 날입니다", "장이 열리지 않는 날입니다"],
  ["키움이 이 조회를 거절했습니다(kt10000, return_code 20). 매도할 잔고가 부족합니다(보유하지 않은 종목)", "매도할 잔고가 부족합니다"],
  ["키움이 주문을 거절했습니다(kt10000, [508975]). 주문 가격이 가격 범위를 벗어났습니다", "가격 제한폭을 벗어난 주문입니다"],
  ["키움 거절 [RC4003] 호가단위 오류", "호가 단위에 맞지 않는 가격입니다"],
  ["키움 거절 [RC4004] 주문수량 단위 오류 (주문 단위 100)", "주문 수량 단위가 맞지 않습니다"],
  ["키움 거절 [RC4010] 거래정지 종목입니다", "거래가 정지된 종목입니다"],
  ["키움 거절 [RC4003] 주문가능금액이 부족합니다", "주문 가능 금액이 부족합니다"],
  ["키움 거절 [RC4003] 증거금이 부족합니다", "주문 가능 금액이 부족합니다"],
  ["키움 거절 [RC4005] 주문가능수량 초과", "주문 가능 수량을 넘었습니다"],
  ["키움 거절 [RC4006] 매도가능수량 초과", "매도 가능 수량을 넘었습니다"],
  ["키움 거절 [RC4007] 잔고부족", "잔고가 부족합니다"],
  ["키움이 이 조회를 거절했습니다(kt00018, return_code 20). 신용계좌 전용 조회입니다", "신용계좌 전용 조회입니다"],
  ["키움이 이 조회를 거절했습니다(kt00018, return_code 20). 거래소 구분이 올바르지 않습니다", "거래소 구분이 올바르지 않습니다"],
];

test("주문 거절은 알려진 사유를 앱 문구로 보이고, 모르는 사유만 중립 문구를 쓰며 원문은 serverMessage에만 둔다", async () => {
  for (const [message, shown] of REJECTIONS) {
    reply(503, { error: { code: "kiwoom_unavailable", message, reason: "business_rejected", retryAt: null, manualActionRequired: false } });
    const error = (await getJson("/api/trading/buyable").catch((x: unknown) => x)) as ApiRequestError;
    expect(error.message).toBe(shown);
    expect(error.message).not.toMatch(SHOWN_FORBIDDEN);
    expect(error.serverMessage).toBe(message);
  }
  reply(503, { error: { code: "kiwoom_unavailable", message: "키움이 이 조회를 거절했습니다(kt00010, return_code 20)", reason: "business_rejected", retryAt: null, manualActionRequired: false } });
  const unknown = (await getJson("/api/trading/buyable").catch((x: unknown) => x)) as ApiRequestError;
  expect(unknown.message).toBe("요청이 받아들여지지 않았습니다. 입력을 확인하세요");
});

test("응답 머리글이 복구 중을 알리면 복구 신호를 한 번 낸다", async () => {
  const answer = (health: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200, headers: { "x-tikk-source-health": health } })));
  answer("primary=outage");
  await getJson("/api/quotes?symbols=005930");
  expect(useOutageStore.getState().recoveries).toBe(0);
  answer("primary=recovering");
  await getJson("/api/quotes?symbols=005930");
  await getJson("/api/quotes?symbols=005930");
  expect(useOutageStore.getState().recoveries).toBe(1);
});
