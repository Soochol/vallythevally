import type { AccountProvider } from "../../api/generated/AccountProvider";
import type { AccountStatus } from "../../api/generated/AccountStatus";

export const SEED_HUES = [12, 38, 92, 148, 186, 214, 262, 318] as const;

export type SeedHue = (typeof SEED_HUES)[number];

export type AvatarMark =
  | { kind: "initials"; text: string; hue: SeedHue; provider: AccountProvider }
  | { kind: "seed"; hue: SeedHue; provider: AccountProvider }
  | { kind: "local" };

export function seedHue(accountId: string): SeedHue {
  let hash = 0x811c9dc5;
  for (const char of accountId) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return SEED_HUES[hash % SEED_HUES.length]!;
}

const HANGUL = /^[ᄀ-ᇿ㄰-㆏가-힯]/u;
const LATIN_WORD = /^\p{Script=Latin}/u;
const firstGrapheme = (text: string): string => new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(text)[Symbol.iterator]().next().value?.segment ?? "";

export function initialsOf(displayName: string | null): string | null {
  const name = displayName?.trim() ?? "";
  if (name === "") return null;
  if (HANGUL.test(name)) return firstGrapheme(name);
  if (!LATIN_WORD.test(name)) return firstGrapheme(name);
  const words = name.split(/\s+/).filter((word) => LATIN_WORD.test(word));
  const letters = words.length >= 2 ? `${words[0]![0]}${words[1]![0]}` : Array.from(words[0]!).slice(0, 2).join("");
  return letters.toUpperCase();
}

export function avatarMark(status: AccountStatus | null, displayName: string | null): AvatarMark | null {
  if (status === null) return null;
  switch (status.state) {
    case "local_only":
      return { kind: "local" };
    case "signed_out":
      return null;
    case "signed_in":
    case "owner_mismatch": {
      const hue = seedHue(status.accountId);
      const text = initialsOf(displayName);
      return text === null ? { kind: "seed", hue, provider: status.provider } : { kind: "initials", text, hue, provider: status.provider };
    }
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
