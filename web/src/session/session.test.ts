import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../api/http";
import { useServerClock } from "../api/serverClock";
import { useAccountStore } from "../stores/account";
import { useServerModeStore } from "../api/serverMode";
import { isOperator, linkStartPath, loginStartPath, parseRoles, parseSessionView, readSession, SESSION_PATH, statusOfSession, useLinkedProvidersStore, useSessionCapabilitiesStore, useSessionProfileStore } from "./session";

const reply = (status: number, body: unknown = null) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState({ status: null });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
  useSessionProfileStore.setState({ nickname: null, chosenNickname: null, email: null });
  useServerClock.setState({ serverTimeOrigin: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("세션 응답을 계정 상태로 바꾼다", () => {
  test("provider와 만든 시각이 있으면 로그인한 상태다", () => {
    expect(statusOfSession({ provider: "naver", createdAt: 1_762_650_000 })).toMatchObject({ state: "signed_in", provider: "naver", signedInAt: 1_762_650_000 });
    expect(statusOfSession({ provider: "email", createdAt: 1_762_650_000 })).toMatchObject({ state: "signed_in", provider: "email" });
  });

  test("모르는 provider나 빠진 값은 받지 않는다", () => {
    expect(statusOfSession({ provider: "kakao", createdAt: 1 })).toBeNull();
    expect(statusOfSession({ provider: "google" })).toBeNull();
    expect(statusOfSession(null)).toBeNull();
  });
});

describe("로그인 상태 읽기", () => {
  test("200이면 로그인한 상태", async () => {
    expect((await readSession(reply(200, { provider: "google", createdAt: 5 }))).state).toBe("signed_in");
  });

  test("401이면 로그아웃 상태로 보고 던지지 않는다", async () => {
    expect(await readSession(reply(401, { error: { code: "signed_out", message: "x" } }))).toEqual({ state: "signed_out" });
  });

  test("그 밖의 실패와 이상한 본문은 던진다", async () => {
    await expect(readSession(reply(503))).rejects.toBeInstanceOf(ApiRequestError);
    await expect(readSession(reply(200, { provider: "x" }))).rejects.toBeInstanceOf(ApiRequestError);
  });

  test("429 응답은 rate_limited 사유와 중립 문구로 던진다", async () => {
    await expect(readSession(reply(429, { code: "rate_limited", message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요." }))).rejects.toMatchObject({
      reason: "rate_limited",
      serverCode: "rate_limited",
      message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.",
    });
    await expect(readSession((async () => new Response("busy", { status: 429 })) as unknown as typeof fetch)).rejects.toMatchObject({
      reason: "rate_limited",
      message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.",
    });
  });

  test("429 응답은 retryAt과 Date 헤더를 보존하고 스스로 재시도하지 않는다", async () => {
    const serverMs = Date.parse("2026-11-09T10:00:00Z");
    const retryAt = serverMs / 1000 + 2;
    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ code: "rate_limited", message: "요청이 너무 잦습니다", retryAt }), {
        status: 429,
        headers: { Date: new Date(serverMs).toUTCString() },
      }),
    );
    await expect(readSession(fetcher as unknown as typeof fetch)).rejects.toMatchObject({
      reason: "rate_limited",
      retryAt,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(useServerClock.getState().serverTimeOrigin).not.toBeNull();
  });

  test("네트워크 오류는 ApiRequestError(network)로 감싸고 중단 시에는 원래 오류를 넘긴다", async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | null | undefined;
    const failing = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      receivedSignal = init?.signal;
      throw new TypeError("failed to fetch");
    });
    await expect(readSession(failing as unknown as typeof fetch, controller.signal)).rejects.toMatchObject({
      code: "network",
      message: "서버에 연결하지 못했습니다",
    });
    expect(receivedSignal).toBe(controller.signal);

    const abortError = new DOMException("Aborted", "AbortError");
    controller.abort(abortError);
    await expect(readSession(vi.fn(async () => { throw abortError; }) as unknown as typeof fetch, controller.signal)).rejects.toBe(abortError);
  });

  test("세션 경로를 GET으로 부른다", async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    await readSession((async (input: RequestInfo | URL, init?: RequestInit) => { calls.push([input, init]); return new Response("{}", { status: 401 }); }) as typeof fetch);
    expect(calls).toEqual([[SESSION_PATH, expect.objectContaining({ method: "GET" })]]);
  });
});

test("로그인 시작 경로는 provider마다 하나다", () => {
  expect(loginStartPath("google")).toBe("/v1/session/google/start");
  expect(loginStartPath("naver")).toBe("/v1/session/naver/start");
  expect(linkStartPath("naver", "offer_-1")).toBe("/v1/auth/naver/start?link=offer_-1");
});

describe("catalogEditor 세션 권한 반영", () => {
  test("catalogEditor가 true일 때만 운영자 권한을 저장하고 빠지거나 false면 false로 둔다", async () => {
    expect(parseSessionView({ provider: "google", createdAt: 5, account: "acct-op", catalogEditor: true })?.catalogEditor).toBe(true);
    expect(parseSessionView({ provider: "google", createdAt: 5, account: "acct-user" })?.catalogEditor).toBe(false);

    await readSession(reply(200, { provider: "google", createdAt: 5, account: "acct-op", catalogEditor: true }));
    expect(useSessionCapabilitiesStore.getState()).toEqual({ catalogEditor: true, roles: [], accountId: "acct-op" });

    await readSession(reply(200, { provider: "google", createdAt: 6, account: "acct-user", catalogEditor: false }));
    expect(useSessionCapabilitiesStore.getState()).toEqual({ catalogEditor: false, roles: [], accountId: "acct-user" });
  });

  test("401 응답은 저장된 catalogEditor 권한과 역할을 초기화한다", async () => {
    useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator", "catalog_editor"], accountId: "acct-op" });
    expect(await readSession(reply(401, { code: "unauthorized" }))).toEqual({ state: "signed_out" });
    expect(useSessionCapabilitiesStore.getState()).toEqual({ catalogEditor: false, roles: [], accountId: null });
  });
});

describe("roles 파싱과 운영자 판정", () => {
  test("아는 역할만 남기고 모르는 문자열·비문자열·중복은 무시한다", () => {
    expect(parseRoles(["operator", "catalog_editor", "unknown", 123, null, "operator"])).toEqual(["operator", "catalog_editor"]);
    expect(parseRoles(undefined)).toEqual([]);
    expect(parseRoles("operator")).toEqual([]);
    expect(parseRoles(null)).toEqual([]);
    expect(parseSessionView({ provider: "google", createdAt: 5, account: "acct-op", roles: ["operator", "admin", 7] })?.roles).toEqual(["operator"]);
  });

  test("readSession이 역할을 저장하고 401에 비운다", async () => {
    await readSession(reply(200, { provider: "google", createdAt: 5, account: "acct-op", catalogEditor: true, roles: ["operator", "catalog_editor", "future_role"] }));
    expect(useSessionCapabilitiesStore.getState()).toEqual({ catalogEditor: true, roles: ["operator", "catalog_editor"], accountId: "acct-op" });

    await readSession(reply(401, { code: "unauthorized" }));
    expect(useSessionCapabilitiesStore.getState().roles).toEqual([]);
  });

  test("isOperator는 공개 모드·로그인·계정 일치·operator 역할이 모두 맞을 때만 참이다", () => {
    const signedIn = {
      state: "signed_in" as const,
      provider: "google" as const,
      accountId: "acct-op",
      signedInAt: 5,
      sync: { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    };

    useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator", "catalog_editor"], accountId: "acct-op" });
    useAccountStore.setState({ status: signedIn });

    expect(isOperator()).toBe(false);

    useServerModeStore.setState({ kind: "public", marketClosedToday: null });
    expect(isOperator()).toBe(true);

    useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["catalog_editor"], accountId: "acct-op" });
    expect(isOperator()).toBe(false);

    useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator"], accountId: "acct-other" });
    expect(isOperator()).toBe(false);

    useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator"], accountId: "acct-op" });
    useAccountStore.setState({ status: { state: "signed_out" } });
    expect(isOperator()).toBe(false);
  });
});

describe("연결된 로그인 방법", () => {
  test("응답의 목록을 저장하고 목록이 없으면 이번에 로그인한 방법만 두고 401이면 지운다", async () => {
    await readSession(reply(200, { provider: "email", linkedProviders: ["email", "naver", "kakao"], createdAt: 5 }));
    expect(useLinkedProvidersStore.getState().providers).toEqual(["email", "naver"]);

    await readSession(reply(200, { provider: "google", createdAt: 6 }));
    expect(useLinkedProvidersStore.getState().providers).toEqual(["google"]);

    await readSession(reply(401, { code: "unauthorized" }));
    expect(useLinkedProvidersStore.getState().providers).toEqual([]);
  });
});

describe("닉네임·이메일 반영", () => {
  test("세션 응답의 닉네임과 이메일을 읽고 비었거나 문자열이 아니면 null로 둔다", () => {
    expect(parseSessionView({ provider: "naver", createdAt: 5, nickname: "별빛", email: "star@example.test" })?.profile).toEqual({ nickname: "별빛", chosenNickname: null, email: "star@example.test" });
    expect(parseSessionView({ provider: "naver", createdAt: 5, nickname: "  별\u200B빛\u0000  ", email: "  star@example.test  " })?.profile).toEqual({ nickname: "별빛", chosenNickname: null, email: "star@example.test" });
    expect(parseSessionView({ provider: "naver", createdAt: 5, nickname: "👨‍👩‍👧 가족", email: null })?.profile).toEqual({ nickname: "👨‍👩‍👧 가족", chosenNickname: null, email: null });
    expect(parseSessionView({ provider: "naver", createdAt: 5, nickname: "🏳️‍🌈", email: null })?.profile).toEqual({ nickname: "🏳️‍🌈", chosenNickname: null, email: null });
    expect(parseSessionView({ provider: "naver", createdAt: 5, nickname: " \u200B\u0007 ", email: "  " })?.profile).toEqual({ nickname: null, chosenNickname: null, email: null });
    expect(parseSessionView({ provider: "naver", createdAt: 5, nickname: null, email: "  " })?.profile).toEqual({ nickname: null, chosenNickname: null, email: null });
    expect(parseSessionView({ provider: "google", createdAt: 5, nickname: 7 })?.profile).toEqual({ nickname: null, chosenNickname: null, email: null });
  });

  test("읽을 때마다 저장하고 401이면 지운다", async () => {
    await readSession(reply(200, { provider: "naver", createdAt: 5, nickname: "별빛", email: "star@example.test" }));
    expect(useSessionProfileStore.getState()).toEqual({ nickname: "별빛", chosenNickname: null, email: "star@example.test" });

    await readSession(reply(200, { provider: "naver", createdAt: 6, nickname: "달빛", chosenNickname: "schu", email: null }));
    expect(useSessionProfileStore.getState()).toEqual({ nickname: "달빛", chosenNickname: "schu", email: null });

    await readSession(reply(401, { code: "unauthorized" }));
    expect(useSessionProfileStore.getState()).toEqual({ nickname: null, chosenNickname: null, email: null });
  });
});
