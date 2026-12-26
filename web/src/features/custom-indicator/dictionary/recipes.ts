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
  recipe("day-vwap", "당일 VWAP", "그날 거래의 평균 가격입니다. 날이 바뀌면 새로 셈합니다.", "오늘 산 사람들이 이익인지 볼 때 씁니다.", 'plot(cum_day(value) / cum_day(volume), "당일 VWAP")', "VWAP 당일 평균단가", true),
  recipe("burst-vwap", "거래 급증 뒤 VWAP", "거래량이 평소의 세 배를 넘은 봉부터 셈한 평균 가격입니다.", "큰 거래가 터진 뒤의 평균 단가를 볼 때 씁니다.", 'burst = volume > sma(volume, 20) * 3\nplot(since(burst, value) / since(burst, volume), "급증 뒤 VWAP")', "VWAP 급증 거래량 기준점", true),
  recipe("trend-fill", "추세 색칠과 골든 표시", "5일·20일 평균 사이를 칠하고 골든크로스 봉에 표시를 찍습니다.", "흐름이 바뀐 곳을 한눈에 볼 때 씁니다.", 'fast = sma(close, 5)\nslow = sma(close, 20)\nfill(fast, slow, "추세")\nmark(cross_up(fast, slow), "골든", at="below")', "골든크로스 채움 표시 이평", true),
  recipe("versus-kospi", "코스피보다 센지", "60봉 전부터 코스피보다 더 올랐으면 100보다 큽니다.", "시장보다 강한 종목인지 볼 때 씁니다.", 'plot((close / shift(close, 60)) / (kospi / shift(kospi, 60)) * 100, "코스피 대비")', "상대강도 지수 코스피"),
  recipe("weekly-line", "일봉에 5주선", "끝난 주봉으로 셈한 5주 평균선입니다.", "일봉 차트에서 주봉 흐름을 함께 볼 때 씁니다.", 'plot(tf("1W", sma(close, 5)), "5주선")', "주봉 상위봉 이평", true),
  recipe("regular-volume", "정규장 거래량", "장전과 장후를 뺀 당일 누적 거래량입니다. 1분~60분 봉에서 나옵니다.", "정규장에 거래가 얼마나 쌓였는지 볼 때 씁니다.", 'plot(cum_day(volume if session == 1 else 0), "정규장 거래량")', "정규장 장전 장후 누적"),
  recipe("volume-center", "매물이 몰린 가격", "최근 60봉에서 거래가 가장 많은 가격입니다. 봉 안의 거래를 고르게 나눈 어림입니다.", "지지나 저항 가격을 가늠할 때 씁니다.", 'plot(poc(60), "매물 중심")', "매물대 POC 지지 저항", true),
];
