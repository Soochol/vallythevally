import { afterEach, describe, expect, test, vi } from "vitest";
import { fromBase64url, toBase64url } from "./bytes";
import type { StoredKey } from "./store";
import { kdfText, openKeys, sealKeys } from "./sync";
import { PASSWORD_MIN_BITS, passwordBits, passwordProblem, suggestPassphrase } from "./syncPassword";

afterEach(() => {
  vi.restoreAllMocks();
});

const ACCOUNT = "AAAAAAAAAAAAAAAAAAAAAA";
const PASSWORD = "합성-비밀번호-하늘-바다";
const KEYS: StoredKey[] = [{ broker: "kis", label: "한투", appKey: "FAKE-app-key", appSecret: "FAKE-app-secret", accountNo: "12345678-01" }];

describe("키 암호화 서버 저장 암호문", () => {
  test("같은 계정·비밀번호로만 풀리고 암호문에 평문 키가 없다", async () => {
    const blob = await sealKeys([...KEYS, { ...KEYS[0]!, label: "둘째", appKey: "FAKE-2" }], PASSWORD, ACCOUNT, 1);
    expect(blob).toMatchObject({ format: 1, version: 1, kdf: { kind: "pbkdf2_sha256", iterations: 600_000 } });
    expect(fromBase64url(blob.salt)).toHaveLength(16);
    expect(fromBase64url(blob.iv)).toHaveLength(12);
    expect(JSON.stringify(blob)).not.toMatch(/FAKE-app|합성-비밀번호/);
    const opened = await openKeys(blob, PASSWORD, ACCOUNT);
    expect(opened).toEqual({ ok: true, keys: [KEYS[0], { ...KEYS[0], label: "둘째", appKey: "FAKE-2" }] });
    expect(await openKeys(blob, `${PASSWORD}x`, ACCOUNT)).toEqual({ ok: false, code: "wrong_password" });
    expect(await openKeys(blob, PASSWORD, "BBBBBBBBBBBBBBBBBBBBBB")).toEqual({ ok: false, code: "wrong_password" });
    expect(await openKeys({ ...blob, version: 2 }, PASSWORD, ACCOUNT)).toEqual({ ok: false, code: "wrong_password" });
  }, 30_000);

  test("하한보다 낮은 키 유도와 길이가 틀린 salt는 풀어 보지도 않는다", async () => {
    const blob = await sealKeys(KEYS, PASSWORD, ACCOUNT, 1);
    expect(await openKeys({ ...blob, kdf: { kind: "pbkdf2_sha256", iterations: 599_999 } }, PASSWORD, ACCOUNT)).toEqual({ ok: false, code: "weak_kdf" });
    expect(await openKeys({ ...blob, kdf: { kind: "argon2id", memoryKib: 65_535, iterations: 3, parallelism: 1 } }, PASSWORD, ACCOUNT)).toEqual({ ok: false, code: "weak_kdf" });
    expect(await openKeys({ ...blob, salt: toBase64url(new Uint8Array(8)) }, PASSWORD, ACCOUNT)).toEqual({ ok: false, code: "bad_blob" });
  }, 30_000);

  test("쓸 때마다 salt와 iv가 새로 생긴다", async () => {
    const [first, second] = await Promise.all([sealKeys(KEYS, PASSWORD, ACCOUNT, 1), sealKeys(KEYS, PASSWORD, ACCOUNT, 1)]);
    expect(first.salt).not.toBe(second.salt);
    expect(first.iv).not.toBe(second.iv);
  }, 30_000);

  test.each(["deriveKey", "importKey"] as const)("키 유도 중 %s가 거부되면 open_failed로 돌려준다", async (method) => {
    const blob = await sealKeys(KEYS, PASSWORD, ACCOUNT, 1);
    vi.spyOn(crypto.subtle, method).mockRejectedValue(new DOMException(`${method} failed`, "OperationError"));
    expect(await openKeys(blob, PASSWORD, ACCOUNT)).toEqual({ ok: false, code: "open_failed" });
  }, 30_000);
});

describe("비밀번호 규칙", () => {
  test("10자 미만·흔한 비밀번호·계정 이름은 받지 않는다", () => {
    expect(passwordProblem("짧은비번", ACCOUNT)).toContain("10자");
    expect(passwordProblem("1q2w3e4r5t", ACCOUNT)).toContain("흔한");
    expect(passwordProblem("Password123", ACCOUNT)).toContain("흔한");
    expect(passwordProblem(ACCOUNT, ACCOUNT)).toContain("계정");
    expect(passwordProblem(PASSWORD, ACCOUNT)).toBeNull();
  });

  test("추천 비밀번호는 바이트마다 다른 낱말을 고른 다섯 쌍이고 규칙을 통과한다", () => {
    const pick = (modifier: number, noun: number) => suggestPassphrase((count) => Uint8Array.from({ length: count }, (_, index) => (index % 2 === 0 ? modifier : noun))).split("-")[0]!;
    expect(new Set(Array.from({ length: 128 }, (_, index) => pick(index, 0))).size).toBe(128);
    expect(new Set(Array.from({ length: 128 }, (_, index) => pick(0, index))).size).toBe(128);
    for (let round = 0; round < 200; round++) {
      const phrase = suggestPassphrase();
      expect(phrase.split("-")).toHaveLength(5);
      expect(passwordProblem(phrase, ACCOUNT), phrase).toBeNull();
    }
  });

  test("낱말 다섯 개만 이은 예전 추천 비밀번호는 받지 않는다", () => {
    expect(passwordProblem("하늘-고래-연필-기차-노래", ACCOUNT)).toContain("예전 추천");
  });

  test.each(["password1234567", "qwertyuiopasdfgh", "asdf1234asdf1234", "abcdefghijklmnop", "사랑해사랑해사랑해사랑해", "2026122420261224"])("추측하기 쉬운 %s는 길어도 받지 않는다", (password) => {
    expect(passwordProblem(password, ACCOUNT)).toContain("추측하기 쉬운");
  });

  test.each(["vT9#kLq2!xWz7Rb4", "k7mq2xhdw9ptc4nz", "우리집마당에는감나무가셋"])("넉넉히 긴 %s는 받는다", (password) => {
    expect(passwordBits(password)).toBeGreaterThanOrEqual(PASSWORD_MIN_BITS);
    expect(passwordProblem(password, ACCOUNT)).toBeNull();
  });

  test("키 유도 설명 문자열이 서버의 서명 입력과 같은 모양이다", () => {
    expect(kdfText({ kind: "pbkdf2_sha256", iterations: 600_000 })).toBe("pbkdf2-sha256:i=600000");
    expect(kdfText({ kind: "argon2id", memoryKib: 65_536, iterations: 3, parallelism: 1 })).toBe("argon2id:m=65536,t=3,p=1");
  });
});
