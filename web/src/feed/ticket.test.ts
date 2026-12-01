import { describe, expect, test } from "vitest";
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

const grant = { status: 200, body: { ticket: "T", audience: "rt", expiresAt: 1, cell: null } };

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
