const HTTP_METHOD_AND_PATH = String.raw`\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[^\s()\[\]"'<>,;가-힣]*`;
const URL_WITH_SCHEME = String.raw`[a-z][a-z0-9+.-]*:\/\/[^\s()\[\]"'<>,;가-힣]*`;
const WINDOWS_PATH = String.raw`(?:\b[a-z]:|\\\\[\w.-]+)\\[^\s()\[\]"'<>,;가-힣]*`;
const UNIX_ABSOLUTE_PATH = String.raw`(?<![\p{L}\p{N}_.:/\\])\/(?:[^\s/()\[\]"'<>,;가-힣]+\/)*[^\s/()\[\]"'<>,;가-힣]+`;
const BRACKETED_IPV6 = String.raw`\[[0-9a-f:.]*:[0-9a-f:.]*\](?::\d{1,5})?`;
const BARE_IPV6 = String.raw`(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?![\w:])`;
const IPV4_WITH_PORT = String.raw`\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b`;
const LOCALHOST_WITH_PORT = String.raw`\blocalhost(?::\d{1,5})?\b`;
const HOST_AND_PORT = String.raw`(?<![\w.-])[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*:\d{3,5}\b`;
const DOMAIN_NAME = String.raw`\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|dev|app|io|kr|co|local|lan|home|corp|internal|cloud|trading)\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z][a-z0-9-]*\b`;

const ADDRESS_PATTERNS = [
  HTTP_METHOD_AND_PATH,
  URL_WITH_SCHEME,
  WINDOWS_PATH,
  UNIX_ABSOLUTE_PATH,
  BRACKETED_IPV6,
  BARE_IPV6,
  IPV4_WITH_PORT,
  LOCALHOST_WITH_PORT,
  HOST_AND_PORT,
  DOMAIN_NAME,
].join("|");

const INTERNAL_ADDRESS = new RegExp(ADDRESS_PATTERNS, "iu");
const INTERNAL_ADDRESS_EVERYWHERE = new RegExp(ADDRESS_PATTERNS, "giu");
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]|\{\s*\}/g;
const EMPTY_QUOTES = /(["'`])\s*\1/g;
const SPACE_BEFORE_PUNCTUATION = /\s+([,.:;!?])/g;
const SENTENCE_BOUNDARY = /(?<=[.!?:])\s+/;
const LEADING_OR_TRAILING_JOINER = /^[\s:,;\-–—]+|[\s:,;\-–—]+$/g;
const HANGUL = /[가-힣]/g;
const MINIMUM_HANGUL_LETTERS = 4;
const FALLBACK = "자료를 불러오지 못했습니다";

export function hasInternalAddress(message: string): boolean {
  return INTERNAL_ADDRESS.test(message);
}

function withoutAddresses(message: string): string {
  return message
    .replace(INTERNAL_ADDRESS_EVERYWHERE, " ")
    .replace(EMPTY_BRACKETS, "")
    .replace(EMPTY_QUOTES, "")
    .replace(/\s+/g, " ")
    .replace(SPACE_BEFORE_PUNCTUATION, "$1");
}

function hangulLetterCount(text: string): number {
  return text.match(HANGUL)?.length ?? 0;
}

export function readableFailure(message: string): string {
  if (!hasInternalAddress(message)) return message;
  const readableParts = withoutAddresses(message)
    .split(SENTENCE_BOUNDARY)
    .filter((part) => hangulLetterCount(part) > 0);
  const readable = readableParts.join(" ").replace(LEADING_OR_TRAILING_JOINER, "");
  return hangulLetterCount(readable) >= MINIMUM_HANGUL_LETTERS ? readable : FALLBACK;
}
