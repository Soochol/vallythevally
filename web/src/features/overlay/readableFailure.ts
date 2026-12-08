const INTERNAL_ADDRESS = /(?:https?|wss?):\/\/|(?<![\w.])\/(?:api|v1|ws)\/|\blocalhost\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|kr|io|local|trading)\b/i;
const PART_BOUNDARY = /(?<=[.!?])\s+|:\s+/;
const HANGUL = /[가-힣]/;
const FALLBACK = "자료를 불러오지 못했습니다";

export function hasInternalAddress(message: string): boolean {
  return INTERNAL_ADDRESS.test(message);
}

export function readableFailure(message: string): string {
  if (!hasInternalAddress(message)) return message;
  const parts = message.split(PART_BOUNDARY);
  const firstUnreadable = parts.findIndex((part) => hasInternalAddress(part) || !HANGUL.test(part));
  const lead = parts.slice(0, firstUnreadable === -1 ? parts.length : firstUnreadable).join(" ").trim();
  return lead || FALLBACK;
}
