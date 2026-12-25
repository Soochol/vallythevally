import type { DictionaryEntry } from "./types";

function recipe(name: string, ko: string, description: string, use: string, code: string, synonyms: string, onPrice = false, example = code): DictionaryEntry {
  return { kind: "recipe", name, ko, group: "하고 싶은 것", signature: "", description, use, args: [], insert: code, example, synonyms: synonyms.split(" "), related: [], covers: [], condition: false, onPrice };
}

export const RECIPES: readonly DictionaryEntry[] = [
  recipe("ma20", "20일 평균선 그리기", "가격 위에 평균선을 얹습니다.", "가격의 큰 흐름을 볼 때 씁니다.", 'plot(sma(close, 20), "20일 평균")', "이평 이동평균 추세", true),
  recipe("value-ratio", "거래대금이 평소의 몇 배인지", "1이면 평소만큼, 3이면 평소의 세 배입니다.", "갑자기 거래가 몰린 날을 찾을 때 씁니다.", 'plot(value / sma(value, 20), "평소 대비")', "거래량 급증 평균 배수"),
  recipe("program-sum", "프로그램이 5일 동안 산 금액", "0보다 위면 산 금액이 더 많습니다.", "프로그램이 며칠째 사는지 파는지 볼 때 씁니다.", 'plot(sum(program_net, 5), "프로그램 5일")', "순매수 수급 누적"),
  recipe("golden-cross", "골든크로스가 난 날", "5일 평균이 20일 평균을 위로 뚫은 날에 막대를 세웁니다.", "흐름이 위로 바뀐 때를 찾을 때 씁니다.", 'plot(1 if cross_up(sma(close, 5), sma(close, 20)) else 0, "골든크로스")', "돌파 매수신호 이평", true,
    'plot(sma(close, 5), "5일")\nplot(sma(close, 20), "20일")\nplot(1 if cross_up(sma(close, 5), sma(close, 20)) else 0, "골든크로스")'),
  recipe("from-high", "고점에서 얼마나 내려왔는지", "60봉 최고가와의 거리를 퍼센트로 봅니다. 0이면 신고가입니다.", "많이 눌린 종목인지 볼 때 씁니다.", 'plot((close / highest(high, 60) - 1) * 100, "고점 대비")', "신고가 하락폭 낙폭"),
  recipe("disparity", "평균선에서 얼마나 벌어졌는지", "100이면 20일 평균과 같은 가격입니다. 이격도라고 부릅니다.", "평균에서 너무 멀어졌는지 볼 때 씁니다.", 'plot(close / sma(close, 20) * 100, "이격도")', "이격 괴리"),
  recipe("overheat", "과열과 침체 보기", "RSI와 70, 30 선을 함께 그립니다.", "너무 올랐거나 너무 내린 때를 볼 때 씁니다.", 'plot(rsi(close, 14), "RSI")\nplot(70, "과열")\nplot(30, "침체")', "과매수 과매도"),
  recipe("band", "평소 움직이는 범위 띠", "볼린저 밴드입니다. 띠 밖으로 나가면 평소보다 크게 움직인 것입니다.", "가격이 평소 범위를 벗어났는지 볼 때 씁니다.", 'plot(bb_upper(close, 20, 2), "위")\nplot(bb_mid(close, 20), "가운데")\nplot(bb_lower(close, 20, 2), "아래")', "볼린저 볼밴 변동성", true),
  recipe("daily-range", "하루에 보통 몇 퍼센트 움직이는지", "평균 진폭을 가격으로 나눕니다.", "손절 폭을 정할 때 씁니다.", 'plot(atr(14) / close * 100, "하루 진폭 %")', "변동성 흔들림"),
  recipe("up-volume", "오른 날의 거래량만 보기", "내린 날은 0으로 둡니다.", "오를 때 거래가 실렸는지 볼 때 씁니다.", 'plot(volume if close > open else 0, "오른 날 거래량")', "양봉 거래량"),
];
