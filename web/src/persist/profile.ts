const EMOJI_OR_CONTROL =
  /(\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,30}\u{E007F}|\p{Extended_Pictographic}(?:\uFE0E|\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0E|\uFE0F|\p{Emoji_Modifier})?)*|[#*0-9]\uFE0F?\u20E3)|[\p{Cc}\p{Cf}\uFE0E\uFE0F]/gu;

const stripControlChars = (raw: string): string =>
  raw.replace(EMOJI_OR_CONTROL, (_match, emoji: string | undefined) => emoji ?? "").trim();

export function normalizeProviderNickname(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripControlChars(raw);
  return cleaned === "" ? null : cleaned;
}
