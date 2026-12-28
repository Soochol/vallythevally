import type { DictionaryArg, DictionaryEntry, FunctionGroup } from "./types";

const required = (name: string, label: string, help: string, initial: string): DictionaryArg => ({ name, label, help, initial, optional: false });
const optional = (name: string, label: string, help: string, initial: string): DictionaryArg => ({ name, label, help, initial, optional: true });

const series = (initial = "close", help = "계산할 값. 보통 종가 close", name = "x", label = "값") => required(name, label, help, initial);
const bars = (help: string, initial: string) => required("n", "봉 수", help, initial);
const macdArgs = [series(), optional("fast", "빠른 봉 수", "보통 12", "12"), optional("slow", "느린 봉 수", "보통 26", "26"), optional("signal", "신호 봉 수", "보통 9", "9")];
const stochArgs = [optional("k", "%K 봉 수", "최고·최저를 볼 봉 수. 보통 14", "14"), optional("d", "%D 봉 수", "%D를 만들 봉 수. 보통 3", "3"), optional("smooth", "부드럽게", "부드럽게 할 봉 수. 보통 3", "3")];
const stepped = (arg: DictionaryArg, step: number): DictionaryArg => ({ ...arg, step });
const bandArgs = (widthHelp: string) => [series(), optional("n", "봉 수", "보통 20", "20"), stepped(optional("k", "배수", widthHelp, "2"), 0.1)];
const period = (help: string, initial: string) => optional("n", "봉 수", help, initial);
const keltnerArgs = [period("보통 20", "20"), optional("k", "배수", "띠의 폭. 보통 2", "2")];
const moveArgs = (help: string) => [series("close", "견줄 값. 보통 종가 close", "a", "값"), series("kospi", help, "b", "기준"), bars("보통 20, 60", "20")];
const supertrendArgs = [period("보통 10", "10"), stepped(optional("k", "배수", "평균 진폭의 몇 배만큼 떨어뜨릴지. 보통 3", "3"), 0.1)];
const psarRate = (name: string, label: string, help: string, initial: string) => stepped(optional(name, label, help, initial), 0.01);
const psarArgs = [
  psarRate("start", "시작", "처음 가속값. 0~1, 보통 0.02", "0.02"),
  psarRate("step", "간격", "새 고점·저점마다 더하는 값. 0~1, 보통 0.02", "0.02"),
  psarRate("limit", "한도", "가속값이 커지는 끝. 0~1, 보통 0.2", "0.2"),
];
const extremeArgs = [series("close", "첫째 값", "a", "값 1"), series("open", "둘째 값. 뒤에 몇 개든 더 넣습니다", "b", "값 2")];
const pair = (first: string, second: string) => [series("sma(close, 5)", first, "a", "값 1"), series("sma(close, 20)", second, "b", "값 2")];

interface Spec {
  name: string;
  ko: string;
  group: FunctionGroup;
  description: string;
  insert: string;
  args: readonly DictionaryArg[];
  synonyms: string;
  onPrice?: boolean;
  condition?: boolean;
  example?: string;
  variadic?: boolean;
}

const NAMED_AS_WRITTEN = new Set(["n", "k", "d", "smooth"]);

const shortLabel = ({ name, label }: DictionaryArg) => (NAMED_AS_WRITTEN.has(name) || label.startsWith("값 ") ? name : label.replace(/ 봉 수$/, ""));

function signatureOf(name: string, args: readonly DictionaryArg[], variadic: boolean): string {
  const written = args.map((arg) => (arg.optional ? `${shortLabel(arg)}=${arg.initial}` : shortLabel(arg)));
  return `${name}(${[...written, ...(variadic ? ["…"] : [])].join(", ")})`;
}

function define({ synonyms, onPrice = false, condition = false, example, ...spec }: Spec): DictionaryEntry {
  const drawn = condition ? `1 if ${spec.insert} else 0` : spec.insert;
  return { ...spec, kind: "function", signature: signatureOf(spec.name, spec.args, spec.variadic ?? false), example: example ?? `plot(${drawn}, "${spec.ko}")`, synonyms: synonyms === "" ? [] : synonyms.split(" "), covers: [spec.name], condition, onPrice };
}

const crossExample = (name: string, ko: string) => `plot(sma(close, 5), "5일")\nplot(sma(close, 20), "20일")\nplot(1 if ${name}(sma(close, 5), sma(close, 20)) else 0, "${ko}")`;

export const FUNCTIONS: readonly DictionaryEntry[] = [
  define({ name: "sma", ko: "단순 이동평균", group: "평균", insert: "sma(close, 20)", args: [series(), bars("작으면 빨리 움직이고 크면 부드럽습니다. 보통 5, 20, 60, 120", "20")], onPrice: true,
    description: "최근 n봉의 단순 평균", synonyms: "이평 이평선 이동평균선 평균선 ma 정배열 역배열" }),
  define({ name: "ema", ko: "지수 이동평균", group: "평균", insert: "ema(close, 20)", args: [series(), bars("보통 9, 12, 26", "20")], onPrice: true,
    description: "최근 봉일수록 비중이 큰 평균. 단순 평균보다 빨리 움직임", synonyms: "이평 지수이평 신호선 ma 평균" }),
  define({ name: "wma", ko: "가중 이동평균", group: "평균", insert: "wma(close, 20)", args: [series(), bars("보통 10, 20", "20")], onPrice: true,
    description: "비중이 한 봉마다 일정하게 줄어드는 평균", synonyms: "이평 가중이평 ma 평균" }),
  define({ name: "sum", ko: "합계", group: "합과 최고·최저", insert: "sum(program_net, 20)", args: [series("program_net", "더할 값. 보통 program_net, value"), bars("보통 5, 20, 60", "20")],
    description: "최근 n봉의 합", synonyms: "누적 더하기 순매수합" }),
  define({ name: "cum", ko: "처음부터 합계", group: "합과 최고·최저", insert: "cum(program_net)", args: [series("program_net", "더할 값. 보통 순매수나 거래량")],
    description: "차트의 첫 봉부터 더한 값", synonyms: "누적 누계 쌓기 VWAP" }),
  define({ name: "highest", ko: "최고값", group: "합과 최고·최저", insert: "highest(high, 60)", args: [series("high", "보통 고가 high"), bars("52주 신고가는 일봉으로 약 250", "60")], onPrice: true,
    description: "최근 n봉의 최고값. 이번 봉 포함", synonyms: "신고가 고점 전고점 저항 돌파 박스" }),
  define({ name: "lowest", ko: "최저값", group: "합과 최고·최저", insert: "lowest(low, 60)", args: [series("low", "보통 저가 low"), bars("보통 20, 60", "60")], onPrice: true,
    description: "최근 n봉의 최저값. 이번 봉 포함", synonyms: "신저가 저점 전저점 지지 박스" }),
  define({ name: "rsi", ko: "RSI", group: "힘과 속도", insert: "rsi(close, 14)", args: [series(), optional("n", "봉 수", "보통 14. 작을수록 크게 출렁입니다", "14")],
    description: "최근 움직임에서 오른 폭의 비율. 0~100", synonyms: "상대강도 과매수 과매도 과열 침체" }),
  define({ name: "macd", ko: "MACD", group: "힘과 속도", insert: "macd(close)", args: macdArgs,
    description: "빠른 지수 평균 − 느린 지수 평균. `선, 신호, 막대 = macd(close)`로 세 값을 한 번에 받음", synonyms: "추세 이평차이" }),
  define({ name: "macd_signal", ko: "MACD 신호선", group: "힘과 속도", insert: "macd_signal(close)", args: macdArgs,
    description: "MACD를 지수 평균한 선", synonyms: "시그널" }),
  define({ name: "macd_hist", ko: "MACD 막대", group: "힘과 속도", insert: "macd_hist(close)", args: macdArgs,
    description: "MACD − 신호선", synonyms: "오실레이터 히스토그램" }),
  define({ name: "stoch", ko: "스토캐스틱 두 선", group: "힘과 속도", insert: "k, d = stoch(14, 3, 3)", args: stochArgs, example: "k, d = stoch(14, 3, 3)\nplot(k)\nplot(d)",
    description: "%K와 %D를 한 번에 받음", synonyms: "스토캐스틱 과매수 과매도" }),
  define({ name: "stoch_k", ko: "스토캐스틱 %K", group: "힘과 속도", insert: "stoch_k(14, 3, 3)", args: stochArgs,
    description: "최근 k봉 가격 범위에서 종가의 위치. 0~100", synonyms: "스토캐스틱 과매수 과매도" }),
  define({ name: "stoch_d", ko: "스토캐스틱 %D", group: "힘과 속도", insert: "stoch_d(14, 3, 3)", args: stochArgs,
    description: "%K의 d봉 평균", synonyms: "스토캐스틱" }),
  define({ name: "roc", ko: "변화율", group: "힘과 속도", insert: "roc(close, 20)", args: [series(), bars("일봉 20이면 약 한 달", "20")],
    description: "n봉 전 대비 변화율(%)", synonyms: "수익률 등락률 모멘텀 상승률" }),
  define({ name: "momentum", ko: "모멘텀", group: "힘과 속도", insert: "momentum(close, 10)", args: [series(), bars("보통 10", "10")],
    description: "지금 값 − n봉 전 값", synonyms: "속도 힘" }),
  define({ name: "stdev", ko: "표준편차", group: "흔들림", insert: "stdev(close, 20)", args: [series(), bars("보통 20", "20")],
    description: "최근 n봉의 표준편차", synonyms: "변동성 흔들림" }),
  define({ name: "true_range", ko: "하루 진폭", group: "흔들림", insert: "true_range()", args: [],
    description: "앞 봉 종가와의 틈까지 넣은 봉의 움직임 폭", synonyms: "변동폭 갭 tr" }),
  define({ name: "atr", ko: "평균 진폭", group: "흔들림", insert: "atr(14)", args: [optional("n", "봉 수", "보통 14", "14")],
    description: "진폭의 n봉 평균", synonyms: "변동성 손절 흔들림" }),
  define({ name: "bb", ko: "볼린저 밴드 세 선", group: "흔들림", insert: "위, 가운데, 아래 = bb(close, 20, 2)", args: bandArgs("띠의 폭. 보통 2"), onPrice: true, example: "위, 가운데, 아래 = bb(close, 20, 2)\nplot(위)\nplot(가운데)\nplot(아래)",
    description: "위·가운데·아래 선을 한 번에 받음", synonyms: "볼밴 밴드 띠" }),
  define({ name: "bb_upper", ko: "볼린저 밴드 위", group: "흔들림", insert: "bb_upper(close, 20, 2)", args: bandArgs("띠의 폭. 보통 2"), onPrice: true,
    description: "n봉 평균 + 표준편차 × k", synonyms: "볼밴 밴드 띠 상단" }),
  define({ name: "bb_mid", ko: "볼린저 밴드 가운데", group: "흔들림", insert: "bb_mid(close, 20)", args: bandArgs("가운데 선에는 영향이 없습니다"), onPrice: true,
    description: "n봉 평균", synonyms: "볼밴 밴드 중심선" }),
  define({ name: "bb_lower", ko: "볼린저 밴드 아래", group: "흔들림", insert: "bb_lower(close, 20, 2)", args: bandArgs("띠의 폭. 보통 2"), onPrice: true,
    description: "n봉 평균 − 표준편차 × k", synonyms: "볼밴 밴드 띠 하단" }),
  define({ name: "supertrend", ko: "슈퍼트렌드", group: "흔들림", insert: "supertrend(10, 3)", args: supertrendArgs, onPrice: true,
    description: "평균 진폭만큼 떨어진 띠를 좇는 추세선. 오름 추세면 가격 아래, 내림 추세면 위", synonyms: "추세선 손절선" }),
  define({ name: "supertrend_up", ko: "슈퍼트렌드 오름 추세", group: "신호", insert: "supertrend_up(10, 3)", args: supertrendArgs, condition: true, onPrice: true,
    description: "슈퍼트렌드가 오름 추세인 봉이면 참", synonyms: "추세전환 매수신호" }),
  define({ name: "psar", ko: "파라볼릭 SAR", group: "흔들림", insert: "psar(0.02, 0.02, 0.2)", args: psarArgs, onPrice: true,
    description: "추세를 따라 점점 빨리 좁혀 오는 손절 기준선", synonyms: "파라볼릭 SAR 추세전환 손절" }),
  define({ name: "shift", ko: "몇 봉 전 값", group: "지난 값과 변화", insert: "shift(close, 1)", args: [series(), bars("0부터. 앞으로 올 봉은 볼 수 없습니다", "1")], onPrice: true,
    description: "n봉 전 값", synonyms: "어제 전일 과거 이전" }),
  define({ name: "change", ko: "전과의 차이", group: "지난 값과 변화", insert: "change(close, 1)", args: [series(), optional("n", "봉 수", "비교할 봉이 몇 봉 전인지", "1")],
    description: "지금 값 − n봉 전 값", synonyms: "전일대비 증감" }),
  define({ name: "pct_change", ko: "전과의 변화율", group: "지난 값과 변화", insert: "pct_change(close, 1)", args: [series(), optional("n", "봉 수", "비교할 봉이 몇 봉 전인지", "1")],
    description: "n봉 전 대비 변화율(%)", synonyms: "등락률 퍼센트 수익률" }),
  define({ name: "cross_up", ko: "위로 뚫음", group: "신호", insert: "cross_up(sma(close, 5), sma(close, 20))", args: pair("뚫는 값", "뚫리는 값"), condition: true, onPrice: true, example: crossExample("cross_up", "위로 뚫음"),
    description: "a가 b를 위로 넘어선 봉이면 참", synonyms: "골든크로스 돌파 상향돌파" }),
  define({ name: "cross_down", ko: "아래로 뚫음", group: "신호", insert: "cross_down(sma(close, 5), sma(close, 20))", args: pair("뚫는 값", "뚫리는 값"), condition: true, onPrice: true, example: crossExample("cross_down", "아래로 뚫음"),
    description: "a가 b를 아래로 내려간 봉이면 참", synonyms: "데드크로스 이탈 하향돌파" }),
  define({ name: "rising", ko: "연속 오름", group: "신호", insert: "rising(close, 3)", args: [series(), bars("보통 3", "3")], condition: true, onPrice: true,
    description: "n봉 연속 커졌으면 참", synonyms: "연속상승 연속" }),
  define({ name: "falling", ko: "연속 내림", group: "신호", insert: "falling(close, 3)", args: [series(), bars("보통 3", "3")], condition: true, onPrice: true,
    description: "n봉 연속 작아졌으면 참", synonyms: "연속하락 연속" }),
  define({ name: "count", ko: "맞은 횟수", group: "신호", insert: "count(close > open, 20)", args: [series("close > open", "셀 조건. close > open처럼 견주는 식", "c", "조건"), bars("보통 20", "20")],
    description: "최근 n봉 가운데 조건이 맞은 봉 수", synonyms: "횟수 며칠 양봉" }),
  define({ name: "bars_since", ko: "지난 봉 수", group: "신호", insert: "bars_since(close > shift(highest(high, 20), 1))", args: [series("close > shift(highest(high, 20), 1)", "찾을 조건. close > open처럼 견주는 식", "c", "조건")],
    description: "조건이 마지막으로 맞은 뒤 지난 봉 수", synonyms: "며칠째 경과 신고가" }),
  define({ name: "defined", ko: "값이 있음", group: "신호", insert: "defined(sma(close, 60))", args: [series("sma(close, 60)", "값이 있는지 볼 식")], condition: true, onPrice: true,
    description: "값이 있으면 참", synonyms: "결측 빈값" }),
  define({ name: "ichimoku_conversion", ko: "일목 전환선", group: "일목균형표", insert: "ichimoku_conversion(9)", args: [optional("n", "봉 수", "보통 9", "9")], onPrice: true,
    description: "최근 n봉 최고가와 최저가의 가운데", synonyms: "일목" }),
  define({ name: "ichimoku_base", ko: "일목 기준선", group: "일목균형표", insert: "ichimoku_base(26)", args: [optional("n", "봉 수", "보통 26", "26")], onPrice: true,
    description: "최근 n봉 최고가와 최저가의 가운데", synonyms: "일목" }),
  define({ name: "ichimoku_span_a", ko: "일목 선행스팬 1", group: "일목균형표", insert: "ichimoku_span_a()", args: [optional("conversion", "전환선 봉 수", "보통 9", "9"), optional("base", "기준선 봉 수", "보통 26", "26")], onPrice: true,
    description: "전환선과 기준선의 가운데. 앞으로 옮기기 전 값", synonyms: "일목 구름 구름대" }),
  define({ name: "ichimoku_span_b", ko: "일목 선행스팬 2", group: "일목균형표", insert: "ichimoku_span_b(52)", args: [optional("n", "봉 수", "보통 52", "52")], onPrice: true,
    description: "최근 n봉 최고가와 최저가의 가운데. 앞으로 옮기기 전 값", synonyms: "일목 구름 구름대" }),
  define({ name: "abs", ko: "절댓값", group: "계산", insert: "abs(change(close, 1))", args: [series("change(close, 1)", "크기만 볼 값")],
    description: "부호를 뗀 값", synonyms: "크기 부호" }),
  define({ name: "max", ko: "큰 값", group: "계산", insert: "max(close, open)", args: extremeArgs, variadic: true, onPrice: true, example: 'plot(max(close, open), "둘 중 큰 값")',
    description: "넣은 값 가운데 가장 큰 값. 셋 이상도 넣을 수 있음", synonyms: "최대" }),
  define({ name: "min", ko: "작은 값", group: "계산", insert: "min(close, open)", args: extremeArgs, variadic: true, onPrice: true, example: 'plot(min(close, open), "둘 중 작은 값")',
    description: "넣은 값 가운데 가장 작은 값. 셋 이상도 넣을 수 있음", synonyms: "최소" }),
  define({ name: "round", ko: "반올림", group: "계산", insert: "round(rsi(close, 14), 0)", args: [series("rsi(close, 14)", "반올림할 값"), optional("d", "자릿수", "남길 소수 자리", "0")],
    description: "소수 d자리로 반올림", synonyms: "소수점" }),
  define({ name: "log", ko: "로그", group: "계산", insert: "log(volume)", args: [series("volume", "줄여 볼 값")],
    description: "자연로그. 0 이하는 빈 값", synonyms: "대수 ln" }),
  define({ name: "sqrt", ko: "제곱근", group: "계산", insert: "sqrt(volume)", args: [series("volume", "줄여 볼 값")],
    description: "제곱근. 음수는 빈 값", synonyms: "루트" }),
  define({ name: "vwap_n", ko: "N봉 VWAP", group: "평균", insert: "vwap_n(20)", args: [period("보통 20", "20")], onPrice: true,
    description: "최근 n봉의 거래량 가중 평균 가격", synonyms: "평균단가 가중평균" }),
  define({ name: "cum_day", ko: "하루 안 합계", group: "합과 최고·최저", insert: "cum_day(volume)", args: [series("volume", "더할 값. 보통 거래량 volume이나 거래대금 value")],
    description: "날마다 0부터 다시 더한 값", synonyms: "당일 누적 VWAP 오늘" }),
  define({ name: "since", ko: "조건 뒤 합계", group: "합과 최고·최저", insert: "since(close > shift(highest(high, 20), 1), volume)", args: [series("close > shift(highest(high, 20), 1)", "다시 더하기 시작할 조건", "c", "조건"), series("volume", "더할 값")],
    description: "조건이 맞은 봉부터 다시 더한 값", synonyms: "누적 이후 VWAP 급증" }),
  define({ name: "donchian_upper", ko: "돈치안 채널 위", group: "합과 최고·최저", insert: "donchian_upper(20)", args: [period("보통 20", "20")], onPrice: true,
    description: "최근 n봉의 최고가. 이번 봉 포함", synonyms: "돈치안 채널 상단 신고가 띠" }),
  define({ name: "donchian_mid", ko: "돈치안 채널 가운데", group: "합과 최고·최저", insert: "donchian_mid(20)", args: [period("보통 20", "20")], onPrice: true,
    description: "채널 위와 아래의 가운데", synonyms: "돈치안 채널 중심선" }),
  define({ name: "donchian_lower", ko: "돈치안 채널 아래", group: "합과 최고·최저", insert: "donchian_lower(20)", args: [period("보통 20", "20")], onPrice: true,
    description: "최근 n봉의 최저가. 이번 봉 포함", synonyms: "돈치안 채널 하단 신저가 띠" }),
  define({ name: "obv", ko: "OBV 거래량 누적", group: "힘과 속도", insert: "obv()", args: [],
    description: "오른 봉의 거래량은 더하고 내린 봉은 뺀 누적", synonyms: "OBV 거래량 누적" }),
  define({ name: "mfi", ko: "자금 흐름 지수", group: "힘과 속도", insert: "mfi(14)", args: [period("보통 14", "14")],
    description: "거래량을 반영한 과열 지수. 0~100", synonyms: "MFI 자금 과매수 과매도" }),
  define({ name: "cci", ko: "CCI", group: "힘과 속도", insert: "cci(20)", args: [period("보통 20", "20")],
    description: "평균 가격에서 벗어난 정도. 대개 −100~100", synonyms: "상품채널지수 과열 침체" }),
  define({ name: "williams_r", ko: "윌리엄스 %R", group: "힘과 속도", insert: "williams_r(14)", args: [period("보통 14", "14")],
    description: "최근 n봉 가격 범위에서 종가의 위치. −100~0", synonyms: "윌리엄스 과매수 과매도" }),
  define({ name: "adx", ko: "추세의 세기 ADX", group: "힘과 속도", insert: "adx(14)", args: [period("보통 14", "14")],
    description: "추세의 세기. 방향은 없음. 0~100", synonyms: "ADX DMI 추세강도" }),
  define({ name: "di_plus", ko: "오르는 힘 +DI", group: "힘과 속도", insert: "di_plus(14)", args: [period("보통 14", "14")],
    description: "오르는 방향의 세기. 0~100", synonyms: "DMI DI 상승 방향" }),
  define({ name: "di_minus", ko: "내리는 힘 -DI", group: "힘과 속도", insert: "di_minus(14)", args: [period("보통 14", "14")],
    description: "내리는 방향의 세기. 0~100", synonyms: "DMI DI 하락 방향" }),
  define({ name: "keltner_upper", ko: "켈트너 채널 위", group: "흔들림", insert: "keltner_upper(20, 2)", args: keltnerArgs, onPrice: true,
    description: "n봉 지수 평균 + 평균 진폭 × k", synonyms: "켈트너 채널 상단 띠" }),
  define({ name: "keltner_mid", ko: "켈트너 채널 가운데", group: "흔들림", insert: "keltner_mid(20)", args: keltnerArgs, onPrice: true,
    description: "n봉 지수 평균", synonyms: "켈트너 채널 중심선" }),
  define({ name: "keltner_lower", ko: "켈트너 채널 아래", group: "흔들림", insert: "keltner_lower(20, 2)", args: keltnerArgs, onPrice: true,
    description: "n봉 지수 평균 − 평균 진폭 × k", synonyms: "켈트너 채널 하단 띠" }),
  define({ name: "zscore", ko: "평균에서 벗어난 정도", group: "흔들림", insert: "zscore(close, 20)", args: [series(), period("보통 20", "20")],
    description: "평균에서 표준편차의 몇 배 떨어졌는지", synonyms: "zscore 표준점수 이탈" }),
  define({ name: "gap_up", ko: "갭 상승", group: "신호", insert: "gap_up()", args: [], condition: true, onPrice: true,
    description: "시가가 전 봉 고가보다 높으면 참", synonyms: "갭 갭상승" }),
  define({ name: "gap_down", ko: "갭 하락", group: "신호", insert: "gap_down()", args: [], condition: true, onPrice: true,
    description: "시가가 전 봉 저가보다 낮으면 참", synonyms: "갭 갭하락" }),
  define({ name: "tf", ko: "긴 봉의 값", group: "지난 값과 변화", insert: 'tf("1W", sma(close, 5))', args: [required("period", "봉 주기", '"3m", "5m", "10m", "15m", "30m", "60m" 분봉, "1D" 일봉, "1W" 주봉, "1M" 월봉, "1Q" 분기봉, "1Y" 년봉', '"1W"'), series("sma(close, 5)", "긴 봉으로 계산할 식. 시가·고가·저가·종가·거래량·거래대금만 씁니다. 백테스트에서는 뒤에 current=True를 붙일 수 있습니다")], onPrice: true,
    description: "긴 봉으로 계산한 값. 지난 값이 바뀌지 않게 끝난 긴 봉만 씀. 일봉 백테스트에서 tf(\"1W\", 식, current=True)처럼 쓰면 끝난 봉에 더해 이번 주 봉을 그날까지의 값으로 날마다 계산함(\"1M\"은 이번 달). 주·달이 끝나기 전에 신호가 나올 수 있고, 나온 신호와 매매는 뒤에 조건이 깨져도 남음. current=True는 \"1W\"·\"1M\"에서만. 분봉은 차트보다 길고 나누어떨어지는 것만. 분봉은 백테스트에서, 모든 주기는 조건검색에서 못 씀", synonyms: "상위봉 주봉 월봉 일봉 분봉 주기" }),
  define({ name: "symbol", ko: "다른 종목의 값", group: "지난 값과 변화", insert: 'symbol("005930", close)', args: [required("code", "종목 코드", '여섯 자리 종목 코드를 따옴표 안에 씁니다. 한 지표에 3개까지', '"005930"'), series("close", "그 종목의 봉으로 계산할 식. 시가·고가·저가·종가·거래량·거래대금만 씁니다")], example: 'plot(symbol("005930", close), "삼성전자 종가")',
    description: "다른 종목의 봉으로 계산한 값. 같은 시각의 봉이 없으면 비어 있음. 종목은 3개까지, 백테스트와 조건검색에서는 못 씀", synonyms: "다른종목 비교 대장주 상대" }),
  define({ name: "poc", ko: "매물 중심 가격", group: "매물대", insert: "poc(60)", args: [period("보통 60", "60")], onPrice: true,
    description: "최근 n봉에서 거래가 가장 많은 가격(어림)", synonyms: "POC 매물대 매물" }),
  define({ name: "va_high", ko: "매물 구간 위", group: "매물대", insert: "va_high(60)", args: [period("보통 60", "60")], onPrice: true,
    description: "거래의 70%가 모인 구간의 위(어림)", synonyms: "VAH 매물대 매물" }),
  define({ name: "va_low", ko: "매물 구간 아래", group: "매물대", insert: "va_low(60)", args: [period("보통 60", "60")], onPrice: true,
    description: "거래의 70%가 모인 구간의 아래(어림)", synonyms: "VAL 매물대 매물" }),
  define({ name: "correlation", ko: "함께 움직인 정도", group: "계산", insert: "correlation(close, kospi, 20)", args: moveArgs("함께 움직이는지 볼 값. 보통 kospi"),
    description: "두 값이 함께 움직인 정도. −1~1", synonyms: "상관계수 상관 동조" }),
  define({ name: "beta", ko: "베타", group: "계산", insert: "beta(close, kospi, 60)", args: moveArgs("기준으로 삼을 값. 보통 kospi"),
    description: "기준이 1% 움직일 때 값이 움직인 %", synonyms: "베타 민감도 지수" }),
  define({ name: "body", ko: "봉 몸통 길이", group: "계산", insert: "body()", args: [],
    description: "시가와 종가의 차이", synonyms: "몸통 장대" }),
  define({ name: "upper_wick", ko: "윗꼬리 길이", group: "계산", insert: "upper_wick()", args: [],
    description: "고가에서 몸통 위까지의 길이", synonyms: "윗꼬리 꼬리" }),
  define({ name: "lower_wick", ko: "아랫꼬리 길이", group: "계산", insert: "lower_wick()", args: [],
    description: "몸통 아래에서 저가까지의 길이", synonyms: "아랫꼬리 꼬리" }),
];
