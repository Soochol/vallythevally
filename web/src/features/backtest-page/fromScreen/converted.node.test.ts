import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { locate } from "../codeText";
import { rowsOf, ruleBoard, setSlot, type ConditionRow, type Part, type RuleBoard } from "../report/ruleSentence";
import { sameBuyPart, withBuyPart } from "./buyPart";
import converted from "./converted.fixture.json";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const analyzed = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics[0]?.message}\n${source}`);
  return { analysis, located: locate(source, analysis.source) };
};

const read = (source: string): RuleBoard => {
  const { analysis, located } = analyzed(source);
  return ruleBoard(source, analysis.summary, located, "일", false);
};

const marked = (parts: Part[]) => parts.map((part) => (part.kind === "text" ? part.text : part.kind === "choice" ? `{${part.text}}` : part.slot.kind === "param" ? `[${part.text}]` : `<${part.text}>`)).join("");

const rowText = (row: ConditionRow) => (row.parts ? marked(row.parts) : `{ } ${row.code}`);

const said = (board: RuleBoard) => board.buy.items.map((item) => (item.kind === "one" ? rowText(item.row) : item.rows.map(rowText)));

const EXPECTED: Record<string, (string | string[])[]> = {
  "신고가 종가": ["<20일> 종가 신고가"],
  "신고가 종가 최근 3": ["최근 <3일> 안에 <20일> 종가 신고가인 날 있음"],
  "신고가 고가": ["<120일> 신고가"],
  "신고가 고가 최근 3": ["최근 <3일> 안에 <120일> 신고가인 날 있음"],
  "신고가 시가": ["<20일> 시가 신고가"],
  "신고가 시가 최근 3": ["최근 <3일> 안에 <20일> 시가 신고가인 날 있음"],
  "신고가 저가": ["<20일> 저가 신고가"],
  "신고가 저가 최근 3": ["최근 <3일> 안에 <20일> 저가 신고가인 날 있음"],
  "신고가 거래량": ["<10일> 신고거래량"],
  "신고가 거래량 최근 3": ["최근 <3일> 안에 <10일> 신고거래량인 날 있음"],
  "신고가 거래대금": ["<4일> 신고거래대금"],
  "신고가 거래대금 최근 3": ["최근 <3일> 안에 <4일> 신고거래대금인 날 있음"],
  "신저가 저가": ["<20일> 신저가"],
  "신저가 저가 최근 3": ["최근 <3일> 안에 <20일> 신저가인 날 있음"],
  "신저가 종가": ["<60일> 종가 신저가"],
  "신저가 종가 최근 3": ["최근 <3일> 안에 <60일> 종가 신저가인 날 있음"],
  "신저가 거래량": ["<10일> 신저거래량"],
  "신저가 거래량 최근 3": ["최근 <3일> 안에 <10일> 신저거래량인 날 있음"],
  "값 범위 종가 하한": ["종가가 <6,000원> 이상임"],
  "값 범위 종가 하한 최근 3": ["최근 <3일> 안에 종가가 <6,000원> 이상인 날 있음"],
  "값 범위 종가 상한": ["종가가 <3만원> 이하임"],
  "값 범위 종가 상한 최근 3": ["최근 <3일> 안에 종가가 <3만원> 이하인 날 있음"],
  "값 범위 종가 둘 다": ["종가가 <6,000원> 이상 <3만원> 이하"],
  "값 범위 종가 둘 다 최근 3": ["최근 <3일> 안에 종가가 <6,000원> 이상 <3만원> 이하인 날 있음"],
  "값 범위 거래량": ["거래량이 <500,000주> 이상임"],
  "값 범위 거래량 최근 3": ["최근 <3일> 안에 거래량이 <500,000주> 이상인 날 있음"],
  "값 범위 거래대금": ["거래대금이 <10억원> 이상 <500억원> 이하"],
  "값 범위 거래대금 최근 3": ["최근 <3일> 안에 거래대금이 <10억원> 이상 <500억원> 이하인 날 있음"],
  "등락률 하한": ["<1일> 상승률이 <5%> 이상임"],
  "등락률 하한 최근 3": ["최근 <3일> 안에 <1일> 상승률이 <5%> 이상인 날 있음"],
  "등락률 상한": ["<5일> 상승률이 <−3%> 이하임"],
  "등락률 상한 최근 3": ["최근 <3일> 안에 <5일> 상승률이 <−3%> 이하인 날 있음"],
  "등락률 둘 다": ["<2일> 상승률이 <1%> 이상 <5%> 이하"],
  "등락률 둘 다 최근 3": ["최근 <3일> 안에 <2일> 상승률이 <1%> 이상 <5%> 이하인 날 있음"],
  "주가 비교 높음": ["종가가 시가보다 높음"],
  "주가 비교 높음 최근 3": ["최근 <3일> 안에 종가가 시가보다 높은 날 있음"],
  "주가 비교 이상": ["종가가 시가 이상임"],
  "주가 비교 이상 최근 3": ["최근 <3일> 안에 종가가 시가 이상인 날 있음"],
  "주가 비교 낮음": ["종가가 전날 저가보다 낮음"],
  "주가 비교 낮음 최근 3": ["최근 <3일> 안에 종가가 전날 저가보다 낮은 날 있음"],
  "주가 비교 이하": ["저가가 전날 고가 이하임"],
  "주가 비교 이하 최근 3": ["최근 <3일> 안에 저가가 전날 고가 이하인 날 있음"],
  "주가 비교 같음": ["고가가 종가와 같음"],
  "주가 비교 같음 최근 3": ["최근 <3일> 안에 고가가 종가와 같은 날 있음"],
  "주가 비교 이상 높음": ["시가가 전날 종가보다 <0.3%> 이상 높음"],
  "주가 비교 이상 높음 최근 3": ["최근 <3일> 안에 시가가 전날 종가보다 <0.3%> 이상 높은 날 있음"],
  "주가 비교 이상 낮음": ["종가가 시가보다 <0.5%> 이상 낮음"],
  "주가 비교 이상 낮음 최근 3": ["최근 <3일> 안에 종가가 시가보다 <0.5%> 이상 낮은 날 있음"],
  "주가 비교 몇 봉 전": ["종가가 <3일> 전 고가보다 <3%> 이상 높음"],
  "주가 비교 몇 봉 전 최근 3": ["최근 <3일> 안에 종가가 <3일> 전 고가보다 <3%> 이상 높은 날 있음"],
  "고가 근접": ["종가가 <60일> 최고가에서 <3%> 안"],
  "고가 근접 최근 3": ["최근 <3일> 안에 종가가 <60일> 최고가에서 <3%> 안인 날 있음"],
  "저가 근접": ["종가가 <10일> 최저가에서 <5%> 안"],
  "저가 근접 최근 3": ["최근 <3일> 안에 종가가 <10일> 최저가에서 <5%> 안인 날 있음"],
  "고가 근접 소수": ["종가가 <20일> 최고가에서 <1.4%> 안"],
  "고가 근접 소수 최근 3": ["최근 <3일> 안에 종가가 <20일> 최고가에서 <1.4%> 안인 날 있음"],
  "등락률 소수": ["<1일> 상승률이 <1.5%> 이상 <5.25%> 이하"],
  "등락률 소수 최근 3": ["최근 <3일> 안에 <1일> 상승률이 <1.5%> 이상 <5.25%> 이하인 날 있음"],
  "거래량 % 소수": ["거래량이 전일대비 <152.5%> 이상"],
  "거래량 % 소수 최근 3": ["최근 <3일> 안에 거래량이 전일대비 <152.5%> 이상인 날 있음"],
  "거래량 급증": ["거래량이 직전 <20일> 평균의 <3배> 이상"],
  "거래량 급증 최근 3": ["최근 <3일> 안에 거래량이 직전 <20일> 평균의 <3배> 이상인 날 있음"],
  "거래대금 급증": ["거래대금이 직전 <5일> 평균의 <1.5배> 이상"],
  "거래대금 급증 최근 3": ["최근 <3일> 안에 거래대금이 직전 <5일> 평균의 <1.5배> 이상인 날 있음"],
  "거래량 %": ["거래량이 전일대비 <150%> 이상"],
  "거래량 % 최근 3": ["최근 <3일> 안에 거래량이 전일대비 <150%> 이상인 날 있음"],
  "이평 위": ["<20일선> 위"],
  "이평 위 최근 3": ["최근 <3일> 안에 종가가 <20일선>보다 높은 날 있음"],
  "이평 아래": ["저가가 <10일> 지수이동평균보다 낮음"],
  "이평 아래 최근 3": ["최근 <3일> 안에 저가가 <10일> 지수이동평균보다 낮은 날 있음"],
  "정배열 둘": ["<5일> 지수이동평균이 <20일> 지수이동평균보다 높음"],
  "정배열 둘 최근 3": ["최근 <3일> 안에 <5일> 지수이동평균이 <20일> 지수이동평균보다 높은 날 있음"],
  "역배열 셋": ["<5>·<20>·<60일>선 역배열"],
  "역배열 셋 최근 3": ["최근 <3일> 안에 <5>·<20>·<60일>선 역배열인 날 있음"],
  "정배열 넷": ["<5>·<10>·<20>·<60일> 지수이동평균 정배열"],
  "정배열 넷 최근 3": ["최근 <3일> 안에 <5>·<10>·<20>·<60일> 지수이동평균 정배열인 날 있음"],
  "종가 이평 돌파": ["종가가 <20일선>을 뚫고 올라감"],
  "종가 이평 돌파 최근 3": ["종가가 <20일선>을 뚫고 올라간 지 <3일>이 안 됐음"],
  "데드크로스": ["<5일> 지수이동평균이 <20일> 지수이동평균 아래로 내려감"],
  "데드크로스 최근 3": ["<5일> 지수이동평균이 <20일> 지수이동평균 아래로 내려간 지 <3일>이 안 됐음"],
  "RSI 하한": ["<14일> RSI가 <50> 이상임"],
  "RSI 하한 최근 3": ["최근 <3일> 안에 <14일> RSI가 <50> 이상인 날 있음"],
  "RSI 상한": ["<14일> RSI가 <30> 이하임"],
  "RSI 상한 최근 3": ["최근 <3일> 안에 <14일> RSI가 <30> 이하인 날 있음"],
  "RSI 둘 다": ["<14일> RSI가 <30> 이상 <70> 이하"],
  "RSI 둘 다 최근 3": ["최근 <3일> 안에 <14일> RSI가 <30> 이상 <70> 이하인 날 있음"],
  "RSI 위로 돌파": ["<14일> RSI가 <50>을 뚫고 올라감"],
  "RSI 위로 돌파 최근 3": ["<14일> RSI가 <50>을 뚫고 올라간 지 <3일>이 안 됐음"],
  "RSI 아래로 돌파": ["<14일> RSI가 <70> 아래로 내려감"],
  "RSI 아래로 돌파 최근 3": ["<14일> RSI가 <70> 아래로 내려간 지 <3일>이 안 됐음"],
  "MACD 신호선 위로 교차": ["<12>·<26> MACD가 <12>·<26>·<9> MACD 신호선을 뚫고 올라감"],
  "MACD 신호선 위로 교차 최근 3": ["<12>·<26> MACD가 <12>·<26>·<9> MACD 신호선을 뚫고 올라간 지 <3일>이 안 됐음"],
  "MACD 신호선 아래로 교차": ["<12>·<26> MACD가 <12>·<26>·<9> MACD 신호선 아래로 내려감"],
  "MACD 신호선 아래로 교차 최근 3": ["<12>·<26> MACD가 <12>·<26>·<9> MACD 신호선 아래로 내려간 지 <3일>이 안 됐음"],
  "MACD 0선 위로": ["<12>·<26> MACD가 0선을 뚫고 올라감"],
  "MACD 0선 위로 최근 3": ["<12>·<26> MACD가 0선을 뚫고 올라간 지 <3일>이 안 됐음"],
  "MACD 0선 아래로": ["<12>·<26> MACD가 0선 아래로 내려감"],
  "MACD 0선 아래로 최근 3": ["<12>·<26> MACD가 0선 아래로 내려간 지 <3일>이 안 됐음"],
  "MACD 신호선 위": ["<12>·<26> MACD가 <12>·<26>·<9> MACD 신호선보다 높음"],
  "MACD 신호선 위 최근 3": ["최근 <3일> 안에 <12>·<26> MACD가 <12>·<26>·<9> MACD 신호선보다 높은 날 있음"],
  "MACD 신호선 아래": ["<12>·<26> MACD가 <12>·<26>·<9> MACD 신호선보다 낮음"],
  "MACD 신호선 아래 최근 3": ["최근 <3일> 안에 <12>·<26> MACD가 <12>·<26>·<9> MACD 신호선보다 낮은 날 있음"],
  "스토캐스틱 위로 교차": ["<14>·<3>·<3> 스토캐스틱 %K가 %D를 뚫고 올라감"],
  "스토캐스틱 위로 교차 최근 3": ["<14>·<3>·<3> 스토캐스틱 %K가 %D를 뚫고 올라간 지 <3일>이 안 됐음"],
  "스토캐스틱 아래로 교차": ["<14>·<3>·<3> 스토캐스틱 %K가 %D 아래로 내려감"],
  "스토캐스틱 아래로 교차 최근 3": ["<14>·<3>·<3> 스토캐스틱 %K가 %D 아래로 내려간 지 <3일>이 안 됐음"],
  "스토캐스틱 하한": ["<14>·<3>·<3> 스토캐스틱 %K가 <20> 이상임"],
  "스토캐스틱 하한 최근 3": ["최근 <3일> 안에 <14>·<3>·<3> 스토캐스틱 %K가 <20> 이상인 날 있음"],
  "스토캐스틱 상한": ["<14>·<3>·<3> 스토캐스틱 %K가 <80> 이하임"],
  "스토캐스틱 상한 최근 3": ["최근 <3일> 안에 <14>·<3>·<3> 스토캐스틱 %K가 <80> 이하인 날 있음"],
  "스토캐스틱 둘 다": ["<14>·<3>·<3> 스토캐스틱 %K가 <20> 이상 <80> 이하"],
  "스토캐스틱 둘 다 최근 3": ["최근 <3일> 안에 <14>·<3>·<3> 스토캐스틱 %K가 <20> 이상 <80> 이하인 날 있음"],
  "볼린저 위 이탈": ["종가가 <20일> 볼린저 위 선(표준편차 <2배>)보다 높음"],
  "볼린저 위 이탈 최근 3": ["최근 <3일> 안에 종가가 <20일> 볼린저 위 선(표준편차 <2배>)보다 높은 날 있음"],
  "볼린저 아래 이탈": ["종가가 <10일> 볼린저 아래 선(표준편차 <1.5배>)보다 낮음"],
  "볼린저 아래 이탈 최근 3": ["최근 <3일> 안에 종가가 <10일> 볼린저 아래 선(표준편차 <1.5배>)보다 낮은 날 있음"],
  "볼린저 위 선 돌파": ["종가가 <20일> 볼린저 위 선(표준편차 <2배>)을 뚫고 올라감"],
  "볼린저 위 선 돌파 최근 3": ["종가가 <20일> 볼린저 위 선(표준편차 <2배>)을 뚫고 올라간 지 <3일>이 안 됐음"],
  "볼린저 아래 선 이탈": ["종가가 <20일> 볼린저 아래 선(표준편차 <2배>) 아래로 내려감"],
  "볼린저 아래 선 이탈 최근 3": ["종가가 <20일> 볼린저 아래 선(표준편차 <2배>) 아래로 내려간 지 <3일>이 안 됐음"],
  "구름 위": ["종가가 일목 구름 위"],
  "구름 위 최근 3": ["최근 <3일> 안에 종가가 일목 구름 위인 날 있음"],
  "구름 아래": ["종가가 일목 구름 아래"],
  "구름 아래 최근 3": ["최근 <3일> 안에 종가가 일목 구름 아래인 날 있음"],
  "전환선 위로 교차": ["일목 전환선이 기준선을 뚫고 올라감"],
  "전환선 위로 교차 최근 3": ["일목 전환선이 기준선을 뚫고 올라간 지 <3일>이 안 됐음"],
  "전환선 아래로 교차": ["일목 전환선이 기준선 아래로 내려감"],
  "전환선 아래로 교차 최근 3": ["일목 전환선이 기준선 아래로 내려간 지 <3일>이 안 됐음"],
  "구름 설정 바꿈": ["종가가 일목(9·26·52·22) 구름 위"],
  "구름 설정 바꿈 최근 3": ["최근 <3일> 안에 종가가 일목(9·26·52·22) 구름 위인 날 있음"],
  "시가총액 하한": ["시가총액이 <2,000억원> 이상임"],
  "시가총액 상한": ["시가총액이 <2,000억원> 이하임"],
  "시가총액 둘 다": ["시가총액이 <1,000억원> 이상 <3,000억원> 이하"],
  "프로그램 하한": ["최근 <5일> 프로그램 순매수 합 <1억원> 이상"],
  "프로그램 상한 0": ["최근 <1일> 프로그램 순매수 합 0원 이하"],
  "프로그램 둘 다": ["최근 3일 프로그램 순매수 합 <−2억원> 이상 <1억원> 이하"],
  "고래 하한": ["최근 <5일> 고래 순매수 합 <50만원> 이상"],
  "고래 음수 상한": ["최근 <2일> 고래 순매수 합 <−5,000만원> 이하"],
  "VI 1일": ["최근 <1일> 안에 VI <1회> 이상 발동"],
  "VI 며칠": ["최근 <5일> 안에 VI <3회> 이상 발동"],
  "또는 묶음": [["종가가 <6,000원> 이상 <3만원> 이하", "최근 <5일> 프로그램 순매수 합 <1억원> 이상"], "<1일> 상승률이 <5%> 이상임"],
  "시장과 제외": ["<60일> 신고가"],
  "한글과 따옴표 이름": ["<60일> 신고가", "<1일> 상승률이 <5%> 이상임"],
  "복사본 프로그램": ["{ } count(defined(program_net), c1_기간) > 0", "{ } c1_순매수 >= round(c1_최소 * 1000000)"],
  "복사본 급증": ["{ } bars_since(c1_급증) < 3"],
  "내 지표 참거짓": ["[5일선] 위"],
  "내 지표 참거짓 최근 3": ["최근 <3일> 안에 종가가 [5일선]보다 높은 날 있음"],
  "내 지표 값 비교": ["{ } c1_gap > 1.5"],
  "내 지표 변수끼리": ["<3일선>이 [9일선]보다 높음"],
  "내 지표 돌파": ["{ } bars_since(cross_up(c1_gap, 0)) < 10"],
  "내 지표 def": ["{ } c1_폭(5) * 2 > c1_폭(20)"],
  "내 지표 if": ["봉이 10개 이상 있음", "{ } close > c1_base"],
  "내 지표 for": ["{ } close > c1_total / 3"],
  "내 지표 for bar": ["{ } bars_since(c1_run > 1) < 3"],
  "내 지표 바꾼 param": ["[30일선] 위"],
  "내 지표 한글 이름": ["최근 <2일> 안에 종가가 [20일선]보다 높은 날 있음"],
  "내 지표 두 번": ["[3일선] 위", "[50일선] 위"],
  "일봉 주봉 월봉 섞음": ["종가가 <6,000원> 이상 <3만원> 이하", "그날까지의 이번 주 봉으로 <1주> 상승률이 <5%> 이상임", "그날까지의 이번 달 봉으로 <60달> 신고가"],
  "일봉 주봉 월봉 또는 묶음": ["종가가 <6,000원> 이상 <3만원> 이하", ["그날까지의 이번 주 봉으로 <1주> 상승률이 <5%> 이상임", "그날까지의 이번 달 봉으로 <60달> 신고가"]],
};

const CASES = converted.map(({ name, source }): [string, string] => [name, source]);

const DAILY_CASES = CASES.filter(([name]) => !/ [주월]봉$/.test(name));

test("변환기가 내는 모든 꼴에 읽는 말이 정해져 있다", () => {
  expect(DAILY_CASES.map(([name]) => name).sort()).toEqual(Object.keys(EXPECTED).sort());
});

test.each(DAILY_CASES)("%s: 살 때 줄이 조건검색의 말로 나온다", (name, source) => {
  const board = read(source);
  expect(said(board)).toEqual(EXPECTED[name]);
  expect(board.buy.kept).toEqual([]);
});

test.each(CASES)("%s: 빼기는 그 줄의 조건만 뺀다", (_, source) => {
  const rows = rowsOf(read(source).buy.items);
  rows.forEach((row, at) => {
    if (row.without === null) return;
    expect(rowsOf(read(row.without).buy.items).map(rowText), row.code).toEqual(rows.filter((__, index) => index !== at).map(rowText));
  });
});

test.each(CASES)("%s: 숫자 칩은 함께 쓰는 곳까지 바꿔 그 줄만 달라지고 바꿈이 된다", (_, source) => {
  const board = read(source);
  const { located } = analyzed(source);
  const chips = (from: RuleBoard) => rowsOf(from.buy.items).flatMap((row) => row.parts ?? []).filter((part) => part.kind === "number");
  for (const part of chips(board)) {
    if (part.slot.kind !== "literal") continue;
    const { slot } = part;
    const next = Number((part.value + slot.step <= slot.high ? part.value + slot.step : part.value - slot.step).toPrecision(12));
    const edited = setSlot(located, slot, next).source;
    const after = read(edited);
    expect(said(after).flat().filter((row, at) => row !== said(board).flat()[at]), edited).toHaveLength(1);
    expect(chips(after), edited).toHaveLength(chips(board).length);
    expect(sameBuyPart(edited, source), edited).toBe(false);
  }
});

test("MACD 기간 칩 하나를 바꾸면 MACD선과 신호선이 같은 기간으로 함께 바뀐다", () => {
  const source = CASES.find(([name]) => name === "MACD 신호선 위로 교차")![1];
  const [chip] = rowsOf(read(source).buy.items).flatMap((row) => row.parts ?? []).filter((part) => part.kind === "number");
  if (chip?.kind !== "number" || chip.slot.kind !== "literal") throw new Error("기간 칩이 없다");
  const edited = setSlot(analyzed(source).located, chip.slot, 13).source;
  expect(edited).toContain("cross_up(macd(close, 13, 26, 9), macd_signal(close, 13, 26, 9))");
  expect(said(read(edited))).toEqual(["<13>·<26> MACD가 <13>·<26>·<9> MACD 신호선을 뚫고 올라감"]);
});

test.each([
  ["스토캐스틱 %D의 설정이 %K와 다름", "c1 = stoch_k(5, 3, 3) >= 20 and stoch_k(5, 3, 3) <= 80 and defined(stoch_d(14, 3, 3))", ["20", "80", "14"]],
  ["스토캐스틱 아래 경계가 둘", "c1 = stoch_k(5, 3, 3) >= 20 and stoch_k(5, 3, 3) >= 30 and defined(stoch_d(5, 3, 3))", ["20", "30"]],
  ["순매수 아래 경계가 둘", "c1_day = program_net if defined(program_net) else 0\nc1_sum = sum(c1_day, 5) if defined(sum(c1_day, 5)) else cum(c1_day)\nc1 = bars_since(defined(program_net) or defined(whale_net) or defined(vi_count)) < 5 and c1_sum >= round(100 * 1000000) and c1_sum >= round(300 * 1000000)", ["100|1억", "300|3억"]],
])("비슷하지만 다른 코드(%s)는 숫자를 빠뜨리지 않고 보인다", (_, condition, numbers) => {
  const shown = said(read(`${condition}\nbuy(when=c1)\ntime_stop(20)\n`)).flat().join("\n");
  for (const number of numbers) expect(shown).toMatch(new RegExp(number));
});

const NUMBER = /(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g;

test.each([
  ["주가 비교 이상 높음", 0, 0.7, "(open - shift(close, 1)) * 1000 >= 7 * shift(close, 1)", "시가가 전날 종가보다 <0.7%> 이상 높음"],
  ["거래대금 급증", 1, 1.1, "value * 5 * 10 >= 11 * shift(sum(value, 5), 1)", "거래대금이 직전 <5일> 평균의 <1.1배> 이상"],
  ["거래량 % 소수", 0, 110, "volume * 1000 >= 1100 * shift(volume, 1)", "거래량이 전일대비 <110%> 이상"],
  ["고래 하한", 1, 70, "c1_sum >= round(0.7 * 1000000)", "최근 <5일> 고래 순매수 합 <70만원> 이상"],
  ["프로그램 하한", 1, 2.3, "c1_sum >= round(230 * 1000000)", "최근 <5일> 프로그램 순매수 합 <2.3억원> 이상"],
] as const)("%s: 사람이 읽는 값으로 고치면 코드도 그 값을 뜻한다", (name, at, value, code, sentence) => {
  const source = CASES.find(([item]) => item === name)![1];
  const chip = rowsOf(read(source).buy.items).flatMap((row) => row.parts ?? []).filter((part) => part.kind === "number")[at];
  if (chip?.kind !== "number" || chip.slot.kind !== "literal") throw new Error("고칠 칩이 없다");
  const edited = setSlot(analyzed(source).located, chip.slot, value).source;
  expect(edited).toContain(code);
  expect(said(read(edited))).toEqual([sentence]);
});

test.each(CASES)("%s: 그대로면 바꿈이 아니고 조건의 숫자가 바뀌면 바꿈이다", (_, source) => {
  expect(sameBuyPart(source, source)).toBe(true);
  const lines = source.split("\n");
  lines.forEach((line, row) => {
    if (!/^\s*(c\d|for |if |def |return )/.test(line)) return;
    for (const match of line.matchAll(NUMBER)) {
      const edited = lines.with(row, `${line.slice(0, match.index)}${Number(match[0]) + 1}${line.slice(match.index + match[0].length)}`).join("\n");
      if (script.analyze(edited).ok) expect(sameBuyPart(edited, source), edited).toBe(false);
    }
  });
});

const EXITS = `sell(when=cross_down(close, exit_line) and not c1, label="이평 이탈")
sell(when=c1_sum > c1_day, label="합")
stop_loss(7)
take_profit(30)
time_stop(10)
costs(commission=0.02)
`;

const EDITED = `strategy("내가 고친 전략", period="1D", capital=50_000_000)

universe(markets="kosdaq")

c1 = close > open
c2 = volume > 0
c1_day = close
c1_sum = sum(c1_day, 3)
exit_length = param(5, 3, 20, label="청산 이평")
exit_line = sma(close, exit_length)

buy(when=c1 and c2, rank=value, max_positions=4, at="close")
${EXITS}`;

test.each(CASES)("%s: 조건식대로는 살 때만 돌려놓고 파는 설정과 비용은 그대로 둔다", (_, source) => {
  const restored = withBuyPart(EDITED, source);
  if (!restored.ok) throw new Error(restored.reason);
  analyzed(restored.source);
  expect(sameBuyPart(restored.source, source), restored.source).toBe(true);
  expect(restored.source).toContain(EXITS);
  expect(restored.source).toContain('strategy("내가 고친 전략", period="1D", capital=50_000_000)');
});

test.each([1, 41, CASES.length - 1])("다른 출력의 살 때로 바꿔도 분석기를 통과한다 (%i칸 뒤)", (step) => {
  CASES.forEach(([name, source], at) => {
    const [other, donor] = CASES[(at + step) % CASES.length]!;
    const swapped = withBuyPart(source, donor);
    if (!swapped.ok) throw new Error(swapped.reason);
    analyzed(swapped.source);
    expect(sameBuyPart(swapped.source, donor), `${name} <- ${other}\n${swapped.source}`).toBe(true);
  });
});
