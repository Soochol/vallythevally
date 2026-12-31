import type { MarketBrief } from "../../src/api/generated/MarketBrief";
import type { MarketBriefs } from "../../src/api/generated/MarketBriefs";
import type { Scenario } from "../harness";

export const BRIEF_DAY = "2026-11-09";
export const EARLIER_BRIEF_DAY = "2026-11-06";

const said = (text: string, ...sources: string[]) => ({ text, sources });
const source = (id: string, label: string, press: string, time: string, date = BRIEF_DAY) => ({ id, label, date, time, press, article: { date, seq: id, pressCode: "01", categoryCode: "02" } });
const lines = [said("합성전자는 1.20% 올랐습니다.", "N1"), said("외국인은 1,200억원을 샀습니다."), said("합성 지표가 나왔습니다.", "N2")];
const sources = [source("N1", "합성전자, 공급 계약 체결", "합성일보", "09:12"), source("N2", "합성 지표 발표", "합성경제", "20:20", EARLIER_BRIEF_DAY)];
const schedule = [
  { day: "2026-11-09", time: "08:00", name: "10월 합성물가", region: "한국", major: true },
  { day: "2026-11-11", time: "휴장", name: "합성의 날", region: "미국", major: false },
  { day: "2026-11-17", time: "미정", name: "10월 합성수출", region: "한국", major: false },
];
const usStocks = [{ name: "합성반도체", percent: -1.94 }, { name: "합성소프트", percent: 0.52 }];

export const MORNING: MarketBrief = {
  date: BRIEF_DAY, headline: "합성 반도체지수가 내리고 유가는 올랐다", lines, sources,
  board: {
    slot: "06", session: "2026-11-06", overnight: false, us: said("합성500은 0.34% 내렸습니다.", "N2"),
    gauges: [
      { name: "합성500", unit: "index", value: 7393.4, change: -0.34 }, { name: "미국 10년 금리", unit: "yield", value: 4.06, change: 0.03 },
      { name: "원/달러", unit: "won", value: 1337.14, change: 0.29 }, { name: "유가(WTI)", unit: "dollar", value: 78.93, change: 1.2 },
    ],
    sectors: [{ name: "반도체", percent: -0.7, stocks: usStocks }], standouts: [{ name: "우주", percent: -4.78, stocks: usStocks }, { name: "양자", percent: 3.23, stocks: usStocks }],
    movers: [{ name: "합성바이오", percent: 6.89, ...said("소송에서 이겼다고 보도됐습니다.", "N2") }],
    news: [{ text: "합성 정부가 새 규정을 내놓았습니다.", theme: "합성테마", source: "N2" }],
    linked: [{ title: "메모리", news: "공급이 늘어난다는 소식입니다.", also: "간밤 합성반도체는 1.94% 내렸습니다.", stocks: [{ code: "005930", name: "삼성전자", percent: 1.34 }], sources: ["N2"] }],
    schedule,
  },
};

export const CLOSING: MarketBrief = {
  date: BRIEF_DAY, headline: "코스피는 내리고 코스닥은 올랐다", lines, sources,
  board: {
    slot: "16", flow: said("코스피는 내내 약했습니다."),
    kospi: { level: 5177.8, percent: -1.16, rising: 548, falling: 318, upperLimit: 0, path: [[540, -1.45], [700, -1.92], [930, -1.16]] },
    kosdaq: { level: 779.11, percent: 2.27, rising: 1191, falling: 475, upperLimit: 10, path: [[540, -0.38], [700, 1.1], [930, 2.27]] },
    investors: [{ minute: 540, foreignEok: -100, institutionEok: 50 }, { minute: 930, foreignEok: -4798, institutionEok: -11266 }],
    events: [{ time: "08:30", ...said("장이 열리기 전 소식입니다.", "N1") }, { time: "09:12", ...said("합성전자의 계약이 보도됐습니다.", "N1") }, { time: "11:40", ...said("코스피가 그날 가장 낮았습니다.") }],
    reasons: [{ theme: "합성보안", percent: 6.44, rising: 17, falling: 2, total: 19, ...said("해킹 소식이 잇따랐다고 보도됐습니다.", "N1") }, { theme: "합성메모리", percent: -2.81, rising: 0, falling: 4, total: 4, ...said("미국 반도체주가 약했습니다.") }],
    cooled: said("합성인증은 21.33%까지 올랐다가 식었습니다."), cooledStocks: [{ code: "035720", name: "카카오", high: 21.33, close: 6.07 }],
  },
};

export const EVENING: MarketBrief = {
  date: BRIEF_DAY, headline: "마감 뒤 합성전자가 장비를 사기로 했다", lines, sources,
  board: {
    slot: "20", streak: said("화학은 6일째 올랐습니다."), evening: said("삼성전자는 저녁에 낙폭을 줄였습니다."), flows: said("개인이 코스피를 샀습니다."), next: said("11일에 합성의 날이 있습니다."),
    streaks: [{ theme: "화학", days: 6, percent: 10.16, daily: [-0.7, 1.2, 0.4, 0.9, 1.5, 0.8, 0.7, 2.8, 2.5, 1.7] }], turned: [{ theme: "방산", before: 6.18, now: -0.11, daily: [null, 1.2, 0.4, 0.9, 1.5, 0.8, 0.7, 2.8, 6.18, -0.11] }],
    eveningStocks: [{ code: "005930", name: "삼성전자", close: -2.76, evening: -2.54 }],
    totals: [{ market: "kospi", individualEok: 16003, foreignEok: -4798, institutionEok: -11266 }, { market: "kosdaq", individualEok: -3280, foreignEok: 857, institutionEok: 2194 }],
    foreignBuying: [{ name: "카카오", days: 8, netEok: 455.41 }], institutionBuying: [{ name: "LG화학", days: 16, netEok: 1944.82 }],
    filings: [{ text: "합성전자, 장비 9조원어치 취득 결정", theme: "합성메모리", source: "N1" }], news: [{ text: "합성 정책이 나왔습니다.", theme: null, source: "N2" }], schedule,
  },
};

const DAYS: Readonly<Record<string, MarketBriefs>> = {
  [BRIEF_DAY]: { date: BRIEF_DAY, previous: EARLIER_BRIEF_DAY, next: null, briefs: [MORNING, CLOSING, EVENING] },
  [EARLIER_BRIEF_DAY]: { date: EARLIER_BRIEF_DAY, previous: null, next: BRIEF_DAY, briefs: [{ ...EVENING, date: EARLIER_BRIEF_DAY, headline: "금요일 시황" }] },
};

export function serveBriefs(scenario: Scenario): void {
  scenario.on((url) => url.pathname === "/api/market-briefs", (request) => ({ body: DAYS[new URL(request.url()).searchParams.get("date") ?? BRIEF_DAY] }));
}
