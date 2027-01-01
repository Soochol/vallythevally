import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";

const BRACKETED_HEAD = /^(?:\[[^\]]*\]\s*)+/;
const JOINED_BY_QUESTION = /(?<=[\p{L}\p{N}])\?(?=[\p{L}\p{N}'"“‘])/u;
const HOW_MOVED = String.raw`(?:(?:연일|동반|일제히|장 초반|프리마켓서|이틀째|소폭)\s*)?(?:\d+(?:\.\d+)?%대?\s*)?(?:상승세|강세|급등|상승|약세|급락|하락|들썩)?\s*[↑↓]*(?:\(종합\))?$`;
const TAIL_MOVE = new RegExp(String.raw`(?:에|으로)\s+(?:국내\s+)?(?:[가-힣A-Za-z]*(?:관련주|株|주)\s+)?(?=\S)${HOW_MOVED}|(?<=관련주|株)\s+(?=\S)${HOW_MOVED}`);
const TAIL_FILLER = /(?:\s+등에?\s*(?:일부\s*)?(?:관련주|소폭)?|에\s*(?:국내\s*)?관련주|에?\s*소폭|\s+(?:공모가\s+)?대비|\s+지속)$/;
const SPLIT_WORD = /(?<=^|\s)([가-힣])\s([가-힣])(?=\s|$)/g;
const LONE_SYLLABLE = /(?<=[가-힣])\s(?=([가-힣])(?:\s|$))/g;
const STANDS_ALONE = new Set("등및속약전후내중총첫새한두세각또더본일연월수간뒤앞위때것곳건길미대신암");
const CUT_WORD_TAIL = /\s[지강급상]$/;
const UNREADABLE = /(?:흔들|에|에서|에도|마켓서|장서|및|\s속|대비|거래일만|거래일 연|지자|마감)$/;
const FILLER_ONLY = /^(?:장|장중|장 ?초반|장 ?후반|한때|오전|오후|상장|등\s.*|장 ?초반\s.*)$/;
const LONGEST_REASON = 90;
const TIDY_MIN_LETTERS = 6;

const balanced = (text: string): boolean =>
  (text.match(/'/g)?.length ?? 0) % 2 === 0 && (text.match(/"/g)?.length ?? 0) % 2 === 0 && (text.match(/‘/g)?.length ?? 0) === (text.match(/’/g)?.length ?? 0) && (text.match(/“/g)?.length ?? 0) === (text.match(/”/g)?.length ?? 0);

const joinBrokenWords = (text: string): string =>
  text.replace(SPLIT_WORD, (pair, _first, second: string) => (STANDS_ALONE.has(second) ? pair : pair.replace(" ", ""))).replace(LONE_SYLLABLE, (space, syllable: string) => (STANDS_ALONE.has(syllable) ? space : ""));

function withoutTail(text: string, tail: RegExp): string {
  const shorter = text.replace(tail, "").trimEnd();
  return shorter.length >= TIDY_MIN_LETTERS && balanced(shorter) ? shorter : text;
}

export function tidyReason(raw: string, name: string): string | null {
  const body = raw.replace(BRACKETED_HEAD, "").trim();
  const beside = body.startsWith(name) && /^,\s*\S/.test(body.slice(name.length)) ? body.slice(name.length + 1).trimStart() : body;
  const first = beside.split(JOINED_BY_QUESTION)[0]!.split("…")[0]!.trim();
  const joined = joinBrokenWords(first.replace(CUT_WORD_TAIL, ""));
  const text = withoutTail(withoutTail(joined, TAIL_MOVE), TAIL_FILLER);
  return text === "" || text.length > LONGEST_REASON || FILLER_ONLY.test(text) || UNREADABLE.test(text) || !balanced(text) ? null : text;
}

export function newsReasonText({ name, primary }: MoveReasonListEntry): string | null {
  if (primary.kind !== "news") return null;
  return tidyReason(primary.reason, name) ?? (primary.articleTitle === undefined ? null : tidyReason(primary.articleTitle, name));
}

const COMMON_WORDS = new Set([
  "관련주", "기대감", "기대", "공급계약", "공급", "계약", "체결", "코스닥", "코스피", "상한가", "하한가", "급등", "급락", "강세", "약세", "상승", "하락", "본격화", "본격", "가능성", "반도체", "삼성전자",
  "하이닉스", "sk하이닉스", "인공지능", "최근", "매출액대비", "매출", "규모", "소식", "지속", "부각", "추진", "발표", "우려", "내년", "올해", "전망", "성장", "사업", "확대", "강화", "결정", "수혜", "국내",
  "글로벌", "주요", "공개", "계획", "정부", "산업", "일부", "특징주", "장초반", "초반", "실적", "개선", "개발", "출시", "승인", "이어", "국내외", "수출", "한국", "미국", "중국", "대비", "테마", "종합", "분석", "로보틱스", "구조조정",
]);
const PARTICLE_TAIL = /(?:에서|으로|에|의|을|를|은|는|이|가|도|와|과|로|株|주)$/;
const TOPIC_LETTERS = 3;
const SHARED_SHORT_WORDS = 2;

export function reasonWords(text: string): ReadonlySet<string> {
  const words = text.replace(BRACKETED_HEAD, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => !/^\d/.test(word));
  return new Set(
    words
      .map((word) => {
        const stem = word.replace(PARTICLE_TAIL, "");
        return stem.length >= 2 && !COMMON_WORDS.has(word) ? stem : word;
      })
      .filter((word) => word.length >= 2 && !COMMON_WORDS.has(word)),
  );
}

export function sameSubject(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  let short = 0;
  for (const word of a) {
    for (const other of b) {
      const [inner, outer] = word.length <= other.length ? [word, other] : [other, word];
      if (inner.length >= TOPIC_LETTERS ? !outer.includes(inner) : inner !== outer) continue;
      if (inner.length >= TOPIC_LETTERS) return true;
      short += 1;
    }
  }
  return short >= SHARED_SHORT_WORDS;
}
