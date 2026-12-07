const HEX = "0123456789abcdef";

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i]!;
    out += HEX[value >> 4]! + HEX[value & 15]!;
  }
  return out;
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${part(h1)}${part(h2)}${part(h1 ^ h2)}`;
}

const cache = new Map<string, Promise<string>>();

export function opaqueAccountRef(accountRef: string): Promise<string> {
  const existing = cache.get(accountRef);
  if (existing !== undefined) return existing;
  const computed = (async () => {
    const subtle = globalThis.crypto?.subtle;
    if (subtle !== undefined) {
      const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`tikk-journal-account-v1\n${accountRef}`));
      return `acc_${toHex(new Uint8Array(digest)).slice(0, 24)}`;
    }
    return `acc_${fnv1aHex(`tikk-journal-account-v1\n${accountRef}`)}`;
  })();
  cache.set(accountRef, computed);
  return computed;
}
