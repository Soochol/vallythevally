import type { MarketBrief } from "../../src/api/generated/MarketBrief";
import type { MarketBriefs } from "../../src/api/generated/MarketBriefs";
import type { Scenario } from "../harness";

export const BRIEF_DAY = "2026-11-09";
export const EARLIER_BRIEF_DAY = "2026-11-06";

const said = (text: string, ...sources: string[]) => ({ text, sources });
const source = (id: string, label: string, press: string, time: string, date = BRIEF_DAY) => ({ id, label, date, time, press, article: { date, seq: id, pressCode: "01", categoryCode: "02" } });
const summary = said("합성전자는 1.20% 올랐고 외국인은 1,200억원을 샀습니다.", "N1");
const sources = [source("N1", "합성전자, 공급 계약 체결", "합성일보", "09:12"), source("N2", "합성 지표 발표", "합성경제", "20:20", EARLIER_BRIEF_DAY)];
const schedule = [
  { day: "2026-11-10", time: "08:00", name: "10월 합성물가", region: "한국", major: true },
  { day: "2026-11-11", time: "휴장", name: "합성의 날", region: "미국", major: false },
  { day: "2026-11-17", time: "미정", name: "10월 합성수출", region: "한국", major: false },
];
const usStocks = [{ name: "합성반도체", percent: -1.94 }, { name: "합성소프트", percent: 0.52 }];

const samsung = { code: "005930", name: "삼성전자", percent: 1.34 };
const rest = [{ title: "합성 정책", ...said("새 규정 발표", "N2"), themes: [{ name: "합성테마", percent: 5.1 }] }];
const issues = [
  { title: "합성전자 계약", ...said("합성전자가 공급 계약을 맺었다고 공시했습니다.", "N1"), themes: [{ name: "합성메모리", percent: -2.81 }], stocks: [samsung] },
  { title: "합성 규제 완화", ...said("규제 완화가 까닭으로 꼽혔습니다.", "N2"), themes: [], stocks: [] },
  { title: "합성 지표 발표", ...said("지표가 석 달 만에 늘었습니다.", "N2"), themes: [], stocks: [] },
];

export const MORNING: MarketBrief = {
  date: BRIEF_DAY, headline: "합성 반도체지수가 내리고 유가는 올랐다", summary, sources,
  board: {
    slot: "06", session: "2026-11-06", overnight: false, priced: "2026-11-06",
    gauges: [
      { name: "합성500", unit: "index", value: 7393.4, change: -0.34 }, { name: "미국 10년 금리", unit: "yield", value: 4.06, change: 0.03 },
      { name: "원/달러", unit: "won", value: 1337.14, change: 0.29 }, { name: "유가(WTI)", unit: "dollar", value: 78.93, change: 1.2 },
    ],
    why: [{ title: "오른 국채 금리", ...said("금리 상승이 부담으로 꼽혔습니다.", "N2"), us: usStocks }],
    linked: [{ title: "메모리 반도체", ...said("합성반도체가 내렸습니다.", "N2"), us: usStocks, stocks: [samsung] }],
    flow: {
      opened: 1410, lines: [{ name: "합성500", percent: -0.34, path: [[0, 0.1], [200, -0.6], [390, -0.34]] }, { name: "합성반도체지수", percent: -1.94, path: [[0, -0.5], [200, -2.2], [390, -1.94]] }],
      beats: [{ time: "23:30", ...said("조용히 출발했습니다.") }, { time: "02:50", ...said("그날 가장 낮은 값까지 밀렸습니다.", "N2") }, { time: "06:00", ...said("일부를 되찾고 마쳤습니다.") }],
    },
    sectors: [{ name: "반도체", percent: -0.7, stocks: usStocks }], standouts: [{ name: "우주", percent: -4.78, stocks: usStocks }, { name: "양자", percent: 3.23, stocks: usStocks }],
    voices: [{ name: "홍길동", firm: "합성증권", ...said("금리를 눈여겨본다고 말했습니다.", "N2") }], rest, schedule,
  },
};

export const CLOSING: MarketBrief = {
  date: BRIEF_DAY, headline: "코스피는 내리고 코스닥은 올랐다", summary, sources,
  board: {
    slot: "16",
    kospi: { level: 5177.8, percent: -1.16, rising: 548, falling: 318, upperLimit: 0, individualEok: 16003, foreignEok: -4798, institutionEok: -11266 },
    kosdaq: { level: 779.11, percent: 2.27, rising: 1191, falling: 475, upperLimit: 10, individualEok: -3280, foreignEok: 857, institutionEok: 2194 },
    flow: {
      opened: 540, lines: [{ name: "코스피", percent: -1.16, path: [[0, -1.45], [160, -1.92], [390, -1.16]] }, { name: "코스닥", percent: 2.27, path: [[0, -0.38], [160, 1.1], [390, 2.27]] }],
      beats: [{ time: "09:12", ...said("합성전자의 계약이 보도됐습니다.", "N1") }, { time: "11:40", ...said("코스피가 그날 가장 낮았습니다.") }, { time: "15:30", ...said("코스닥은 가장 높은 값으로 마쳤습니다.") }],
    },
    issues, rest,
    surges: [{ code: "000660", name: "SK하이닉스", percent: 24.01, ...said("해킹 소식에 보안주 강세", "N1") }, { code: "035420", name: "NAVER", percent: 21.74, text: null, sources: [] }],
    cooledStocks: [{ code: "035720", name: "카카오", high: 21.33, close: 6.07 }],
  },
};

export const EVENING: MarketBrief = {
  date: BRIEF_DAY, headline: "마감 뒤 합성전자가 장비를 사기로 했다", summary, sources,
  board: {
    slot: "20", issues, rest, streaks: [{ theme: "화학", days: 6, percent: 10.16 }], turned: [{ theme: "방산", before: 6.18, now: -0.11 }],
    foreignBuying: [{ name: "카카오", days: 8, netEok: 455.41 }], institutionBuying: [{ name: "LG화학", days: 16, netEok: 1944.82 }],
    eveningStocks: [{ code: "000660", name: "SK하이닉스", close: -2.76, evening: -2.54 }], schedule,
  },
};

const DAYS: Readonly<Record<string, MarketBriefs>> = {
  [BRIEF_DAY]: { date: BRIEF_DAY, previous: EARLIER_BRIEF_DAY, next: null, briefs: [MORNING, CLOSING, EVENING] },
  [EARLIER_BRIEF_DAY]: { date: EARLIER_BRIEF_DAY, previous: null, next: BRIEF_DAY, briefs: [{ ...EVENING, date: EARLIER_BRIEF_DAY, headline: "금요일 시황" }] },
};

export function serveBriefs(scenario: Scenario): void {
  scenario.on((url) => url.pathname === "/api/market-briefs", (request) => ({ body: DAYS[new URL(request.url()).searchParams.get("date") ?? BRIEF_DAY] }));
}
