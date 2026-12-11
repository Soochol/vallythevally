const PATH_DELIMITERS = String.raw`\s()\[\]"'<>,;`;
const SEPARATOR = String.raw`[\/\\]`;
const DIRECTORY_CHAR = String.raw`[^\/\\${PATH_DELIMITERS}]`;
const NON_HANGUL_CHAR = String.raw`[^\/\\가-힣${PATH_DELIMITERS}]`;
const FINAL_SEGMENT_CHAR = String.raw`(?:${NON_HANGUL_CHAR}|[가-힣]+(?=${NON_HANGUL_CHAR})|(?<=[\/\\_.=\-])[가-힣]+)`;
const DIRECTORIES = String.raw`(?:${DIRECTORY_CHAR}*${SEPARATOR})*`;
const PATH_TAIL = String.raw`${DIRECTORIES}${FINAL_SEGMENT_CHAR}*`;

const HTTP_METHOD_AND_PATH = String.raw`\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/${PATH_TAIL}`;
const URL_WITH_SCHEME = String.raw`[a-z][a-z0-9+.-]*:\/\/${PATH_TAIL}`;
const UNIX_SOCKET = String.raw`\bunix:\/${PATH_TAIL}`;
const WINDOWS_PATH = String.raw`(?:\b[a-z]:${SEPARATOR}|\\\\${DIRECTORY_CHAR}+\\)${PATH_TAIL}`;
const UNIX_ABSOLUTE_PATH = String.raw`(?<![\p{L}\p{N}_.:/\\])\/${DIRECTORIES}${FINAL_SEGMENT_CHAR}+`;
const BRACKETED_IPV6 = String.raw`\[[0-9a-f:.]*:[0-9a-f:.]*\](?::\d{1,5})?`;
const IPV6_WITH_IPV4_TAIL = String.raw`(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}\.){3}\d{1,3}`;
const BARE_IPV6 = String.raw`(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?![\w:])`;
const IPV4_WITH_PORT = String.raw`\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b`;
const LOCALHOST_WITH_PORT = String.raw`\blocalhost(?::\d{1,5})?\b`;
const JOINED_HOST_AND_PORT = String.raw`(?<![\w.-])[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+:\d{2,5}\b`;
const DOTTED_HOST_AND_PORT = String.raw`(?<![\w.-])[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+:\d{3,5}\b`;
const LOWERCASE_HOST_AND_PORT = String.raw`(?<![\w.-])[a-z][a-z0-9]*:\d{3,5}\b`;
const FILE_EXTENSIONS = "py|js|ts|tsx|jsx|json|csv|txt|log|md|toml|yaml|yml|html|css|rs|db|sqlite|parquet|sock|zip|xlsx|pine";
const END_OF_DOTTED_NAME = String.raw`(?![a-z0-9_-]|\.[a-z0-9])`;
const KNOWN_DOMAIN_NAME = String.raw`\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|dev|app|io|kr|co|local|lan|home|corp|internal|cloud|trading)\b${END_OF_DOTTED_NAME}`;
const DEEP_DOMAIN_NAME = String.raw`\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?!(?:${FILE_EXTENSIONS})${END_OF_DOTTED_NAME})[a-z][a-z0-9-]*${END_OF_DOTTED_NAME}`;

const ANY_CASE_PATTERNS = [
  HTTP_METHOD_AND_PATH,
  URL_WITH_SCHEME,
  UNIX_SOCKET,
  WINDOWS_PATH,
  UNIX_ABSOLUTE_PATH,
  BRACKETED_IPV6,
  IPV6_WITH_IPV4_TAIL,
  BARE_IPV6,
  IPV4_WITH_PORT,
  LOCALHOST_WITH_PORT,
  JOINED_HOST_AND_PORT,
  DOTTED_HOST_AND_PORT,
  KNOWN_DOMAIN_NAME,
  DEEP_DOMAIN_NAME,
].join("|");

const ADDRESS_MATCHERS = [
  new RegExp(ANY_CASE_PATTERNS, "giu"),
  new RegExp(LOWERCASE_HOST_AND_PORT, "gu"),
];
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]|\{\s*\}/g;
const EMPTY_QUOTES = /(["'`])\s*\1/g;
const SPACE_BEFORE_PUNCTUATION = /\s+([,.:;!?])/g;
const SENTENCE_BOUNDARY = /(?<=[.!?:])\s+/;
const LEADING_OR_TRAILING_JOINER = /^[\s:,;\-–—]+|[\s:,;\-–—]+$/g;
const HANGUL = /[가-힣]/g;
const MINIMUM_HANGUL_LETTERS = 4;
const FALLBACK = "자료를 불러오지 못했습니다";

export function hasInternalAddress(message: string): boolean {
  return ADDRESS_MATCHERS.some((matcher) => message.search(matcher) !== -1);
}

function withoutAddressFragments(message: string): string {
  let remaining = message;
  while (hasInternalAddress(remaining)) {
    remaining = ADDRESS_MATCHERS.reduce((text, matcher) => text.replace(matcher, " "), remaining);
  }
  return remaining;
}

function withoutAddresses(message: string): string {
  return withoutAddressFragments(message)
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
