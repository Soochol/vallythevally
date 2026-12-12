import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "./serverMode";
import { getJson, installApiSession, resetApiSession, sendJson, type ApiSessionHooks } from "./http";

const recorded: string[] = [];

const hooks = (overrides: Partial<ApiSessionHooks> = {}): ApiSessionHooks => ({
  isMockEnvironment: () => false,
  signedOut: () => recorded.push("signedOut"),
  brokerStopped: (message) => recorded.push(`stopped:${message}`),
  brokerNotice: (message) => recorded.push(`notice:${message}`),
  brokerAnswered: () => recorded.push("answered"),
  documents: null,
  ...overrides,
});

beforeEach(() => resetApiSession());

afterEach(() => {
  vi.unstubAllGlobals();
  resetApiSession();
  recorded.length = 0;
  useServerModeStore.setState({ kind: "local" });
});

const reply = (status: number, body: unknown) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

test("세션을 설치하기 전에는 갈고리 없이 서버로만 보낸다", async () => {
  useServerModeStore.setState({ kind: "public" });
  const fetch = reply(401, { error: { code: "signed_out", message: "로그인이 필요합니다" } });
  await expect(getJson("/api/watchlists")).rejects.toMatchObject({ code: "signed_out" });
  expect(fetch).toHaveBeenCalledOnce();
  expect(recorded).toEqual([]);
});

test("설치한 세션은 로그아웃·멈춤·안내·응답을 받는다", async () => {
  installApiSession(hooks());
  reply(401, { error: { code: "signed_out", message: "로그인이 필요합니다" } });
  await expect(getJson("/api/watchlists")).rejects.toMatchObject({ code: "signed_out" });
  reply(502, { error: { code: "kiwoom_auth_failed", message: "막힘", reason: "auth_blocked", retryAt: null, manualActionRequired: true } });
  await expect(getJson("/api/symbols/005930")).rejects.toMatchObject({ code: "kiwoom_auth_failed" });
  reply(503, { error: { code: "kiwoom_unavailable", message: "늦음", reason: "kiwoom_timeout", retryAt: 1, manualActionRequired: false } });
  await expect(getJson("/api/quotes?symbols=005930")).rejects.toMatchObject({ code: "kiwoom_unavailable" });
  reply(200, []);
  await getJson("/api/quotes?symbols=005930");
  expect(recorded).toEqual(["signedOut", expect.stringMatching(/^stopped:/), expect.stringMatching(/^notice:/), "answered"]);
});

test("설치한 세션의 모의 환경 판정이 지원하지 않는 기능 문구를 고른다", async () => {
  installApiSession(hooks({ isMockEnvironment: () => true }));
  reply(400, { error: { code: "bad_request", message: "unsupported", reason: "unsupported", retryAt: null, manualActionRequired: false } });
  await expect(getJson("/api/trading/orders")).rejects.toMatchObject({ message: "모의투자에서 지원하지 않는 기능입니다" });
});

test("공개 모드에서 설치한 문서 경로가 맡는 요청은 서버로 보내지 않는다", async () => {
  useServerModeStore.setState({ kind: "public" });
  const handled: string[] = [];
  installApiSession(
    hooks({
      documents: {
        handles: (method, path) => method === "PUT" && path.startsWith("/api/watchlists"),
        handle: async (path) => {
          handled.push(path);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    }),
  );
  const fetch = reply(500, {});
  await expect(sendJson("PUT", "/api/watchlists", "{}")).resolves.toEqual({ ok: true });
  expect(handled).toEqual(["/api/watchlists"]);
  expect(fetch).not.toHaveBeenCalled();
});
