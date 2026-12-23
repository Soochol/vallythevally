export function sampleRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

export const formatWhole = (value: number): string => Math.round(value).toLocaleString("ko-KR");

export const SAMPLE_STOCKS: readonly { readonly name: string; readonly price: string; readonly change: string }[] = [
  { name: "삼성전자", price: "182,400", change: "-0.54%" },
  { name: "SK하이닉스", price: "1,187,000", change: "+0.42%" },
  { name: "LG에너지솔루션", price: "350,500", change: "-0.85%" },
  { name: "삼성바이오로직스", price: "1,437,000", change: "+2.13%" },
  { name: "현대차", price: "317,000", change: "+0.96%" },
  { name: "기아", price: "109,400", change: "-0.27%" },
  { name: "KB금융", price: "142,300", change: "+2.08%" },
  { name: "NAVER", price: "241,000", change: "+1.05%" },
  { name: "두산에너빌리티", price: "88,700", change: "+10.21%" },
  { name: "셀트리온", price: "178,900", change: "-1.32%" },
  { name: "카카오", price: "61,200", change: "+0.33%" },
  { name: "한화오션", price: "119,800", change: "+3.41%" },
  { name: "HMM", price: "21,350", change: "-0.47%" },
  { name: "삼양식품", price: "1,284,000", change: "+2.52%" },
];

export const SAMPLE_THEMES: readonly { readonly name: string; readonly change: string }[] = [
  { name: "HBM", change: "+3.41%" },
  { name: "원전", change: "+2.96%" },
  { name: "조선", change: "+2.52%" },
  { name: "방산", change: "+2.08%" },
  { name: "전력기기", change: "+1.05%" },
  { name: "로봇", change: "+0.42%" },
  { name: "바이오", change: "-0.27%" },
  { name: "화장품", change: "-0.47%" },
  { name: "2차전지", change: "-0.85%" },
  { name: "엔터", change: "-1.32%" },
];

export const SAMPLE_NEWS: readonly { readonly title: string; readonly at: string }[] = [
  { title: "차세대 메모리 양산 일정 공개", at: "10:31" },
  { title: "반도체 장비 수주 공시 잇따라", at: "10:12" },
  { title: "외국인, 전기전자 업종 순매수", at: "09:58" },
  { title: "코스피 장 초반 상승 출발", at: "09:04" },
  { title: "오늘의 주요 공시", at: "08:40" },
  { title: "아시아 증시 개장 전 점검", at: "08:15" },
];

export const SAMPLE_INVESTORS = ["외국인", "기관", "개인", "연기금", "투신", "사모", "보험", "은행", "기타법인"] as const;
export const SAMPLE_BROKERS = ["창구 1", "창구 2", "창구 3", "창구 4", "창구 5", "창구 6", "창구 7", "창구 8", "창구 9"] as const;