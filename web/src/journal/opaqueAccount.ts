const HEX = "0123456789abcdef";

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i]!;
    out += HEX[value >> 4]! + HEX[value & 15]!;
  }
  return out;
}

const cache = new Map<string, Promise<string>>();

export function opaqueAccountRef(accountRef: string): Promise<string> {
  const existing = cache.get(accountRef);
  if (existing !== undefined) return existing;
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) {
    return Promise.reject(new Error("Web Crypto API를 사용할 수 없어 계좌 식별자를 생성하지 못했습니다"));
  }
  const computed = subtle
    .digest("SHA-256", new TextEncoder().encode(`tikk-journal-account-v1\n${accountRef}`))
    .then((digest) => `acc_${toHex(new Uint8Array(digest)).slice(0, 24)}`)
    .catch((error: unknown) => {
      cache.delete(accountRef);
      throw error;
    });
  cache.set(accountRef, computed);
  return computed;
}

export function clearOpaqueAccountRefCache(): void {
  cache.clear();
}
