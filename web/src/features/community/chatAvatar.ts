export const CHAT_AVATAR_PALETTES = [
  "red",
  "orange",
  "yellow",
  "lime",
  "green",
  "teal",
  "sky",
  "blue",
  "purple",
  "pink",
] as const;

export type ChatAvatarPalette = (typeof CHAT_AVATAR_PALETTES)[number];

export interface CandleGlyph {
  readonly x: number;
  readonly bodyTop: number;
  readonly bodyHeight: number;
  readonly wickTop: number;
  readonly wickBottom: number;
}

export type ChatAvatarCandles = readonly [CandleGlyph, CandleGlyph, CandleGlyph, CandleGlyph];

export type ChatAvatarSpec =
  | { readonly kind: "operator" }
  | { readonly kind: "withdrawn"; readonly candles: ChatAvatarCandles }
  | { readonly kind: "account"; readonly palette: ChatAvatarPalette; readonly candles: ChatAvatarCandles };

export function seedOf(input: string): number {
  let hash = 2166136261;
  for (const ch of input) {
    hash = Math.imul(hash ^ (ch.codePointAt(0) ?? 0), 16777619) >>> 0;
  }
  return hash;
}

export function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildCandles(seed: number): ChatAvatarCandles {
  const rand = mulberry32(seed);
  let y = 30 + rand() * 6;
  const candles: CandleGlyph[] = [];
  for (let i = 0; i < 4; i += 1) {
    const x = round2(22.4 + i * 6.4);
    const delta = (rand() < 0.5 ? -1 : 1) * (4 + rand() * 7);
    const nextY = Math.max(22, Math.min(42, y + delta));
    const bodyTop = round2(Math.min(y, nextY));
    const bodyHeight = round2(Math.max(3, Math.abs(nextY - y)));
    const upperWick = 1 + rand() * 3.5;
    const lowerWick = 1 + rand() * 3.5;
    candles.push({
      x,
      bodyTop,
      bodyHeight,
      wickTop: round2(bodyTop - upperWick),
      wickBottom: round2(bodyTop + bodyHeight + lowerWick),
    });
    y = nextY;
  }
  return candles as unknown as ChatAvatarCandles;
}

const WITHDRAWN_CANDLES: ChatAvatarCandles = buildCandles(seedOf("tikk-withdrawn-avatar"));

export function buildChatAvatarSpec(
  accountId: string | null,
  isOperator = false,
): ChatAvatarSpec {
  if (isOperator) {
    return { kind: "operator" };
  }
  if (accountId === null || accountId === "") {
    return { kind: "withdrawn", candles: WITHDRAWN_CANDLES };
  }
  const seed = seedOf(accountId);
  const paletteIndex = (Math.imul(seed ^ 0x5bd1e995, 2654435761) >>> 0) % CHAT_AVATAR_PALETTES.length;
  return {
    kind: "account",
    palette: CHAT_AVATAR_PALETTES[paletteIndex]!,
    candles: buildCandles(seed),
  };
}
