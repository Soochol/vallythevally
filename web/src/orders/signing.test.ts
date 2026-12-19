import { describe, expect, test } from "vitest";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { DeviceSigner } from "../feed/ticket";
import type { AccumulateRule } from "../api/generated/contract/AccumulateRule";
import { accumulateRuleSigningInput, deviceKeyFingerprint, orderSigningInput, resolutionSigningInput, signAccumulateRule, signOrder, signResolution, validIdempotencyKey } from "./signing";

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

describe("모으기 규칙 서명 입력", () => {
  const rule: AccumulateRule = { id: "rule-0001", target: KIWOOM, symbol: "005930", basis: { kind: "amount", won: 100000 }, cycle: { kind: "weekly", weekdays: 21 }, atMinute: 570, orderKind: "limit_current", priceCapWon: 80000, expiresAtMs: 2000 };

  test("Rust contract의 AccumulateRule::signing_input과 같은 글자다", () => {
    expect(accumulateRuleSigningInput(rule, 1000)).toBe("tikk-accumulate-rule-v1\nrule-0001\nkiwoom\n1234567890\n005930\namount\n100000\nweekly\n21\n570\nlimit_current\n80000\n2000\n1000");
    expect(accumulateRuleSigningInput({ ...rule, basis: { kind: "quantity", shares: 3 }, cycle: { kind: "monthly", day: null }, priceCapWon: null }, 1000)).toBe(
      "tikk-accumulate-rule-v1\nrule-0001\nkiwoom\n1234567890\n005930\nquantity\n3\nmonthly\nlast\n570\nlimit_current\nnone\n2000\n1000",
    );
  });

  test("서명된 규칙은 기기 키 지문과 함께 오고 기기 공개키로 검증된다", async () => {
    const signer = await webSigner();
    const signed = await signAccumulateRule(signer, rule, 1000);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", signer.pair.publicKey));
    expect(signed.deviceKey).toBe(await deviceKeyFingerprint(publicKey));
    expect(fromBase64url(signed.deviceKey)).toHaveLength(32);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signer.pair.publicKey, fromBase64url(signed.signature), new TextEncoder().encode(accumulateRuleSigningInput(rule, 1000)));
    expect(ok).toBe(true);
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
