export type ProfilePrefs = Readonly<{ displayName: string | null }>;

export const MAX_DISPLAY_NAME = 12;

export const NO_PROFILE: ProfilePrefs = { displayName: null };

const EMOJI_OR_CONTROL =
  /(\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,30}\u{E007F}|\p{Extended_Pictographic}(?:\uFE0E|\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0E|\uFE0F|\p{Emoji_Modifier})?)*|[#*0-9]\uFE0F?\u20E3)|[\p{Cc}\p{Cf}\uFE0E\uFE0F]/gu;
const GRAPHEME_SEGMENTER = new Intl.Segmenter("ko", { granularity: "grapheme" });

const stripControlChars = (raw: string): string =>
  raw.replace(EMOJI_OR_CONTROL, (_match, emoji: string | undefined) => emoji ?? "").trim();

export function graphemeCount(text: string): number {
  let count = 0;
  for (const _ of GRAPHEME_SEGMENTER.segment(text)) count += 1;
  return count;
}

export function normalizeProviderNickname(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripControlChars(raw);
  return cleaned === "" ? null : cleaned;
}

export function normalizeDisplayName(raw: string): string | null {
  const cleaned = normalizeProviderNickname(raw);
  if (cleaned === null) return null;
  const segments = Array.from(GRAPHEME_SEGMENTER.segment(cleaned), (item) => item.segment);
  const clipped = segments.slice(0, MAX_DISPLAY_NAME).join("").trim();
  return clipped === "" ? null : clipped;
}

export function resolveNickname(
  customName: string | null | undefined,
  providerNickname: string | null | undefined,
): string | null {
  const custom = typeof customName === "string" ? normalizeDisplayName(customName) : null;
  return custom ?? normalizeProviderNickname(providerNickname);
}

export function parseProfilePrefs(raw: unknown): ProfilePrefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NO_PROFILE;
  const { displayName } = raw as Record<string, unknown>;
  const name = typeof displayName === "string" ? normalizeDisplayName(displayName) : null;
  return name === null ? NO_PROFILE : { displayName: name };
}
