const COUNT_WORDS = ["영", "한", "두", "세", "네", "다섯", "여섯"] as const;

export const countWord = (count: number) => COUNT_WORDS[count] ?? String(count);

export const koreanDate = (date: string) => `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일${date.slice(10)}`;

export const percentText = (fraction: number) => `${Number((Math.abs(fraction) * 100).toFixed(1)).toLocaleString("ko-KR")}%`;

export const signedPercentText = (fraction: number) => `${fraction < 0 ? "−" : "+"}${percentText(fraction)}`;
