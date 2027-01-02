import type { MarketBrief } from "../../src/api/generated/MarketBrief";
import type { MarketBriefs } from "../../src/api/generated/MarketBriefs";
import type { Scenario } from "../harness";

export const BRIEF_DAY = "2026-11-09";
export const EARLIER_BRIEF_DAY = "2026-11-06";

const said = (text: string, ...sources: string[]) => ({ text, sources });
const source = (id: string, label: string, press: string, time: string, date = BRIEF_DAY) => ({ id, label, date, time, press, article: { date, seq: id, pressCode: "01", categoryCode: "02" } });
const summary = said("합성전자는 1.20% 올랐고 외국인은 1,200억원을 샀습니다.", "N1");
const sources = [source("N1", "합성전자, 공급 계약 체결", "합성일보", "09:12"), source("N2", "합성 지표 발표", "합성경제", "20:20", EARLIER_BRIEF_DAY),
  { id: "N3", label: "Synthetic Metals Jump", date: BRIEF_DAY, time: "05:31", press: "합성타임스", article: { link: "https://example.com/metals" } }];
const schedule = [
  { day: "2026-11-10", time: "08:00", name: "10월 합성물가", region: "한국", major: true },
  { day: "2026-11-11", time: "휴장", name: "합성의 날", region: "미국", major: false },
  { day: "2026-11-17", time: "미정", name: "10월 합성수출", region: "한국", major: false },
];

const samsung = { code: "005930", name: "삼성전자", percent: 1.34, evening: null };
const samsungEvening = { ...samsung, evening: 2.05 };
const rest = [{ title: "합성 정책", ...said("새 규정 발표", "N2"), stocks: [] }];
const company = [{ title: "삼성전자", ...said("합성 공사 2조원 수주", "N1"), stocks: [samsung] }, { title: "합성건설", ...said("합성 소송 합의", "N2"), stocks: [] }];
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
      { name: "합성500", unit: "index", value: 7393.4, change: -0.34, chart: { opened: 1410, path: [[0, 0.1], [200, -0.6], [390, -0.34]], settled: false } },
      { name: "미국 10년 금리", unit: "yield", value: 4.06, change: 0.03, chart: { opened: 1410, path: [[0, 4.02], [320, 4.06]], settled: false } },
      { name: "원/달러", unit: "won", value: 1337.14, change: 0.29, chart: null },
      { name: "유가(WTI)", unit: "dollar", value: 78.93, change: 1.2, chart: { opened: 480, path: [[0, 0.2], [240, 2.5], [1320, 1.4]], settled: true } },
    ],
    story: [
      { when: "장 전", title: "합성 금속 관세가 먼저 나왔습니다", ...said("합성 정부가 관세를 정했습니다.", "N2"), figures: [{ name: "합성금속", kind: "change", value: 10.11 }], abroad: [said("예고 없던 발표였다고 전했습니다.", "N3")] },
      { when: "02:50", title: "그날 가장 낮은 값까지 밀렸습니다", ...said("금리 상승이 부담으로 꼽혔습니다.", "N2"), figures: [{ name: "S&P500 저점", kind: "change", value: -0.6 }, { name: "10년 금리", kind: "level", value: 4.06 }], abroad: [] },
    ],
    linked: [{ title: "전선", ...said("합성 금속이 전선의 재료입니다.", "N2"), us: [{ name: "합성금속", kind: "change", value: 10.11 }], stocks: [samsung] }],
    company, rest, schedule,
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
      beats: [{ time: "09:12", ...said("합성전자의 계약이 보도됐습니다.", "N1") }, { time: "13:40", ...said("합성 규제 완화 소식에 바이오가 올랐습니다.", "N2") }],
      turns: [{ time: "11:40", name: "코스피", percent: -1.92, low: true, foreignEok: -3200, institutionEok: -7309 }],
      supply: [{ name: "외국인", path: [[0, -700], [160, -3200], [390, -4798]] }, { name: "기관", path: [[0, -700], [160, -7309], [390, -11266]] }],
    },
    issues, company,
    themes: {
      risen: [{ name: "합성보안", percent: 6.44, rising: 17, total: 19, ...said("합성 해킹 소식", "N1") }, { name: "합성화학", percent: 2.1, rising: 4, total: 6, text: null, sources: [] }],
      fallen: [{ name: "합성메모리", percent: -2.81, rising: 0, total: 4, text: null, sources: [] }],
    },
    leaders: [{ market: "코스피", investor: "외국인", bought: [{ code: "035720", name: "카카오", netEok: 172.42 }], sold: [{ code: "005930", name: "삼성전자", netEok: -609.1 }] }],
    surges: [{ code: "000660", name: "SK하이닉스", high: 27.5, percent: 24.01, ...said("해킹 소식에 보안주 강세", "N1") }, { code: "035420", name: "NAVER", high: 21.74, percent: 21.74, text: null, sources: [] }, { code: "035720", name: "카카오", high: 21.33, percent: 6.07, text: null, sources: [] }],
  },
};

export const EVENING: MarketBrief = {
  date: BRIEF_DAY, headline: "마감 뒤 합성전자가 장비를 사기로 했다", summary, sources,
  board: {
    slot: "20", lead: [samsungEvening], issues: issues.map((issue) => ({ ...issue, stocks: issue.stocks.map(() => samsungEvening) })),
    rest: [{ name: "주의할 일", notes: [{ title: "합성건설", ...said("합성 어음 44억원 부도", "N2"), stocks: [] }] }, { name: "계약·투자", notes: [{ title: "삼성전자", ...said("합성 장비 공급계약", "N1"), stocks: [samsungEvening] }] }],
    streaks: [{ theme: "화학", days: 6, percent: 10.16 }], turned: [{ theme: "방산", before: 6.18, now: -0.11 }],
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
