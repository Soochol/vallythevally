import type { DictionaryEntry, RecipeGroup } from "./types";

function recipe(name: string, ko: string, group: RecipeGroup, description: string, code: string, synonyms: string, onPrice = false, example = code): DictionaryEntry {
  return { kind: "recipe", name, ko, group, signature: "", description, args: [], insert: code, example, synonyms: synonyms.split(" "), covers: [], condition: false, onPrice };
}

const SUPERTREND = `가운데 = (high + low) / 2
폭 = 3 * atr(10)
아래, 위, 오름 = na, na, False

for bar in bars:
    if defined(폭):
        처음 = not defined(아래)
        if 처음 or 가운데 - 폭 > 아래 or close[1] < 아래:
            아래 = 가운데 - 폭
        if 처음 or 가운데 + 폭 < 위 or close[1] > 위:
            위 = 가운데 + 폭
        오름 = not 처음 and (close >= 아래 if 오름 else close > 위)

추세선 = 아래 if 오름 else 위
plot(추세선, "슈퍼트렌드")`;

const SKIPPING_AVERAGE = `양봉값 = close if close > open else na
평균 = na

for bar in bars:
    if defined(양봉값):
        평균 = 평균 + (양봉값 - 평균) * 0.2 if defined(평균) else 양봉값

plot(평균, "양봉 종가 평균")`;

export const RECIPES: readonly DictionaryEntry[] = [
  recipe("ma20", "20일 평균선 그리기", "평균과 추세", "종가의 20봉 평균", 'plot(sma(close, 20), "20일 평균")', "이평 이동평균 추세", true),
  recipe("supertrend-code", "슈퍼트렌드를 코드로", "평균과 추세", "앞 봉의 위아래 선을 이어 계산", SUPERTREND, "추세선 반복 for bars 이어 계산", true),
  recipe("skipping-average", "값이 빈 봉은 건너뛰는 평균", "평균과 추세", "양봉의 종가만 이어서 평균. defined로 빈 봉을 거름", SKIPPING_AVERAGE, "결측 defined na 반복 for bars", true),
  recipe("value-ratio", "거래대금이 평소의 몇 배인지", "거래와 수급", "1이면 평소만큼, 3이면 평소의 세 배", 'plot(value / sma(value, 20), "평소 대비")', "거래량 급증 평균 배수"),
  recipe("program-sum", "프로그램이 5일 동안 산 금액", "거래와 수급", "0보다 크면 산 금액이 더 많음", 'plot(sum(program_net, 5), "프로그램 5일")', "순매수 수급 누적"),
  recipe("golden-cross", "골든크로스가 난 날", "평균과 추세", "5일 평균이 20일 평균을 위로 넘어선 날에 막대", 'plot(1 if cross_up(sma(close, 5), sma(close, 20)) else 0, "골든크로스")', "돌파 매수신호 이평", true,
    'plot(sma(close, 5), "5일")\nplot(sma(close, 20), "20일")\nplot(1 if cross_up(sma(close, 5), sma(close, 20)) else 0, "골든크로스")'),
  recipe("from-high", "고점에서 얼마나 내려왔는지", "위치와 비교", "60봉 최고가와의 거리(%). 0이면 신고가", 'plot((close / highest(high, 60) - 1) * 100, "고점 대비")', "신고가 하락폭 낙폭"),
  recipe("disparity", "평균선에서 얼마나 벌어졌는지", "평균과 추세", "이격도. 100이면 20일 평균과 같은 가격", 'plot(close / sma(close, 20) * 100, "이격도")', "이격 괴리"),
  recipe("overheat", "과열과 침체 보기", "흔들림과 과열", "RSI와 70, 30 선", 'plot(rsi(close, 14), "RSI")\nplot(70, "과열")\nplot(30, "침체")', "과매수 과매도"),
  recipe("band", "평소 움직이는 범위 띠", "흔들림과 과열", "볼린저 밴드. 20봉 평균 위아래로 표준편차 두 배", 'plot(bb_upper(close, 20, 2), "위")\nplot(bb_mid(close, 20), "가운데")\nplot(bb_lower(close, 20, 2), "아래")', "볼린저 볼밴 변동성", true),
  recipe("daily-range", "하루에 보통 몇 퍼센트 움직이는지", "흔들림과 과열", "평균 진폭 ÷ 종가", 'plot(atr(14) / close * 100, "하루 진폭 %")', "변동성 흔들림"),
  recipe("up-volume", "오른 날의 거래량만 보기", "거래와 수급", "내린 날은 0", 'plot(volume if close > open else 0, "오른 날 거래량")', "양봉 거래량"),
  recipe("day-vwap", "당일 VWAP", "평균 단가와 매물", "그날 거래의 평균 가격. 날마다 새로 계산", 'plot(cum_day(value) / cum_day(volume), "당일 VWAP")', "VWAP 당일 평균단가", true),
  recipe("burst-vwap", "거래 급증 뒤 VWAP", "평균 단가와 매물", "거래량이 평소의 세 배를 넘은 봉부터의 평균 가격", 'burst = volume > sma(volume, 20) * 3\nplot(since(burst, value) / since(burst, volume), "급증 뒤 VWAP")', "VWAP 급증 거래량 기준점", true),
  recipe("trend-fill", "추세 색칠과 골든 표시", "평균과 추세", "5일과 20일 평균 사이를 칠하고 골든크로스에 표시", 'fast = sma(close, 5)\nslow = sma(close, 20)\nfill(fast, slow, "추세")\nmark(cross_up(fast, slow), "골든", at="below")', "골든크로스 채움 표시 이평", true),
  recipe("versus-kospi", "코스피보다 센지", "위치와 비교", "60봉 동안 코스피보다 더 올랐으면 100보다 큼", 'plot((close / shift(close, 60)) / (kospi / shift(kospi, 60)) * 100, "코스피 대비")', "상대강도 지수 코스피"),
  recipe("weekly-line", "일봉에 5주선", "평균과 추세", "끝난 주봉으로 계산한 5주 평균", 'plot(tf("1W", sma(close, 5)), "5주선")', "주봉 상위봉 이평", true),
  recipe("regular-volume", "정규장 거래량", "거래와 수급", "장전과 장후를 뺀 당일 누적. 1~60분봉", 'plot(cum_day(volume if session == 1 else 0), "정규장 거래량")', "정규장 장전 장후 누적"),
  recipe("volume-center", "매물이 몰린 가격", "평균 단가와 매물", "최근 60봉에서 거래가 가장 많은 가격(어림)", 'plot(poc(60), "매물 중심")', "매물대 POC 지지 저항", true),
];
