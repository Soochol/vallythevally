const COUNT_WORDS = ["영", "한", "두", "세", "네", "다섯", "여섯"] as const;

export const countWord = (count: number) => COUNT_WORDS[count] ?? String(count);

export function withAnd(word: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return `${word}${code >= 0 && code <= 11171 && code % 28 !== 0 ? "과" : "와"}`;
}

export const percentText = (fraction: number) => `${Number((Math.abs(fraction) * 100).toFixed(1)).toLocaleString("ko-KR")}%`;

export const signedPercentText = (fraction: number) => `${fraction < 0 ? "−" : "+"}${percentText(fraction)}`;
