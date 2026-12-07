export type ProfilePrefs = Readonly<{ displayName: string | null }>;

export const MAX_DISPLAY_NAME = 12;

export const NO_PROFILE: ProfilePrefs = { displayName: null };

const CONTROL_CHARS = /(?![\u200D\u{E0020}-\u{E007F}])[\p{Cc}\p{Cf}]/gu;
const EMOJI_FORMAT_CHARS = /[\u200D\u{E0020}-\u{E007F}]/gu;
const GRAPHEME_SEGMENTER = new Intl.Segmenter("ko", { granularity: "grapheme" });

const hasVisibleContent = (text: string): boolean => text.replace(EMOJI_FORMAT_CHARS, "").trim() !== "";

export function graphemeCount(text: string): number {
  let count = 0;
  for (const _ of GRAPHEME_SEGMENTER.segment(text)) count += 1;
  return count;
}

export function normalizeProviderNickname(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(CONTROL_CHARS, "").trim();
  return cleaned !== "" && hasVisibleContent(cleaned) ? cleaned : null;
}

export function normalizeDisplayName(raw: string): string | null {
  const cleaned = normalizeProviderNickname(raw);
  if (cleaned === null) return null;
  const segments = Array.from(GRAPHEME_SEGMENTER.segment(cleaned), (item) => item.segment);
  const clipped = segments.slice(0, MAX_DISPLAY_NAME).join("").trim();
  return clipped !== "" && hasVisibleContent(clipped) ? clipped : null;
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
