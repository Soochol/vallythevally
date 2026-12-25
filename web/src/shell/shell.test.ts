import { describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../api/http";
import { findForbiddenPublicCopy } from "../lib/publicCopy";
import { APP_LOGIN_FINISH_PATH, finishAppLogin } from "../session/session";
import { vaultLocation } from "../vault-client/config";
import { beginDesktopLogin, invokeShellCommand, isBrokerAppOnlyHere, isBrokerDirectHere, isDesktopApp, parseShellInfo, readShellInfo, readShellInvoke, resolveVaultUrl } from "./index";

describe("앱 안 판별", () => {
  test("window.__TAURI_INTERNALS__가 객체일 때만 데스크톱 앱으로 본다", () => {
    expect(isDesktopApp(null)).toBe(false);
    expect(isDesktopApp({})).toBe(false);
    expect(isDesktopApp({ __TAURI_INTERNALS__: undefined })).toBe(false);
    expect(isDesktopApp({ __TAURI_INTERNALS__: null })).toBe(false);
    expect(isDesktopApp({ __TAURI_INTERNALS__: "1" })).toBe(false);
    expect(isDesktopApp({ __TAURI_INTERNALS__: [] })).toBe(false);
    expect(isDesktopApp({ __TAURI_INTERNALS__: {} })).toBe(true);
    expect(isDesktopApp({ __TAURI_INTERNALS__: { invoke: vi.fn() } })).toBe(true);
  });
});

describe("껍데기 명령 호출", () => {
  test("__TAURI_INTERNALS__.invoke를 우선 호출하고 없으면 __TAURI__.core.invoke를 쓴다", async () => {
    const calls: Array<{ receiver: unknown; command: string; args: Record<string, unknown> | undefined }> = [];
    const internals = {
      tag: "internals",
      invoke(this: unknown, command: string, args?: Record<string, unknown>) {
        calls.push({ receiver: this, command, args });
        return Promise.resolve({ ok: true });
      },
    };
    expect(await invokeShellCommand("shell_info", undefined, { __TAURI_INTERNALS__: internals })).toEqual({ ok: true });
    expect(calls).toEqual([{ receiver: internals, command: "shell_info", args: undefined }]);

    const core = {
      tag: "core",
      invoke(this: unknown, command: string, args?: Record<string, unknown>) {
        calls.push({ receiver: this, command, args });
        return Promise.resolve("via-core");
      },
    };
    expect(await invokeShellCommand("begin_login", { provider: "google" }, { __TAURI_INTERNALS__: {}, __TAURI__: { core } })).toBe("via-core");
    expect(calls[1]).toEqual({ receiver: core, command: "begin_login", args: { provider: "google" } });
  });

  test("호출 함수가 없으면 금지어 없는 오류를 던진다", async () => {
    expect(readShellInvoke({})).toBeNull();
    let message = "";
    try {
      await invokeShellCommand("begin_login", { provider: "google" }, { __TAURI_INTERNALS__: {} });
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(findForbiddenPublicCopy(message)).toBeNull();
  });

  test("문자열 거절과 빈 오류를 Error로 정규화한다", async () => {
    const stringReject = { __TAURI_INTERNALS__: { invoke: vi.fn(async () => Promise.reject("기본 브라우저를 열 수 없습니다")) } };
    await expect(beginDesktopLogin("google", stringReject)).rejects.toThrow("기본 브라우저를 열 수 없습니다");

    const emptyReject = { __TAURI_INTERNALS__: { invoke: vi.fn(async () => Promise.reject("")) } };
    await expect(beginDesktopLogin("naver", emptyReject)).rejects.toThrow("로그인을 시작하지 못했습니다");
  });
});

describe("데스크톱 로그인 넘겨주기", () => {
  test("begin_login에 provider를 넘기고 완료되면 void로 마무리한다", async () => {
    const invoke = vi.fn(async () => undefined);
    const host = { __TAURI_INTERNALS__: { invoke } };

    await expect(beginDesktopLogin("google", host)).resolves.toBeUndefined();
    await expect(beginDesktopLogin("naver", host)).resolves.toBeUndefined();
    expect(invoke.mock.calls).toEqual([
      ["begin_login", { provider: "google" }],
      ["begin_login", { provider: "naver" }],
    ]);
  });

  test("finishAppLogin은 /v1/app-login/finish에 JSON POST를 보내고 실패 시 ApiRequestError를 던진다", async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push([input, init]);
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    await finishAppLogin({ code: "code-1", verifier: "verifier-1" }, okFetch);
    expect(calls).toEqual([
      [
        APP_LOGIN_FINISH_PATH,
        expect.objectContaining({
          method: "POST",
          credentials: "same-origin",
          body: JSON.stringify({ code: "code-1", verifier: "verifier-1" }),
        }),
      ],
    ]);

    const failFetch = (async () => new Response(JSON.stringify({ code: "invalid_grant", message: "코드를 쓸 수 없습니다" }), { status: 400 })) as typeof fetch;
    await expect(finishAppLogin({ code: "bad", verifier: "bad" }, failFetch)).rejects.toMatchObject({
      code: "bad_request",
      message: "코드를 쓸 수 없습니다",
    });

    const plainFailFetch = (async () => new Response("error", { status: 500 })) as typeof fetch;
    await expect(finishAppLogin({ code: "bad", verifier: "bad" }, plainFailFetch)).rejects.toBeInstanceOf(ApiRequestError);
  });
});

describe("껍데기 정보와 앱 전용 금고 경로", () => {
  test("shell_info 응답을 경계에서 파싱하고 브라우저에서는 null을 돌려준다", async () => {
    expect(parseShellInfo({ version: "0.1.0", kisBridgePort: 41234, kisBridgeTicket: "ticket_abc-1" })).toEqual({
      version: "0.1.0",
      kisBridgePort: 41234,
      kisBridgeTicket: "ticket_abc-1",
    });
    expect(parseShellInfo({ version: "", kisBridgePort: 41234, kisBridgeTicket: "t" })).toBeNull();
    expect(parseShellInfo({ version: "0.1.0", kisBridgePort: 0, kisBridgeTicket: "t" })).toBeNull();
    expect(parseShellInfo({ version: "0.1.0", kisBridgePort: 41234, kisBridgeTicket: "bad ticket" })).toBeNull();

    expect(await readShellInfo({})).toBeNull();
    const host = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn(async () => ({ version: "0.1.0", kisBridgePort: 45555, kisBridgeTicket: "T-123" })),
      },
    };
    expect(await readShellInfo(host)).toEqual({ version: "0.1.0", kisBridgePort: 45555, kisBridgeTicket: "T-123" });
    expect(host.__TAURI_INTERNALS__.invoke).toHaveBeenCalledWith("shell_info", undefined);
  });

  test("앱 안에서는 직결이 켜진 경우에만 금고 경로 앞에 /app을 붙이고 브라우저나 직결 꺼짐에서는 그대로 둔다", () => {
    const appHost = { __TAURI_INTERNALS__: {} };
    expect(resolveVaultUrl("https://vault.retrading.io/vault.html", {}, true)).toBe("https://vault.retrading.io/vault.html");
    expect(resolveVaultUrl("https://vault.retrading.io/vault.html", appHost, false)).toBe("https://vault.retrading.io/vault.html");
    expect(resolveVaultUrl("https://vault.retrading.io/vault.html", appHost, true)).toBe("https://vault.retrading.io/app/vault.html");
    expect(resolveVaultUrl("https://vault.retrading.io/vault.html?mode=manage", appHost, true)).toBe("https://vault.retrading.io/app/vault.html?mode=manage");
    expect(resolveVaultUrl("https://vault.retrading.io/app/vault.html", appHost, true)).toBe("https://vault.retrading.io/app/vault.html");
    expect(vaultLocation("https://vault.retrading.io/vault.html", {}, true)).toEqual({
      url: "https://vault.retrading.io/vault.html",
      origin: "https://vault.retrading.io",
    });
    expect(vaultLocation("https://vault.retrading.io/vault.html", appHost, false)).toEqual({
      url: "https://vault.retrading.io/vault.html",
      origin: "https://vault.retrading.io",
    });
    expect(vaultLocation("https://vault.retrading.io/vault.html", appHost, true)).toEqual({
      url: "https://vault.retrading.io/app/vault.html",
      origin: "https://vault.retrading.io",
    });
  });

  test("실행 환경별 증권사 주문 가능 판정은 브라우저와 shell_info 실패 앱에서 한투를 앱 전용 잠금으로 유지한다", async () => {
    const appHost = { __TAURI_INTERNALS__: {} };
    expect(isBrokerAppOnlyHere("kiwoom", {})).toBe(false);
    expect(isBrokerDirectHere("kiwoom", {})).toBe(true);
    expect(isBrokerAppOnlyHere("kis", {})).toBe(true);
    expect(isBrokerDirectHere("kis", {})).toBe(false);
    expect(isBrokerAppOnlyHere("kis", appHost)).toBe(false);
    expect(isBrokerDirectHere("kis", appHost)).toBe(true);
    expect(isBrokerDirectHere("kiwoom", appHost)).toBe(true);

    const brokenHost = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn(async () => Promise.reject(new Error("bridge dead"))),
      },
    };
    expect(await readShellInfo(brokenHost)).toBeNull();
    expect(isBrokerAppOnlyHere("kis", brokenHost)).toBe(true);
    expect(isBrokerDirectHere("kis", brokenHost)).toBe(false);
    expect(isBrokerAppOnlyHere("toss", brokenHost)).toBe(true);
    expect(isBrokerDirectHere("toss", brokenHost)).toBe(false);
    expect(isBrokerDirectHere("kiwoom", brokenHost)).toBe(true);

    const legacyAppHost = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn(async () => ({ version: "0.1.0", kisBridgePort: 45555, kisBridgeTicket: "T-123" })),
      },
    };
    expect(await readShellInfo(legacyAppHost)).toEqual({ version: "0.1.0", kisBridgePort: 45555, kisBridgeTicket: "T-123" });
    expect(isBrokerDirectHere("kis", legacyAppHost)).toBe(true);
    expect(isBrokerAppOnlyHere("toss", legacyAppHost)).toBe(true);
    expect(isBrokerDirectHere("toss", legacyAppHost)).toBe(false);

    const tossAppHost = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn(async () => ({
          version: "0.2.0",
          kisBridgePort: 45555,
          kisBridgeTicket: "T-123",
          tossBridgePort: 45555,
          tossBridgeTicket: "T-123",
        })),
      },
    };
    expect(await readShellInfo(tossAppHost)).toEqual({
      version: "0.2.0",
      kisBridgePort: 45555,
      kisBridgeTicket: "T-123",
      tossBridgePort: 45555,
      tossBridgeTicket: "T-123",
    });
    expect(isBrokerAppOnlyHere("toss", tossAppHost)).toBe(false);
    expect(isBrokerDirectHere("toss", tossAppHost)).toBe(true);
    expect(isBrokerAppOnlyHere("toss", {})).toBe(true);
  });
});
