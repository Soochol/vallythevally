import type { DictionaryArg, DictionaryEntry, FunctionGroup } from "./types";

const required = (name: string, label: string, help: string, initial: string): DictionaryArg => ({ name, label, help, initial, optional: false });
const optional = (name: string, label: string, help: string, initial: string): DictionaryArg => ({ name, label, help, initial, optional: true });

const series = (initial = "close", help = "계산할 값. 보통 종가 close", name = "x", label = "값") => required(name, label, help, initial);
const bars = (help: string, initial: string) => required("n", "봉 수", help, initial);
const macdArgs = [series(), optional("fast", "빠른 봉 수", "보통 12", "12"), optional("slow", "느린 봉 수", "보통 26", "26"), optional("signal", "신호 봉 수", "보통 9", "9")];
const stochArgs = [optional("k", "%K 봉 수", "최고·최저를 볼 봉 수. 보통 14", "14"), optional("d", "%D 봉 수", "%D를 만들 봉 수. 보통 3", "3"), optional("smooth", "부드럽게", "부드럽게 할 봉 수. 보통 3", "3")];
const bandArgs = (widthHelp: string) => [series(), optional("n", "봉 수", "보통 20", "20"), optional("k", "배수", widthHelp, "2")];
const pair = (first: string, second: string) => [series("sma(close, 5)", first, "a", "값 1"), series("sma(close, 20)", second, "b", "값 2")];

interface Spec {
  name: string;
  ko: string;
  group: FunctionGroup;
  description: string;
  use: string;
  insert: string;
  args: readonly DictionaryArg[];
  synonyms: string;
  related: readonly string[];
  onPrice?: boolean;
  condition?: boolean;
  example?: string;
}

function signatureOf(name: string, args: readonly DictionaryArg[]): string {
  return `${name}(${args.map((arg) => (arg.optional ? `${arg.label} = ${arg.initial}` : arg.label)).join(", ")})`;
}

function define({ synonyms, onPrice = false, condition = false, example, ...spec }: Spec): DictionaryEntry {
  const drawn = condition ? `1 if ${spec.insert} else 0` : spec.insert;
  return { ...spec, kind: "function", signature: signatureOf(spec.name, spec.args), example: example ?? `plot(${drawn}, "${spec.ko}")`, synonyms: synonyms === "" ? [] : synonyms.split(" "), covers: [spec.name], condition, onPrice };
}

const crossExample = (name: string, ko: string) => `plot(sma(close, 5), "5일")\nplot(sma(close, 20), "20일")\nplot(1 if ${name}(sma(close, 5), sma(close, 20)) else 0, "${ko}")`;

export const FUNCTIONS: readonly DictionaryEntry[] = [
  define({ name: "sma", ko: "단순 이동평균", group: "평균", insert: "sma(close, 20)", args: [series(), bars("작으면 빨리 움직이고 크면 부드럽습니다. 보통 5, 20, 60, 120", "20")], onPrice: true,
    description: "최근 n봉의 값을 모두 더해 n으로 나눈 평균입니다. 들쭉날쭉한 값을 부드러운 선으로 만듭니다.", use: "지금 가격이 평소보다 높은지, 추세가 위인지 볼 때 씁니다.", synonyms: "이평 이평선 이동평균선 평균선 ma 정배열 역배열", related: ["ema", "wma"] }),
  define({ name: "ema", ko: "지수 이동평균", group: "평균", insert: "ema(close, 20)", args: [series(), bars("보통 9, 12, 26", "20")], onPrice: true,
    description: "최근 봉에 더 큰 비중을 둔 평균입니다. 단순 이동평균보다 방향이 바뀔 때 빨리 따라갑니다.", use: "빠르게 반응하는 평균선이나 신호선을 만들 때 씁니다.", synonyms: "이평 지수이평 신호선 ma 평균", related: ["sma", "macd"] }),
  define({ name: "wma", ko: "가중 이동평균", group: "평균", insert: "wma(close, 20)", args: [series(), bars("보통 10, 20", "20")], onPrice: true,
    description: "최근 봉일수록 1, 2, 3…처럼 차례로 큰 비중을 주는 평균입니다.", use: "단순 평균은 느리고 지수 평균은 너무 민감할 때 씁니다.", synonyms: "이평 가중이평 ma 평균", related: ["sma", "ema"] }),
  define({ name: "sum", ko: "합계", group: "합과 최고·최저", insert: "sum(program_net, 20)", args: [series("program_net", "더할 값. 보통 program_net, value"), bars("보통 5, 20, 60", "20")],
    description: "최근 n봉의 값을 모두 더합니다.", use: "며칠 동안 얼마나 사고팔았는지처럼 쌓인 양을 볼 때 씁니다.", synonyms: "누적 더하기 순매수합", related: ["sma", "count"] }),
  define({ name: "cum", ko: "처음부터 합계", group: "합과 최고·최저", insert: "cum(program_net)", args: [series("program_net", "더할 값. 보통 순매수나 거래량")],
    description: "차트의 첫 봉부터 그 봉까지 모두 더합니다. 값이 없는 봉은 건너뜁니다.", use: "순매수가 쌓여 가는 모습이나 거래량으로 무게를 둔 평균 가격을 만들 때 씁니다.", synonyms: "누적 누계 쌓기 VWAP", related: ["sum", "time"] }),
  define({ name: "highest", ko: "최고값", group: "합과 최고·최저", insert: "highest(high, 60)", args: [series("high", "보통 고가 high"), bars("52주 신고가는 일봉으로 약 250", "60")], onPrice: true,
    description: "최근 n봉 가운데 가장 큰 값입니다. 오늘 봉도 포함합니다.", use: "신고가 선을 긋거나 고점에서 얼마나 내려왔는지 볼 때 씁니다.", synonyms: "신고가 고점 전고점 저항 돌파 박스", related: ["lowest", "shift"] }),
  define({ name: "lowest", ko: "최저값", group: "합과 최고·최저", insert: "lowest(low, 60)", args: [series("low", "보통 저가 low"), bars("보통 20, 60", "60")], onPrice: true,
    description: "최근 n봉 가운데 가장 작은 값입니다. 오늘 봉도 포함합니다.", use: "신저가 선이나 지지선을 그을 때 씁니다.", synonyms: "신저가 저점 전저점 지지 박스", related: ["highest"] }),
  define({ name: "rsi", ko: "RSI", group: "힘과 속도", insert: "rsi(close, 14)", args: [series(), optional("n", "봉 수", "보통 14. 작을수록 크게 출렁입니다", "14")],
    description: "최근 오른 폭과 내린 폭을 견주어 0부터 100까지로 나타냅니다. 50보다 크면 오르는 힘이 더 셉니다.", use: "너무 많이 올랐거나 내렸는지 볼 때 씁니다. 흔히 70 위를 과열, 30 아래를 침체로 봅니다.", synonyms: "상대강도 과매수 과매도 과열 침체", related: ["stoch_k", "roc"] }),
  define({ name: "macd", ko: "MACD", group: "힘과 속도", insert: "macd(close)", args: macdArgs,
    description: "빠른 지수 평균에서 느린 지수 평균을 뺀 값입니다. 0보다 크면 최근 흐름이 더 강합니다.", use: "추세가 바뀌는 때를 볼 때 씁니다.", synonyms: "추세 이평차이", related: ["macd_signal", "macd_hist"] }),
  define({ name: "macd_signal", ko: "MACD 신호선", group: "힘과 속도", insert: "macd_signal(close)", args: macdArgs,
    description: "MACD를 한 번 더 부드럽게 만든 선입니다.", use: "MACD가 이 선을 위로 뚫는지, 아래로 뚫는지 볼 때 씁니다.", synonyms: "시그널", related: ["macd", "macd_hist"] }),
  define({ name: "macd_hist", ko: "MACD 막대", group: "힘과 속도", insert: "macd_hist(close)", args: macdArgs,
    description: "MACD에서 신호선을 뺀 값입니다. 0을 넘으면 MACD가 신호선 위로 올라선 것입니다.", use: "힘이 붙는지 빠지는지를 막대로 볼 때 씁니다.", synonyms: "오실레이터 히스토그램", related: ["macd", "macd_signal"] }),
  define({ name: "stoch_k", ko: "스토캐스틱 %K", group: "힘과 속도", insert: "stoch_k(14, 3, 3)", args: stochArgs,
    description: "최근 k봉의 최저와 최고 사이에서 종가가 어디쯤인지 0부터 100까지로 나타냅니다.", use: "단기 과열과 침체를 볼 때 씁니다. 흔히 80 위, 20 아래를 봅니다.", synonyms: "스토캐스틱 과매수 과매도", related: ["stoch_d", "rsi"] }),
  define({ name: "stoch_d", ko: "스토캐스틱 %D", group: "힘과 속도", insert: "stoch_d(14, 3, 3)", args: stochArgs,
    description: "스토캐스틱 %K의 평균입니다. %K보다 천천히 움직입니다.", use: "%K와 함께 그려 서로 엇갈리는 때를 볼 때 씁니다.", synonyms: "스토캐스틱", related: ["stoch_k"] }),
  define({ name: "roc", ko: "변화율", group: "힘과 속도", insert: "roc(close, 20)", args: [series(), bars("일봉 20이면 약 한 달", "20")],
    description: "n봉 전보다 몇 퍼센트 바뀌었는지입니다.", use: "최근 한 달 수익률처럼 얼마나 빨리 올랐는지 볼 때 씁니다.", synonyms: "수익률 등락률 모멘텀 상승률", related: ["pct_change", "momentum"] }),
  define({ name: "momentum", ko: "모멘텀", group: "힘과 속도", insert: "momentum(close, 10)", args: [series(), bars("보통 10", "10")],
    description: "지금 값에서 n봉 전 값을 뺀 차이입니다. 퍼센트가 아니라 원래 단위로 나옵니다.", use: "오르는 폭이 커지는지 줄어드는지 볼 때 씁니다.", synonyms: "속도 힘", related: ["roc", "change"] }),
  define({ name: "stdev", ko: "표준편차", group: "흔들림", insert: "stdev(close, 20)", args: [series(), bars("보통 20", "20")],
    description: "값이 평균에서 얼마나 흩어져 있는지입니다. 클수록 많이 흔들립니다.", use: "직접 띠를 만들거나 조용한 때와 요란한 때를 나눌 때 씁니다.", synonyms: "변동성 흔들림", related: ["bb_upper", "atr"] }),
  define({ name: "true_range", ko: "하루 진폭", group: "흔들림", insert: "true_range()", args: [],
    description: "그 봉이 움직인 폭입니다. 전날 종가와 벌어진 틈까지 넣어 잽니다.", use: "갭까지 포함한 실제 움직임을 볼 때 씁니다.", synonyms: "변동폭 갭 tr", related: ["atr"] }),
  define({ name: "atr", ko: "평균 진폭", group: "흔들림", insert: "atr(14)", args: [optional("n", "봉 수", "보통 14", "14")],
    description: "하루 진폭을 n봉 동안 평균 낸 값입니다. 보통 하루에 얼마나 움직이는지 원 단위로 알려 줍니다.", use: "손절 폭을 정하거나 요즘 얼마나 흔들리는지 볼 때 씁니다.", synonyms: "변동성 손절 흔들림", related: ["true_range", "stdev"] }),
  define({ name: "bb_upper", ko: "볼린저 밴드 위", group: "흔들림", insert: "bb_upper(close, 20, 2)", args: bandArgs("띠의 폭. 보통 2"), onPrice: true,
    description: "평균선에서 표준편차의 k배만큼 위에 그은 선입니다.", use: "가격이 평소 범위의 위쪽 끝에 닿았는지 볼 때 씁니다.", synonyms: "볼밴 밴드 띠 상단", related: ["bb_mid", "bb_lower"] }),
  define({ name: "bb_mid", ko: "볼린저 밴드 가운데", group: "흔들림", insert: "bb_mid(close, 20)", args: bandArgs("가운데 선에는 영향이 없습니다"), onPrice: true,
    description: "볼린저 밴드의 가운데 선입니다. 단순 이동평균과 같습니다.", use: "위아래 띠와 함께 그릴 때 씁니다.", synonyms: "볼밴 밴드 중심선", related: ["bb_upper", "bb_lower"] }),
  define({ name: "bb_lower", ko: "볼린저 밴드 아래", group: "흔들림", insert: "bb_lower(close, 20, 2)", args: bandArgs("띠의 폭. 보통 2"), onPrice: true,
    description: "평균선에서 표준편차의 k배만큼 아래에 그은 선입니다.", use: "가격이 평소 범위의 아래쪽 끝에 닿았는지 볼 때 씁니다.", synonyms: "볼밴 밴드 띠 하단", related: ["bb_upper", "bb_mid"] }),
  define({ name: "shift", ko: "몇 봉 전 값", group: "지난 값과 변화", insert: "shift(close, 1)", args: [series(), bars("0부터. 앞으로 올 봉은 볼 수 없습니다", "1")], onPrice: true,
    description: "n봉 전의 값을 가져옵니다. 1이면 바로 앞 봉입니다.", use: "어제 값과 견주거나, 오늘을 뺀 최고가를 만들 때 씁니다.", synonyms: "어제 전일 과거 이전", related: ["change", "highest"] }),
  define({ name: "change", ko: "전과의 차이", group: "지난 값과 변화", insert: "change(close, 1)", args: [series(), optional("n", "봉 수", "비교할 봉이 몇 봉 전인지", "1")],
    description: "지금 값에서 n봉 전 값을 뺍니다.", use: "전날보다 얼마나 올랐는지 원 단위로 볼 때 씁니다.", synonyms: "전일대비 증감", related: ["pct_change", "shift"] }),
  define({ name: "pct_change", ko: "전과의 변화율", group: "지난 값과 변화", insert: "pct_change(close, 1)", args: [series(), optional("n", "봉 수", "비교할 봉이 몇 봉 전인지", "1")],
    description: "n봉 전보다 몇 퍼센트 바뀌었는지입니다. 안 쓰면 바로 앞 봉과 견줍니다.", use: "매일의 등락률을 볼 때 씁니다.", synonyms: "등락률 퍼센트 수익률", related: ["roc", "change"] }),
  define({ name: "cross_up", ko: "위로 뚫음", group: "신호", insert: "cross_up(sma(close, 5), sma(close, 20))", args: pair("뚫는 값", "뚫리는 값"), condition: true, onPrice: true, example: crossExample("cross_up", "위로 뚫음"),
    description: "앞의 값이 뒤의 값을 아래에서 위로 막 넘어선 봉만 참입니다.", use: "골든크로스처럼 넘어선 순간을 찾을 때 씁니다.", synonyms: "골든크로스 돌파 상향돌파", related: ["cross_down"] }),
  define({ name: "cross_down", ko: "아래로 뚫음", group: "신호", insert: "cross_down(sma(close, 5), sma(close, 20))", args: pair("뚫는 값", "뚫리는 값"), condition: true, onPrice: true, example: crossExample("cross_down", "아래로 뚫음"),
    description: "앞의 값이 뒤의 값을 위에서 아래로 막 내려간 봉만 참입니다.", use: "데드크로스나 평균선 이탈을 찾을 때 씁니다.", synonyms: "데드크로스 이탈 하향돌파", related: ["cross_up"] }),
  define({ name: "rising", ko: "연속 오름", group: "신호", insert: "rising(close, 3)", args: [series(), bars("보통 3", "3")], condition: true, onPrice: true,
    description: "n봉 내내 앞 봉보다 커졌으면 참입니다.", use: "사흘 연속 오른 때를 찾을 때 씁니다.", synonyms: "연속상승 연속", related: ["falling"] }),
  define({ name: "falling", ko: "연속 내림", group: "신호", insert: "falling(close, 3)", args: [series(), bars("보통 3", "3")], condition: true, onPrice: true,
    description: "n봉 내내 앞 봉보다 작아졌으면 참입니다.", use: "사흘 연속 내린 때를 찾을 때 씁니다.", synonyms: "연속하락 연속", related: ["rising"] }),
  define({ name: "count", ko: "맞은 횟수", group: "신호", insert: "count(close > open, 20)", args: [series("close > open", "셀 조건. close > open처럼 견주는 식", "c", "조건"), bars("보통 20", "20")],
    description: "최근 n봉 가운데 조건이 맞은 봉이 몇 개인지 셉니다.", use: "20일 중 며칠이 양봉이었는지처럼 자주 일어났는지 볼 때 씁니다.", synonyms: "횟수 며칠 양봉", related: ["bars_since", "sum"] }),
  define({ name: "bars_since", ko: "지난 봉 수", group: "신호", insert: "bars_since(close > shift(highest(high, 20), 1))", args: [series("close > shift(highest(high, 20), 1)", "찾을 조건. close > open처럼 견주는 식", "c", "조건")],
    description: "조건이 마지막으로 맞은 뒤 몇 봉이 지났는지입니다. 맞은 봉에서는 0입니다.", use: "신고가를 낸 지 며칠 됐는지 볼 때 씁니다.", synonyms: "며칠째 경과 신고가", related: ["count"] }),
  define({ name: "defined", ko: "값이 있음", group: "신호", insert: "defined(sma(close, 60))", args: [series("sma(close, 60)", "값이 있는지 볼 식")], condition: true, onPrice: true,
    description: "값을 계산할 수 있는 봉이면 참입니다. 봉이 모자란 앞부분은 거짓입니다.", use: "60일 평균처럼 앞부분이 비는 값을 다룰 때 씁니다.", synonyms: "결측 빈값", related: [] }),
  define({ name: "ichimoku_conversion", ko: "일목 전환선", group: "일목균형표", insert: "ichimoku_conversion(9)", args: [optional("n", "봉 수", "보통 9", "9")], onPrice: true,
    description: "최근 n봉의 최고가와 최저가를 더해 반으로 나눈 값입니다.", use: "단기 흐름을 볼 때 씁니다.", synonyms: "일목", related: ["ichimoku_base"] }),
  define({ name: "ichimoku_base", ko: "일목 기준선", group: "일목균형표", insert: "ichimoku_base(26)", args: [optional("n", "봉 수", "보통 26", "26")], onPrice: true,
    description: "전환선과 같은 계산을 더 긴 기간으로 합니다.", use: "중기 흐름의 기준으로 봅니다.", synonyms: "일목", related: ["ichimoku_conversion"] }),
  define({ name: "ichimoku_span_a", ko: "일목 선행스팬 1", group: "일목균형표", insert: "ichimoku_span_a()", args: [optional("conversion", "전환선 봉 수", "보통 9", "9"), optional("base", "기준선 봉 수", "보통 26", "26")], onPrice: true,
    description: "전환선과 기준선의 가운데 값입니다. 앞으로 밀지 않고 그 봉에서 계산한 값을 줍니다. 차트에서는 plot의 shift=25로 옮겨 그립니다.", use: "구름대의 한쪽 끝을 그릴 때 씁니다.", synonyms: "일목 구름 구름대", related: ["ichimoku_span_b"] }),
  define({ name: "ichimoku_span_b", ko: "일목 선행스팬 2", group: "일목균형표", insert: "ichimoku_span_b(52)", args: [optional("n", "봉 수", "보통 52", "52")], onPrice: true,
    description: "최근 n봉의 최고가와 최저가의 가운데 값입니다. 앞으로 밀지 않은 값입니다. 차트에서는 plot의 shift=25로 옮겨 그립니다.", use: "구름대의 다른 쪽 끝을 그릴 때 씁니다.", synonyms: "일목 구름 구름대", related: ["ichimoku_span_a"] }),
  define({ name: "abs", ko: "절댓값", group: "계산", insert: "abs(change(close, 1))", args: [series("change(close, 1)", "크기만 볼 값")],
    description: "빼기 기호를 떼고 크기만 남깁니다.", use: "오르든 내리든 얼마나 움직였는지 볼 때 씁니다.", synonyms: "크기 부호", related: ["max"] }),
  define({ name: "max", ko: "둘 중 큰 값", group: "계산", insert: "max(close, open)", args: [series("close", "첫째 값", "a", "값 1"), series("open", "둘째 값", "b", "값 2")], onPrice: true,
    description: "두 값 가운데 큰 쪽을 고릅니다.", use: "봉 몸통의 윗부분처럼 큰 쪽만 필요할 때 씁니다.", synonyms: "최대", related: ["min", "highest"] }),
  define({ name: "min", ko: "둘 중 작은 값", group: "계산", insert: "min(close, open)", args: [series("close", "첫째 값", "a", "값 1"), series("open", "둘째 값", "b", "값 2")], onPrice: true,
    description: "두 값 가운데 작은 쪽을 고릅니다.", use: "봉 몸통의 아랫부분처럼 작은 쪽만 필요할 때 씁니다.", synonyms: "최소", related: ["max", "lowest"] }),
  define({ name: "round", ko: "반올림", group: "계산", insert: "round(rsi(close, 14), 0)", args: [series("rsi(close, 14)", "반올림할 값"), optional("d", "자릿수", "남길 소수 자리", "0")],
    description: "소수점 아래를 정리합니다.", use: "숫자를 짧게 보고 싶을 때 씁니다.", synonyms: "소수점", related: [] }),
  define({ name: "log", ko: "로그", group: "계산", insert: "log(volume)", args: [series("volume", "줄여 볼 값")],
    description: "아주 큰 값의 차이를 줄여서 보여 줍니다. 0 이하는 비워 둡니다.", use: "거래량처럼 봉마다 차이가 너무 클 때 씁니다.", synonyms: "대수 ln", related: ["sqrt"] }),
  define({ name: "sqrt", ko: "제곱근", group: "계산", insert: "sqrt(volume)", args: [series("volume", "줄여 볼 값")],
    description: "두 번 곱해서 그 값이 되는 수입니다.", use: "로그보다 약하게 큰 값을 줄일 때 씁니다.", synonyms: "루트", related: ["log"] }),
];
