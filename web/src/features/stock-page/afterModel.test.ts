import { describe, expect, test } from "vitest";
import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import type { StockStoryQuestion } from "../../api/generated/StockStoryQuestion";
import { type AfterSpan, answerOf, changedSince, happenedAfter, whenText } from "./afterModel";
import { type Announcement, announcementsOf, quartersKnownOn, withAnnounced } from "./sceneModel";

const SPAN: AfterSpan = { from: "2026-12-01", until: null };
const announced = (date: string, year: number, quarter: number, value: number): Announcement => ({ date, year, quarter, value, before: null });
const ANNOUNCED = [announced("2026-01-08", 2025, 4, 20.1e12), announced("2026-10-08", 2026, 3, 107.4e12), { ...announced("2027-01-08", 2026, 4, 110e12), before: { year: 2025, quarter: 4, value: 20.1e12 } }];
const filing = (date: string, name: string, receiptNo: string, isSubsidiary = false, isCorrection = false) => ({ date, name, receiptNo, isSubsidiary, isCorrection });
const page = (given: Partial<CompanyFiguresPage>): CompanyFiguresPage => ({ symbol: "005930", quarters: [], years: [], inventories: [], announcedProfits: [], filings: [], restated: [], shareCount: null, ...given });
const news = (date: string, reason: string, press = "가나경제", title = reason): MoveReasonHistoryDay => ({ date, moves: [{ direction: "up", peakChangePct: 3, reasons: [{ since: 1, heldSecs: 60, detail: { kind: "news", reason, press, articleTime: "09:10:00", title } }] }] });
const question = (title: string, when: string): StockStoryQuestion => ({ title, when, due: null, answeredBy: null, known: "", unknown: "", sources: [] });

describe("이 글 뒤에 생긴 일", () => {
  test("글을 쓴 날 뒤의 실적과 공시와 뉴스를 최신부터 보인다", () => {
    const figures = page({ filings: [filing("2026-12-01", "소송 제기", "1"), filing("2026-12-09", "공급계약 체결", "2", true), filing("2027-01-08", "잠정실적 발표", "3")] });
    const items = happenedAfter(SPAN, "가나전자", ANNOUNCED, figures, [], [news("2026-12-09", "수출 통제 강화 우려")]);
    expect(items.map(({ date, kind, text, note }) => [date, kind, text, note])).toEqual([
      ["2027-01-08", "실적", "4분기 영업이익 110조", "1년 전 20.1조"],
      ["2026-12-09", "공시", "공급계약 체결", "자회사"],
      ["2026-12-09", "뉴스", "수출 통제 강화 우려", "가나경제"],
    ]);
  });

  test("값만 움직였다는 말과 남의 소식과 테마 묶음과 되풀이한 뉴스는 뺀다", () => {
    const days = [news("2026-12-10", "새 공장 착공"), news("2026-12-09", "새 공장 착공"), news("2026-12-08", "반도체주 약세"), news("2026-12-07", "가나전자와 공급계약"), news("2026-12-04", "해킹 여파", "인포", "오전장★테마동향"), news("2026-12-03", "주식소각 결정", "코스피공시")];
    expect(happenedAfter(SPAN, "가나전자", [], undefined, [], days).map(({ date, text }) => [date, text])).toEqual([["2026-12-09", "새 공장 착공"]]);
  });

  test("읽은 공시는 이름 대신 한 줄로 보이고 정해진 절차는 뺀다", () => {
    const figures = page({ filings: [filing("2026-12-09", "새 시설 투자", "1", false, true), filing("2026-12-08", "자사주 처분 결정", "2"), filing("2026-12-07", "소송 제기", "3")] });
    const items = happenedAfter(SPAN, "가나전자", [], figures, [{ receiptNo: "1", date: "2026-12-09", line: "공장 투자금 446억원으로 늘림", weight: "rewrite" }, { receiptNo: "2", date: "2026-12-08", line: "임직원 보상용 지급", weight: "routine" }], []);
    expect(items.map(({ text, note }) => [text, note])).toEqual([["공장 투자금 446억원으로 늘림", "정정"], ["소송 제기", ""]]);
  });

  test("같은 날 같은 이름의 공시는 내용이 다르면 모두 보이고 같으면 한 번만 보인다", () => {
    const figures = page({ filings: ["1", "2", "3", "4"].map((receiptNo) => filing("2026-12-09", "공급계약 체결", receiptNo)) });
    const items = happenedAfter(SPAN, "가나전자", [], figures, [{ receiptNo: "1", date: "2026-12-09", line: "서식 정정", weight: "routine" }, { receiptNo: "2", date: "2026-12-08", line: "1,200억원 공급계약", weight: "rewrite" }], []);
    expect(items.map(({ receiptNo, text }) => [receiptNo, text])).toEqual([["2", "1,200억원 공급계약"], ["3", "공급계약 체결"]]);
  });

  test("지난 글에는 다음 글을 쓴 날까지만 붙인다", () => {
    expect(happenedAfter({ from: "2026-10-01", until: "2026-12-31" }, "가나전자", ANNOUNCED, undefined, [], []).map(({ date }) => date)).toEqual(["2026-10-08"]);
  });
});

describe("달라진 것", () => {
  test("지난 글과 이 글 사이의 실적과 큰일만 최신부터 셋까지 적는다", () => {
    const fact = (date: string, line: string, weight: "rewrite" | "listed" = "rewrite") => ({ receiptNo: line, date, line, weight });
    const facts = [fact("2026-12-01", "지난 글에 든 일"), fact("2026-12-09", "공급계약"), fact("2026-12-09", "공급계약"), fact("2026-12-10", "작은 일", "listed"), fact("2026-12-11", "합병 결정"), fact("2026-12-12", "공장 중단"), fact("2027-01-09", "이 글 뒤의 일")];
    expect(changedSince({ from: "2026-12-01", until: "2027-01-08" }, ANNOUNCED, facts)).toEqual(["1월 8일 4분기 영업이익 110조", "12월 12일 공장 중단", "12월 11일 합병 결정"]);
    expect(changedSince({ from: "2026-12-01", until: "2026-12-05" }, ANNOUNCED, facts)).toEqual([]);
  });
});

describe("아직 정해지지 않은 것", () => {
  test("글 뒤에 그 분기 실적이 나오면 답을 낸다", () => {
    expect(answerOf(question("4분기 이익", "날짜 미정"), SPAN, ANNOUNCED)).toEqual({ date: "2027-01-08", text: "4분기 영업이익 110조" });
    expect(answerOf(question("4분기 이익", "날짜 미정"), SPAN, ANNOUNCED.slice(0, 2))).toBeNull();
    expect(answerOf(question("추가 공급 계약", "날짜 미정"), SPAN, ANNOUNCED)).toBeNull();
  });

  test("답의 조건을 적은 질문은 제목이 아니라 그 분기로 답을 찾는다", () => {
    const asked = { ...question("메모리 호황", "2027년 1월 초"), due: "2027-01-10", answeredBy: { year: 2026, quarter: 4 } };
    expect(answerOf(asked, SPAN, ANNOUNCED)?.text).toBe("4분기 영업이익 110조");
    expect(answerOf({ ...asked, answeredBy: { year: 2027, quarter: 4 } }, SPAN, ANNOUNCED)).toBeNull();
    expect(whenText(asked, SPAN, [], "2027-01-10")).toBe("2027년 1월 초");
    expect(whenText(asked, SPAN, [], "2027-01-11")).toBe("2027년 1월 초, 예정일이 지났습니다");
  });

  test("날짜를 모르는 실적은 1년 전 발표일을 알리고 지난 예정일은 지났다고 한다", () => {
    const told = (title: string, when: string, today = "2027-01-02") => whenText(question(title, when), SPAN, ANNOUNCED.slice(0, 2), today);
    expect(told("4분기 이익", "날짜 미정")).toBe("1년 전에는 1월 8일에 발표");
    expect(told("유럽 특허 분쟁", "날짜 미정")).toBe("날짜 미정");
    expect(told("자사주 소각", "2026-12-23 예정이었음")).toBe("2026-12-23 예정이었음, 예정일이 지났습니다");
    expect(told("시제품", "2026년 말")).toBe("2026년 말, 예정일이 지났습니다");
    expect(told("남은 주주환원", "2027년 1월 말 이사회")).toBe("2027년 1월 말 이사회");
    expect(told("약값 인하", "2025년 이후")).toBe("2025년 이후");
  });
});

test("보고서가 나오기 전에는 발표한 금액을 쓰고 글 뒤에 발표한 분기는 뺀다", () => {
  const figures = page({ announcedProfits: [{ year: 2026, quarter: 3, announcedAt: "2026-10-08", operatingProfit: 9, receiptNo: "1" }, { year: 2026, quarter: 4, announcedAt: "2027-01-08", operatingProfit: 11, receiptNo: "2" }] });
  const known = withAnnounced([{ year: 2026, quarter: 3, value: 10 }], figures);
  expect(known.map(({ value }) => value)).toEqual([10, 11]);
  expect(announcementsOf(known, figures).map(({ date }) => date)).toEqual(["2026-10-08", "2027-01-08"]);
  expect(quartersKnownOn("2026-12-01", known, figures).map(({ value }) => value)).toEqual([10]);
});
