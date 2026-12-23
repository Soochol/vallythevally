const COUNT_WORDS = ["영", "한", "두", "세", "네", "다섯", "여섯"] as const;

export const countWord = (count: number) => COUNT_WORDS[count] ?? String(count);

export function withAnd(word: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return `${word}${code >= 0 && code <= 11171 && code % 28 !== 0 ? "과" : "와"}`;
}

export const koreanDate = (date: string) => `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일${date.slice(10)}`;

export const percentText = (fraction: number) => `${Number((Math.abs(fraction) * 100).toFixed(1)).toLocaleString("ko-KR")}%`;

export const signedPercentText = (fraction: number) => `${fraction < 0 ? "−" : "+"}${percentText(fraction)}`;

function finalSound(word: string): number {
  const bare = word.replace(/[^\w가-힣%]+$/, "");
  const last = bare.at(-1) ?? "";
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) return code % 28;
  if (/\d/.test(last)) return [21, 8, 0, 16, 0, 0, 1, 8, 8, 0][Number(last)]!;
  if (/[lr]/i.test(last)) return 8;
  return /[mn]/i.test(last) ? 16 : 0;
}

export const josa = (word: string, withFinal: string, withoutFinal: string) => (finalSound(word) ? withFinal : withoutFinal);

export function toward(word: string): string {
  const sound = finalSound(word);
  return sound === 0 || sound === 8 ? "로" : "으로";
}
