import type { LanguageService } from "../code-editor/languageService";
import { plainMessage } from "../code-editor/plainMessage";
import type { LineOf } from "../custom-indicator/code/snippet";
import { isStatement } from "../custom-indicator/code/lexer";
import { LANGUAGE_ENTRIES, searchDictionary } from "../custom-indicator/dictionary/dictionary";
import { type DictionaryBook, grouped } from "../custom-indicator/dictionary/book";
import { type DictionaryArg, type DictionaryEntry, FUNCTION_GROUPS, MATERIAL_GROUPS, TRADING_GROUPS, type TradingGroup } from "../custom-indicator/dictionary/types";
import { NAME_PATTERN } from "../../lib/codeName";

interface Trading {
  readonly name: string;
  readonly ko: string;
  readonly group: TradingGroup;
  readonly insert: string;
  readonly synonyms: string;
  readonly args: readonly DictionaryArg[];
}

const required = (name: string, label: string, help: string, initial: string): DictionaryArg => ({ name, label, help, initial, optional: false });
const optional = (name: string, label: string, help: string, initial: string): DictionaryArg => ({ name, label, help, initial, optional: true });
const when = (help: string) => required("when", "때", help, "close > open");
const percent = (help: string, initial: string) => required("pct", "비율(%)", help, initial);

const TRADING: readonly Trading[] = [
  { name: "buy", ko: "사기", group: "사고팔기", insert: "buy(when=close > open)", synonyms: "매수 진입 사는",
    args: [when("이 조건이 맞은 봉에 삽니다"), optional("rank", "순위", "살 후보가 많을 때 큰 값부터 삽니다", "value"), optional("max_positions", "최대 종목 수", "한꺼번에 들고 있을 종목 수. 보통 10", "10"), optional("size", "비중", "size_equal, size_risk, size_volatility 중에 씁니다", "size_equal()"), optional("at", "사는 때", '"open"은 다음 봉 시가, "close"는 그 봉 종가입니다', '"open"')] },
  { name: "sell", ko: "팔기", group: "사고팔기", insert: "sell(when=close < open)", synonyms: "매도 청산 파는", args: [when("이 조건이 맞은 봉의 다음 봉 시가에 팝니다"), optional("label", "이름", "거래 목록에 보일 파는 이유", '"조건"')] },
  { name: "stop_loss", ko: "손절", group: "사고팔기", insert: "stop_loss(7)", synonyms: "손실 매도", args: [percent("평균 단가보다 이만큼 내리면 팝니다", "7")] },
  { name: "take_profit", ko: "익절", group: "사고팔기", insert: "take_profit(20)", synonyms: "이익 목표 매도", args: [percent("평균 단가보다 이만큼 오르면 팝니다", "20"), optional("portion", "파는 몫", "남은 수량에서 팔 몫. 1이면 모두, 0.5면 절반입니다", "1")] },
  { name: "trailing_stop", ko: "추적 손절", group: "사고팔기", insert: "trailing_stop(10)", synonyms: "트레일링 고점 매도", args: [percent("산 뒤 최고가보다 이만큼 내리면 팝니다", "10")] },
  { name: "time_stop", ko: "기간 청산", group: "사고팔기", insert: "time_stop(20)", synonyms: "보유 기간 매도", args: [required("bars", "봉 수", "산 뒤 이만큼 지나면 팝니다", "20"), optional("at", "파는 때", '"open"은 시가, "close"는 종가입니다', '"open"')] },
  { name: "add_position", ko: "추가 매수", group: "사고팔기", insert: "add_position(when=close < open)", synonyms: "물타기 불타기", args: [when("들고 있을 때 이 조건이 맞으면 더 삽니다"), optional("size", "더 살 양", "처음 산 수량의 몇 배인지. 보통 0.5", "0.5"), optional("max_adds", "최대 횟수", "한 종목에 더 살 횟수", "1")] },
  { name: "rebalance", ko: "종목 교체", group: "전략 설정", insert: 'rebalance(every="monthly", hold=close > sma(close, 20))', synonyms: "리밸런싱 교체 주기", args: [required("every", "주기", '"weekly", "monthly", "quarterly" 중에 씁니다', '"monthly"'), required("hold", "남길 조건", "주기 끝에 이 조건이 맞지 않는 종목을 팝니다", "close > sma(close, 20)")] },
  { name: "universe", ko: "대상 종목", group: "전략 설정", insert: "universe(where=value > 1000000000)", synonyms: "시장 코스피 코스닥 거르기", args: [optional("markets", "시장", '"kospi", "kosdaq", "kospi+kosdaq" 중에 씁니다', '"kospi+kosdaq"'), optional("exclude", "뺄 종류", "쉼표로 이어 적습니다", '"etf,spac"'), optional("where", "조건", "이 조건이 맞는 봉에서만 삽니다", "value > 1000000000")] },
  { name: "costs", ko: "매매 비용", group: "전략 설정", insert: "costs(commission=0.015, slippage=0.1)", synonyms: "수수료 세금 슬리피지", args: [optional("commission", "수수료(%)", "사고팔 때마다 냅니다", "0.015"), optional("slippage", "밀림(%)", "주문한 값보다 나쁘게 체결되는 폭", "0.1"), optional("tax", "거래세(%)", "빼면 판 날의 법정 세율을 씁니다", "0.2")] },
  { name: "fills", ko: "체결 조건", group: "전략 설정", insert: "fills(volume_share=5)", synonyms: "거래량 상한가 호가단위", args: [optional("volume_share", "거래량 몫(%)", "그 봉 거래량의 이만큼까지만 삽니다", "5"), optional("price_limits", "상·하한가", "갇힌 봉에서는 체결하지 않습니다", "True"), optional("halted", "거래 정지", "거래량이 0인 봉에서는 체결하지 않습니다", "True"), optional("tick", "호가단위", "호가단위에 맞춰 체결합니다", "True")] },
  { name: "holdout", ko: "검증 구간", group: "전략 설정", insert: "holdout(20)", synonyms: "표본 밖 검증 봉인", args: [percent("마지막 이만큼의 봉을 따로 떼어 둡니다", "20")] },
  { name: "size_equal", ko: "같은 비중", group: "전략 설정", insert: "size_equal()", synonyms: "비중 균등", args: [] },
  { name: "size_risk", ko: "위험 비중", group: "전략 설정", insert: "size_risk(1, atr(14) * 2)", synonyms: "비중 위험", args: [required("risk_pct", "위험(%)", "한 번에 잃어도 되는 자산의 몫", "1"), required("per_share_risk", "1주 위험", "한 주를 샀을 때 잃을 수 있는 금액", "atr(14) * 2")] },
  { name: "size_volatility", ko: "변동성 비중", group: "전략 설정", insert: "size_volatility(15)", synonyms: "비중 변동성", args: [optional("target", "목표 변동성(%)", "많이 흔들리는 종목은 적게 삽니다", "15")] },
  { name: "rank_top", ko: "상위 순위", group: "종목끼리 견주기", insert: "rank_top(value, 20)", synonyms: "순위 상위 거래대금", args: [required("x", "값", "그날 종목끼리 견줄 값", "value"), required("n", "종목 수", "위에서 몇 종목까지인지", "20")] },
  { name: "rank_pct", ko: "백분위", group: "종목끼리 견주기", insert: "rank_pct(value)", synonyms: "순위 백분위", args: [required("x", "값", "그날 종목끼리 견줄 값. 가장 크면 100입니다", "value")] },
  { name: "market_cap", ko: "시가총액", group: "종목끼리 견주기", insert: "market_cap", synonyms: "시총 크기", args: [] },
];

const USED_AS_VALUE: ReadonlySet<string> = new Set(["size_equal", "size_risk", "size_volatility", "rank_top", "rank_pct", "market_cap"]);
const TRADING_CALLS: ReadonlySet<string> = new Set(TRADING.filter(({ name }) => !USED_AS_VALUE.has(name)).map(({ name }) => name));
const PROBE = 'strategy("살펴보기", period="1D")\n신호 = close > open\nbuy(when=신호)';
const WHOLE_NAME = new RegExp(`^${NAME_PATTERN}$`);
const DRAWS: ReadonlySet<string> = new Set(["plot", "mark", "fill", "background", "bar_color", "number", "alert"]);

const variableName = (ko: string): string => {
  const joined = ko.replace(/[^\p{L}\p{N}]/gu, "");
  return WHOLE_NAME.test(joined) ? joined : "값";
};

export const strategyLine: LineOf = (entry) => (TRADING_CALLS.has(entry.name) || DRAWS.has(entry.name) || isStatement(entry.insert) ? entry.insert : `${variableName(entry.ko)} = ${entry.insert}`);

export interface StrategyBook extends DictionaryBook {
  find(name: string): DictionaryEntry | undefined;
}

export function strategyBook(service: Pick<LanguageService, "analyze" | "describe">): StrategyBook {
  const trading = TRADING.map(({ synonyms, ...entry }): DictionaryEntry => {
    const known = service.describe(PROBE, entry.name);
    return { ...entry, kind: entry.name === "market_cap" ? "material" : "function", signature: known?.signature ?? entry.insert, description: plainMessage(known?.doc ?? ""), example: entry.insert, synonyms: synonyms.split(" "), covers: [entry.name], condition: entry.name === "rank_top", onPrice: false };
  });
  const shared = LANGUAGE_ENTRIES.filter((entry) => service.analyze(`${PROBE}\n${strategyLine(entry)}`).ok);
  const entries = [...trading, ...shared];
  const materials = shared.filter((entry) => entry.kind === "material");
  const functions = shared.filter((entry) => entry.kind !== "material");
  return {
    tabs: [{ value: "do", label: "매매" }, { value: "fn", label: "함수" }, { value: "in", label: "재료" }],
    sections: { do: grouped(TRADING_GROUPS, trading), fn: grouped(FUNCTION_GROUPS, functions), in: grouped(MATERIAL_GROUPS, materials) },
    dragNote: "끌어서 코드에",
    search: (query) => searchDictionary(query, { recipes: [], entries, unavailable: [] }),
    find: (name) => entries.find((entry) => entry.name === name) ?? entries.find((entry) => entry.covers.includes(name)),
  };
}
