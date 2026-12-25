import { afterEach, describe, expect, test, vi } from "vitest";
import { useAccountStore } from "../stores/account";
import { type DeviceSigner, TicketError, base64url, fetchRtTicket } from "./ticket";

interface Call {
  path: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

function server(replies: { status: number; body: unknown }[]) {
  const calls: Call[] = [];
  const fetcher = (async (path: string, init: RequestInit) => {
    calls.push({ path, body: JSON.parse(init.body as string) as Record<string, unknown>, headers: init.headers as Record<string, string> });
    const reply = replies.shift()!;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

const signed: string[] = [];
const signer: DeviceSigner = {
  publicKey: async () => Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : i)),
  sign: async (message) => {
    signed.push(message);
    return new Uint8Array(64).fill(signed.length);
  },
};

const grant = { status: 200, body: { ticket: "T", audience: "rt", expiresAt: 1 } };

describe("rt 입장권", () => {
  test("기기 서명으로 rt 입장권을 받는다", async () => {
    signed.length = 0;
    const { calls, fetcher } = server([grant]);
    await expect(fetchRtTicket(signer, fetcher, () => 1_700)).resolves.toBe("T");
    expect(signed).toEqual(["tikk-ticket-request-v1\nrt\n1700"]);
    expect(calls).toEqual([{ path: "/v1/tickets", body: { audience: "rt", signedAtMs: 1_700, signature: base64url(new Uint8Array(64).fill(1)) }, headers: { "Content-Type": "application/json", Accept: "application/json" } }]);
  });

  test("세션에 기기 키가 없으면 묶고 다시 받는다", async () => {
    signed.length = 0;
    const { calls, fetcher } = server([{ status: 409, body: { code: "device_key_required", message: "" } }, { status: 200, body: { deviceKeyBound: true } }, grant]);
    await expect(fetchRtTicket(signer, fetcher, () => 1_700)).resolves.toBe("T");
    expect(calls.map((c) => c.path)).toEqual(["/v1/tickets", "/v1/device-key", "/v1/tickets"]);
    const publicKey = base64url(await signer.publicKey());
    expect(calls[1]!.body).toMatchObject({ publicKey, signedAtMs: 1_700 });
    expect(signed[1]).toBe(`tikk-device-key-v1\n${publicKey}\n1700`);
    expect(calls[2]!.body.signedAtMs).toBe(1_701);
  });

  test("이미 쓴 서명 시각이면 더 늦은 시각으로 다시 서명한다", async () => {
    const { calls, fetcher } = server([{ status: 409, body: { code: "replayed_signature", message: "" } }, grant]);
    await expect(fetchRtTicket(signer, fetcher, () => 1_700)).resolves.toBe("T");
    expect(calls.map((c) => c.body.signedAtMs)).toEqual([1_700, 1_701]);
  });

  test("로그인이 없거나 다른 키가 묶였으면 실패를 알린다", async () => {
    for (const [status, code] of [[401, "unauthorized"], [409, "device_key_bound"]] as const) {
      const { fetcher } = server([{ status, body: { code, message: "" } }]);
      await expect(fetchRtTicket(signer, fetcher, () => 1)).rejects.toEqual(new TicketError(status, code));
    }
  });

  test("WebCrypto P-256 키의 공개키와 서명 길이가 계약과 맞다", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode("x")));
    expect([raw.length, raw[0], signature.length]).toEqual([65, 4, 64]);
    expect(base64url(raw)).toMatch(/^[A-Za-z0-9_-]{87}$/);
  });
});

describe("화면의 계정", () => {
  const screens: [string, string | null][] = [];
  const answerWith = (replies: { status: number; body: unknown }[]) => {
    screens.length = 0;
    useAccountStore.setState({ status: { state: "signed_out" }, screenAccount: "screen-account" });
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/v1/session") return Response.json({}, { status: 401 });
      screens.push([path, new Headers(init?.headers).get("x-vally-account")]);
      const reply = replies.shift()!;
      return Response.json(reply.body, { status: reply.status });
    });
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    useAccountStore.setState({ status: null, screenAccount: null });
  });

  test("입장권 발급과 기기 키 묶기에 화면의 계정을 싣는다", async () => {
    answerWith([{ status: 409, body: { code: "device_key_required", message: "" } }, { status: 200, body: { deviceKeyBound: true } }, grant]);
    await expect(fetchRtTicket(signer)).resolves.toBe("T");
    expect(screens).toEqual([["/v1/tickets", "screen-account"], ["/v1/device-key", "screen-account"], ["/v1/tickets", "screen-account"]]);
  });

  test("계정이 바뀌었다는 거절에는 기기 키를 묶지 않고 실패를 알린다", async () => {
    answerWith([{ status: 409, body: { code: "account_changed", message: "" } }]);
    await expect(fetchRtTicket(signer)).rejects.toEqual(new TicketError(409, "account_changed"));
    expect(screens).toEqual([["/v1/tickets", "screen-account"]]);
  });
});
