import type { NewsItem } from "../../api/generated/NewsItem";
import type { SymbolCode } from "../../api/generated/SymbolCode";

export interface NewsStory {
  readonly head: NewsItem;
  readonly rest: readonly NewsItem[];
}

interface OpenStory {
  readonly items: NewsItem[];
  readonly words: ReadonlySet<string>[];
}

const SHORT_NAMES: Readonly<Record<SymbolCode, readonly string[]>> = {
  "000660": ["하이닉스", "하닉", "닉스"],
  "005380": ["현대자동차"],
  "005490": ["포스코"],
  "005930": ["삼전"],
  "010140": ["삼성重"],
  "012450": ["한화에어로"],
  "015760": ["한전"],
  "034020": ["두산에너"],
  "035420": ["네이버"],
  "096770": ["SK이노"],
  "207940": ["삼성바이오", "삼바"],
  "329180": ["현대중공업", "HD현대重"],
  "373220": ["LG엔솔", "엔솔"],
};

const LIST_TITLE = /상위\s*\d*\s*종목|인기검색|증시요약|테마동향|기술적 분석 특징주|특징주★|순매수,도|주식대차거래|이슈&테마|매수\/매도 상위|거래소에서 .*순매[수도]$|코스닥에서 .*순매[수도]$|시황\]|마켓뷰\]|개장 전 주요 공시/;
const PRICE_ONLY_TITLE = /^[^()]{1,20}\(\d{6}\)\s*(?:[+\-−]\d|소폭|급등|급락|상승|하락|강세|약세|상한가|하한가)|장중수급포착|AI시그널/;
const MARKET_TITLE = /코스피|코스닥|증시|개미/;
const MAX_TAGGED_SYMBOLS = 2;

const MIN_SHARED = 4;
const SAME_AS_HEAD = 0.38;
const SAME_AS_REST = 0.5;

export const isFiling = (item: NewsItem): boolean => item.pressName.endsWith("공시");

export function isAboutSymbol(item: NewsItem, code: SymbolCode): boolean {
  if (isFiling(item)) return true;
  if (LIST_TITLE.test(item.title) || PRICE_ONLY_TITLE.test(item.title)) return false;
  const names = [...(item.symbolName === null ? [] : [item.symbolName]), ...(SHORT_NAMES[code] ?? [])];
  if (names.some((name) => item.title.includes(name))) return true;
  return item.symbols.length <= MAX_TAGGED_SYMBOLS && !MARKET_TITLE.test(item.title);
}

function titlePairs({ title, symbolName }: NewsItem): ReadonlySet<string> {
  const plain = title.replace(/\[[^\]]*\]|<[^>]*>|\([^)]*\)/g, " ");
  const unnamed = symbolName === null ? plain : plain.replaceAll(symbolName, " ");
  const pairs = new Set<string>();
  for (const word of unnamed.split(/[^가-힣A-Za-z0-9.]+/)) {
    for (let at = 0; at + 1 < word.length; at += 1) pairs.add(word.slice(at, at + 2));
  }
  return pairs;
}

function likeness(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const pair of a) if (b.has(pair)) shared += 1;
  return shared < MIN_SHARED ? 0 : shared / Math.min(a.size, b.size);
}

function storyLikeness(story: OpenStory, words: ReadonlySet<string>): number {
  let best = 0;
  story.words.forEach((other, index) => {
    const score = likeness(words, other);
    if (score >= (index === 0 ? SAME_AS_HEAD : SAME_AS_REST)) best = Math.max(best, score);
  });
  return best;
}

export const singleStories = (items: readonly NewsItem[]): NewsStory[] => items.map((head) => ({ head, rest: [] }));

export function storiesOfDay(newestFirst: readonly NewsItem[]): NewsStory[] {
  const stories: OpenStory[] = [];
  for (const item of newestFirst.toReversed()) {
    const words = titlePairs(item);
    let match: OpenStory | null = null;
    let best = 0;
    for (const story of isFiling(item) ? [] : stories) {
      if (isFiling(story.items[0]!)) continue;
      const score = storyLikeness(story, words);
      if (score <= best) continue;
      best = score;
      match = story;
    }
    if (match === null) stories.push({ items: [item], words: [words] });
    else {
      match.items.push(item);
      match.words.push(words);
    }
  }
  return stories.toReversed().map(({ items: [head, ...rest] }) => ({ head: head!, rest }));
}
