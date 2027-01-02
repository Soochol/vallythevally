import type { Bar } from "../../src/api/generated/Bar";
import type { CompanyFigures } from "../../src/api/generated/CompanyFigures";
import type { CompanyInventory } from "../../src/api/generated/CompanyInventory";
import type { CompanyFiguresPage } from "../../src/api/generated/CompanyFiguresPage";
import type { FinancialPoint } from "../../src/api/generated/FinancialPoint";
import type { Fundamentals } from "../../src/api/generated/Fundamentals";
import type { InvestorDay } from "../../src/api/generated/InvestorDay";
import type { InvestorNetSharesDay } from "../../src/api/generated/InvestorNetSharesDay";
import type { StockBusiness } from "../../src/api/generated/StockBusiness";
import type { StockFact } from "../../src/api/generated/StockFact";
import type { StockStory } from "../../src/api/generated/StockStory";
import type { StockStoryAnswer } from "../../src/api/generated/StockStoryAnswer";
import type { Scenario } from "../harness";
import { seedHeatmapThemes } from "./heatmap-data";

export const STOCK = "005930";
const DAY_SECONDS = 86_400;
const LAST_DAY = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const FIVE_YEARS_OF_WEEKDAYS = 1_300;

const isWeekday = (t: number): boolean => ![0, 6].includes(new Date((t + 9 * 3_600) * 1000).getUTCDay());

const WEEKDAYS: readonly number[] = Array.from({ length: Math.ceil((FIVE_YEARS_OF_WEEKDAYS * 7) / 5) }, (_, back) => LAST_DAY - back * DAY_SECONDS).filter(isWeekday).slice(0, FIVE_YEARS_OF_WEEKDAYS).toReversed();

function dailyBars(symbol: string): readonly Bar[] {
  const slope = (Number(symbol.replace(/\D/g, "")) % 7) - 2;
  return WEEKDAYS.map((t, index) => {
    const c = Math.round(60_000 + 12_000 * Math.sin(index / 130) + 2_500 * Math.sin(index / 9) + (index * slope * 6));
    return { t, o: c, h: c + 500, l: c - 500, c, v: 1_000_000 + index };
  });
}

export const STORY: StockStory = {
  code: STOCK,
  name: "삼성전자",
  date: "2026-11-09",
  type: "숫자가 받쳐 주는 상승",
  title: "HBM 공급이 늘면서 분기 이익이 다시 커졌습니다",
  lead: "3분기 영업이익은 1년 전보다 늘었습니다. 다만 늘어난 이익이 내년까지 이어질지는 공급 계약에 달려 있습니다.",
  why: null,
  yearScenes: [],
  fiveYearScenes: [],
  questions: [],
  up: [
    { title: "HBM 공급 계약을 맺었다", text: "11월 5일 고객사와 공급 계약을 맺었다고 알렸습니다.", status: "확인됨", sources: ["N1", "D1"] },
    { title: "분기 이익이 늘었다", text: "3분기 영업이익이 2분기보다 늘었습니다.", status: "확인됨", sources: ["F4"] },
  ],
  down: [
    { title: "외국인이 팔았다", text: "10월 20일부터 외국인이 순매도로 돌아섰습니다.", status: "확인됨", sources: ["N2"] },
    { title: "경쟁사가 공장을 늘린다", text: "내년 공급이 늘어날 수 있다는 보도가 나왔습니다.", status: "전망", sources: ["N3"] },
  ],
  events: [
    { date: "2026-10-20", text: "외국인 순매도가 이어지며 내렸습니다.", direction: "down", sources: ["N2"] },
    { date: "2026-11-05", text: "HBM 공급 계약 소식에 올랐습니다.", direction: "up", sources: ["N1"] },
  ],
  watch: [
    { when: "2027년 1월 말", title: "4분기 실적", text: "영업이익이 3분기보다 늘었는지 봅니다.", sources: ["F4"] },
    { when: "날짜 미정", title: "추가 공급 계약", text: "계약 규모와 기간을 확인합니다.", sources: ["N1"] },
    { when: "2027년 3월", title: "정기 주주총회", text: "남은 주주환원을 어떻게 나눌지 정합니다.", sources: ["D1"] },
  ],
  breaks: ["분기 영업이익이 3분기보다 줄어들 때", "공급 계약이 취소되거나 미뤄질 때"],
  sources: [
    { id: "F4", kind: "fact", label: "영업이익", date: null, press: null, article: null },
    { id: "N1", kind: "article", label: "삼성전자, HBM 공급 계약 체결", date: "2026-11-05", press: "합성일보", article: { date: "2026-11-05", seq: "0001", pressCode: "01", categoryCode: "10" } },
    { id: "N2", kind: "article", label: "외국인, 반도체 순매도", date: "2026-10-20", press: "합성경제", article: { date: "2026-10-20", seq: "0002", pressCode: "02", categoryCode: "10" } },
    { id: "N3", kind: "article", label: "경쟁사, 메모리 공장 증설", date: "2026-10-31", press: "합성신문", article: { date: "2026-10-31", seq: "0004", pressCode: "04", categoryCode: "10" } },
    { id: "D1", kind: "filing", label: "단일판매·공급계약체결", date: "2026-11-05", press: "코스피공시", article: { date: "2026-11-05", seq: "0003", pressCode: "03", categoryCode: "20" } },
  ],
};

export const SCENED_STORY: StockStory = {
  ...STORY,
  why: "이익은 메모리 값이 올라 늘었고 주가도 공급 계약 소식에 함께 올랐습니다.",
  yearScenes: [
    { from: "2025-11-10", name: "공급 기대", title: "처음에는 공급이 늘 것이라는 기대가 컸습니다", happened: "고객사 시험을 통과했다는 보도가 나왔습니다.", thought: "새 메모리로 더 벌겠다", sources: ["N1"] },
    { from: "2026-04-01", name: "경쟁 걱정", title: "그러다 경쟁사가 공장을 늘린다는 소식이 나왔습니다", happened: "경쟁사가 새 공장을 짓겠다고 밝혔습니다.", thought: "공급이 너무 많아지겠다", sources: ["N3"] },
    { from: "2026-08-03", name: "계약 확인", title: "이후 공급 계약이 확인됐습니다", happened: "11월 5일 공급 계약을 공시했습니다.", thought: "기대가 숫자로 나온다", sources: ["N1", "D1"] },
  ],
  fiveYearScenes: [
    { from: "2022-01-03", name: "업황 둔화", title: "메모리 값이 내리며 이익이 줄었습니다", happened: "2023년에는 한 해 적자를 냈습니다.", thought: "바닥을 알 수 없다", sources: ["N2"] },
    { from: "2024-01-02", name: "회복", title: "이후 이익이 다시 늘었습니다", happened: "분기 영업이익이 이어서 늘었습니다.", thought: "좋은 때가 돌아왔다", sources: ["N1"] },
  ],
  questions: [
    { title: "4분기 이익", when: "2027년 1월 말", due: null, answeredBy: null, known: "3분기 영업이익은 107.4조원입니다.", unknown: "4분기에도 늘었는지는 아직 발표되지 않았습니다.", sources: ["F4"] },
    { title: "추가 공급 계약", when: "날짜 미정", due: null, answeredBy: null, known: "11월 5일 첫 계약을 맺었습니다.", unknown: "다음 계약의 규모는 알려지지 않았습니다.", sources: ["N1"] },
  ],
  up: [], down: [], events: [], watch: [], breaks: [],
};

const FACTS: Fundamentals = {
  symbol: STOCK, marketCap: 418_500_000_000_000, listedShares: 5_846_279_000, per: 28.51, pbr: 2.92, roe: 10.9, eps: 2_500, bps: 24_000,
  foreignExhaustionRate: 45.9, creditRate: 0.32, high52w: 100_000, low52w: 50_000, upperLimit: 91_000, lowerLimit: 49_000,
};

const REPORTS = ["11013", "11012", "11014", "11011"] as const;

const point = (businessYear: number, quarter: number, value: number): FinancialPoint => ({ businessYear, reportCode: REPORTS[quarter - 1]!, status: "available", reason: null, value, reportedValue: value, period: null, priceBucket: null, basis: null, currency: "KRW", inputs: [] });

const QUARTER_PROFITS = [0.6, 0.7, 2.4, 2.8, 6.6, 10.4, 9.2, 6.5, 6.7, 4.7, 12.2, 20.1, 57.2, 89.5, 107.4];
const YEAR_PROFITS = [[2021, 51.6], [2022, 43.4], [2023, -6.6], [2024, 32.7], [2025, 43.6]] as const;

const ANNOUNCED = ["04-07", "07-07", "10-08"] as const;
const DISCLOSED = ["05-15", "08-14", "11-05"] as const;

const inventoryOf = (year: number, quarter: number, index: number): CompanyInventory => {
  const chips = { finished: 7e12, inProgress: (18 + index) * 1e12, materials: 4e12, other: 0 };
  const phones = { finished: 8e12, inProgress: 1e12, materials: 15e12, other: 0 };
  const whole = { finished: 15e12, inProgress: (19 + index) * 1e12, materials: 19e12, other: 0 };
  return { year, quarter, whole, segments: [{ name: "반도체 부문", parts: chips }, { name: "휴대폰 부문", parts: phones }] };
};

const figuresOf = (year: number, quarter: number | null, profit: number): CompanyFigures => ({
  year, quarter,
  announcedAt: quarter === null || quarter === 4 ? `${year + 1}-01-08` : `${year}-${ANNOUNCED[quarter - 1]!}`,
  disclosedAt: quarter === null || quarter === 4 ? `${year + 1}-03-12` : `${year}-${DISCLOSED[quarter - 1]!}`,
  operatingCashFlow: (profit + 8) * 1e12,
  capitalSpending: 12e12,
  dividendsPaid: 2.5e12,
  treasuryPurchases: year === 2026 ? 3e12 : 0,
  ownerProfit: profit * 0.8e12,
  ownerEquity: (350 + year - 2023) * 1e12,
});

const investorNet = (index: number) => ({ individual: 400_000 - index * 3_000, foreign: index * 2_500 - 420_000, institution: 30_000 + index * 2_000 });
const REST = { financialInvestment: 0, insurance: 0, investmentTrust: 0, otherFinancial: 0, bank: 0, pensionFund: 0, privateFund: 0, government: 0, otherCorporation: 0 };
const INVESTOR_DATES = WEEKDAYS.slice(-245).map((t) => new Date((t + 9 * 3_600) * 1000).toISOString().slice(0, 10));

const symbolRead = (name: string) => (url: URL): boolean => url.pathname === `/api/symbols/${STOCK}/${name}`;

export const OLDER_STORIES: readonly StockStory[] = [
  { ...STORY, date: "2026-11-02", type: "이익은 느는데 외면받음", title: "이익은 늘었지만 외국인이 팔고 있습니다", lead: "10월 말까지 외국인 순매도가 이어졌습니다.", events: STORY.events.slice(0, 1) },
  { ...STORY, date: "2026-10-26", type: "방향을 찾는 중", title: "3분기 실적 발표를 기다리고 있습니다", lead: "실적이 나오기 전까지 주가가 좁게 움직였습니다.", events: [] },
];

export const BUSINESS: StockBusiness = {
  line: "메모리 반도체와 가전을 만들어 파는 회사입니다", receiptNo: "20260310000001", year: 2025, quarter: 4, basis: "segment", overlaps: true,
  parts: [
    { name: "반도체", about: "메모리", share: 0.65, amount: 216e12, before: 180e12 },
    { name: "가전", about: "TV, 냉장고", share: 0.346, amount: 115e12, before: null },
    { name: "기타", about: "", share: 0.004, amount: 1.3e12, before: null },
  ],
};

export function serveStockPage(scenario: Scenario, story: StockStory | null, older: readonly StockStory[] = [], after: Partial<Pick<CompanyFiguresPage, "announcedProfits" | "filings">> = {}, facts: readonly StockFact[] = [], business: StockBusiness | null = null): void {
  const stories = story === null ? [] : [story, ...older];
  scenario.on(symbolRead("story"), (request) => {
    const wanted = new URL(request.url()).searchParams.get("date");
    return { body: { business, story: stories.find(({ date }) => wanted === null || date <= wanted) ?? null, editions: stories.map(({ date, title }) => ({ date, title })), facts: [...facts] } satisfies StockStoryAnswer };
  });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D", (request) => {
    const params = new URL(request.url()).searchParams;
    const symbol = params.get("symbol")!;
    const before = Number(params.get("before") ?? Infinity);
    const older = dailyBars(symbol).filter(({ t }) => t < before);
    const bars = older.slice(-Number(params.get("limit") ?? 500));
    return { body: { symbol, venue: params.get("venue"), period: "D", bars, current: null, nextBefore: bars.length < older.length ? bars[0]!.t : null, seq: null } };
  });
  scenario.on(symbolRead("day-summary"), (request) => ({ body: { symbol: STOCK, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", price: 71_600, previousClose: 70_200, open: 70_200, high: 72_000, low: 70_000, volume: 1_000, tradeValueWon: 71_600_000, t: LAST_DAY + 10 * 3_600 } }));
  scenario.reply(symbolRead("fundamentals"), { body: FACTS });
  scenario.on(symbolRead("financials"), (request) => {
    const quarterly = new URL(request.url()).searchParams.get("period") === "Q";
    const profits = quarterly ? QUARTER_PROFITS.map((value, index) => point(2023 + Math.floor(index / 4), (index % 4) + 1, value * 1e12)) : YEAR_PROFITS.map(([year, value]) => point(year, 4, value * 1e12));
    return {
      body: {
        symbol: STOCK, period: quarterly ? "Q" : "Y", status: "ready", reason: null, failure: null, corpCode: null, fiscalMonth: 12, shareClass: null, shareClassReason: null, lastCheckedAt: null, lastAttemptAt: null, disclosureFailure: null, refreshVersion: 0, disclosureVersion: 0, latestCorrections: false,
        progress: { total: 0, completed: 0, failed: 0, pending: 0 },
        series: [{ metric: "operating_income", points: profits }, { metric: "revenue", points: profits.map((profit) => ({ ...profit, value: 80e12 })) }, { metric: "debt_ratio", points: quarterly ? [point(2026, 3, 27.4)] : [] }],
      },
    };
  });
  scenario.reply(symbolRead("move-reasons/history"), { body: { symbol: STOCK, days: [] } });
  scenario.reply(symbolRead("company-figures"), {
    body: {
      symbol: STOCK,
      announcedProfits: [],
      filings: [],
      ...after,
      restated: [],
      shareCount: 5_846_279_000,
      quarters: QUARTER_PROFITS.map((profit, index) => figuresOf(2023 + Math.floor(index / 4), (index % 4) + 1, profit)),
      years: YEAR_PROFITS.map(([year, profit]) => figuresOf(year, null, profit)),
      inventories: QUARTER_PROFITS.map((_, index) => inventoryOf(2023 + Math.floor(index / 4), (index % 4) + 1, index)),
    } satisfies CompanyFiguresPage,
  });
  const history = { symbol: STOCK, from: INVESTOR_DATES[0]!, to: "2026-11-09", coverage: { kind: "whole_range" }, source: "kiwoom", skippedDays: [], undatedRows: [] };
  scenario.reply(symbolRead("investor-days"), { body: { ...history, unit: "amount", days: INVESTOR_DATES.map((day, index): InvestorDay => ({ day, closeWon: 70_000, changeRateBp: 0, volume: 1, turnoverMillionWon: 1, domesticForeign: 0, ...REST, ...investorNet(index) })) } });
  scenario.reply(symbolRead("investor-net-shares"), { body: { ...history, days: INVESTOR_DATES.map((day, index): InvestorNetSharesDay => ({ day, ...REST, ...investorNet(index) })) } });
  scenario.reply(symbolRead("foreign-holdings"), { body: { ...history, days: INVESTOR_DATES.map((day, index) => ({ day, shares: 1_000, weightPct: 50 + index / 100 })) } });
  seedHeatmapThemes(scenario, { [STOCK]: { rate: 2, traded: 900_000 }, "000660": { rate: 3, traded: 800_000 } });
}
