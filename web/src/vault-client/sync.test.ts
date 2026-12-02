import { describe, expect, test } from "vitest";
import type { DeviceSigner } from "../feed/ticket";
import { deleteSigningInput, fetchBlob, putBlob, putSigningInput, readSigningInput } from "./sync";

const BLOB = { format: 1, version: 2, kdf: { kind: "pbkdf2_sha256" as const, iterations: 600_000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA", iv: "AAAAAAAAAAAAAAAA", ciphertext: "eA" };
const signer: DeviceSigner = { publicKey: async () => new Uint8Array(65), sign: async () => new Uint8Array(64) };

describe("금고 동기화 요청", () => {
  test("서명 입력이 서버(contract vault_blob 시험)와 같은 벡터다", async () => {
    expect(await putSigningInput(1, BLOB, 7)).toBe("tikk-vault-blob-v1\nput\n1\n2\n1\npbkdf2-sha256:i=600000\nAAAAAAAAAAAAAAAAAAAAAA\nAAAAAAAAAAAAAAAA\ntu14E33USzgoR6LsqWvoz6XG1eoW2hCHXGU81diGeOE\n7");
    expect(deleteSigningInput(3, 9)).toBe("tikk-vault-blob-v1\ndelete\n3\n9");
    expect(readSigningInput(5)).toBe("tikk-vault-blob-v1\nget\n5");
  });

  test("판이 다르면 최신 묶음을 돌려주고, 묶음이 없으면 null이며, 재전송 거절은 서명 시각을 올려 다시 보낸다", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const replies = [
      new Response(JSON.stringify({ code: "replayed_signature" }), { status: 409 }),
      new Response(JSON.stringify({ code: "version_conflict", latest: { blob: BLOB, updatedAtMs: 1 } }), { status: 409 }),
      new Response(null, { status: 404 }),
    ];
    const fetcher = (async (url: string, init: RequestInit) => (sent.push({ url, init }), replies.shift()!)) as unknown as typeof fetch;
    expect(await putBlob(signer, 0, { ...BLOB, version: 1 }, fetcher, () => 100)).toEqual({ ok: false, latest: { blob: BLOB, updatedAtMs: 1 } });
    expect(sent.map((call) => JSON.parse(String(call.init.body)).signedAtMs)).toEqual([100, 101]);
    expect(await fetchBlob(signer, fetcher, () => 200)).toBeNull();
    expect(sent[2]!.init.headers).toMatchObject({ "x-tikk-signed-at": "200" });
    expect(JSON.stringify(sent.map((call) => call.init.body ?? ""))).not.toMatch(/password/i);
  });
});
