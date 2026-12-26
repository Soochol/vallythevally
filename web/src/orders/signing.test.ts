import { describe, expect, test } from "vitest";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { DeviceSigner } from "../feed/ticket";
import { orderSigningInput, resolutionSigningInput, signOrder, signResolution, validIdempotencyKey } from "./signing";

const KIWOOM: BrokerAccountRef = { broker: "kiwoom", brokerAccount: "1234567890" };
const KEY = "cmd-0000000000000001";

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  return new Uint8Array(Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) => c.charCodeAt(0)));
}

async function webSigner(): Promise<DeviceSigner & { pair: CryptoKeyPair }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return {
    pair,
    publicKey: async () => new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(message))),
  };
}

describe("주문 서명 입력", () => {
  test("Rust contract의 signing_input과 같은 글자다", () => {
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71500 }, quantity: 10 }, "01JD2X6Y8Z9A0B1C2D3E4F5G6H", 1764460800000)).toBe(
      "tikk-order-v1\n01JD2X6Y8Z9A0B1C2D3E4F5G6H\n1764460800000\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nlimit:71500\n10",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71500 }, quantity: 10, funding: "cash" }, "01JD2X6Y8Z9A0B1C2D3E4F5G6H", 1764460800000)).toBe(
      "tikk-order-v1\n01JD2X6Y8Z9A0B1C2D3E4F5G6H\n1764460800000\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nlimit:71500\n10",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71500 }, quantity: 10, funding: "credit" }, "01JD2X6Y8Z9A0B1C2D3E4F5G6H", 1764460800000)).toBe(
      "tikk-order-v1\n01JD2X6Y8Z9A0B1C2D3E4F5G6H\n1764460800000\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nlimit:71500\n10\ncredit",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71500 }, quantity: 10, funding: "cash_margin" }, "01JD2X6Y8Z9A0B1C2D3E4F5G6H", 1764460800000)).toBe(
      "tikk-order-v1\n01JD2X6Y8Z9A0B1C2D3E4F5G6H\n1764460800000\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nlimit:71500\n10\ncash_margin",
    );
    expect(orderSigningInput({ type: "amend", target: KIWOOM, symbol: "005930", originalOrderNo: "0000123", price: { kind: "limit", price: 70000 }, quantity: 3 }, KEY, 7)).toBe(
      "tikk-order-v1\ncmd-0000000000000001\n7\nkiwoom\n1234567890\namend\n005930\n0000123\nlimit:70000\n3",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "stop_limit", trigger: 197_000, limit: 198_000 }, quantity: 10 }, "cmd-0000000000000001", 8)).toBe(
      "tikk-order-v1\ncmd-0000000000000001\n8\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nstop_limit:197000:198000\n10",
    );
    expect(orderSigningInput({ type: "amend", target: KIWOOM, symbol: "005930", originalOrderNo: "0000123", price: { kind: "stop_limit", trigger: 176_000, limit: 175_000 }, quantity: 3 }, "cmd-0000000000000001", 7)).toBe(
      "tikk-order-v1\ncmd-0000000000000001\n7\nkiwoom\n1234567890\namend\n005930\n0000123\nstop_limit:176000:175000\n3",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "after_hours_close", session: "pre" }, quantity: 3 }, KEY, 9)).toBe(
      "tikk-order-v1\ncmd-0000000000000001\n9\nkiwoom\n1234567890\nplace\n005930\nbuy\nkrx\nafter_hours_close:pre\n3",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "005930", side: "sell", venue: "krx", price: { kind: "after_hours_close", session: "post" }, quantity: 3 }, KEY, 9)).toBe(
      "tikk-order-v1\ncmd-0000000000000001\n9\nkiwoom\n1234567890\nplace\n005930\nsell\nkrx\nafter_hours_close:post\n3",
    );
    expect(orderSigningInput({ type: "place", target: KIWOOM, symbol: "000660", side: "sell", venue: "sor", price: { kind: "market" }, quantity: 2 }, KEY, 8)).toBe(
      "tikk-order-v1\ncmd-0000000000000001\n8\nkiwoom\n1234567890\nplace\n000660\nsell\nsor\nmarket\n2",
    );
    expect(orderSigningInput({ type: "cancel", target: KIWOOM, symbol: "005930", originalOrderNo: "0000123", quantity: 4 }, KEY, 9)).toBe("tikk-order-v1\ncmd-0000000000000001\n9\nkiwoom\n1234567890\ncancel\n005930\n0000123\n4");
    expect(orderSigningInput({ type: "cancel", target: { broker: "kis", brokerAccount: "50012345-01" }, symbol: "005930", originalOrderNo: "0000123" }, "aaaaaaaaaaaaaaaa", 1)).toBe(
      "tikk-order-v1\naaaaaaaaaaaaaaaa\n1\nkis\n50012345-01\ncancel\n005930\n0000123\nall",
    );
  });

  test("서명된 주문은 기기 공개키로 검증되고 멱등 키 형식을 지킨다", async () => {
    const signer = await webSigner();
    const command = { type: "place", target: KIWOOM, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71500 }, quantity: 1 } as const;
    const signed = await signOrder(signer, command, KEY, 42);
    expect(fromBase64url(signed.deviceKey)).toHaveLength(65);
    expect(fromBase64url(signed.signature)).toHaveLength(64);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signer.pair.publicKey, fromBase64url(signed.signature), new TextEncoder().encode(orderSigningInput(command, KEY, 42)));
    expect(ok).toBe(true);
    expect(validIdempotencyKey("short")).toBe(false);
    expect(validIdempotencyKey("has space in it!!")).toBe(false);
    await expect(signOrder(signer, command, "short", 1)).rejects.toThrow();
  });
});

describe("주문 해소 서명", () => {
  test("Rust contract의 SignedOrderResolution::signing_input_of와 같은 글자다", () => {
    expect(resolutionSigningInput(KEY, "0000555", 1000)).toBe("tikk-order-resolve-v1\ncmd-0000000000000001\n0000555\n1000");
    expect(resolutionSigningInput(KEY, null, 1000)).toBe("tikk-order-resolve-v1\ncmd-0000000000000001\nnone\n1000");
  });

  test("기기 키로 서명하고 주문번호가 없으면 그 칸을 싣지 않는다", async () => {
    const signer = await webSigner();
    const found = await signResolution(signer, KEY, "0000555", 42);
    expect(found).toMatchObject({ idempotencyKey: KEY, orderNo: "0000555", signedAtMs: 42 });
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signer.pair.publicKey, fromBase64url(found.signature), new TextEncoder().encode(resolutionSigningInput(KEY, "0000555", 42)))).toBe(true);
    const absent = await signResolution(signer, KEY, null, 43);
    expect("orderNo" in absent).toBe(false);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signer.pair.publicKey, fromBase64url(absent.signature), new TextEncoder().encode(resolutionSigningInput(KEY, null, 43)))).toBe(true);
  });
});
