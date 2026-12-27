import { ALERT_SCOPE_TEXT } from "../../price-alerts/indicatorAlertText";
import type { DictionaryArg, DictionaryEntry } from "./types";

interface Spec {
  name: string;
  ko: string;
  group: "기호" | "만들기";
  signature: string;
  description: string;
  insert: string;
  example: string;
  synonyms: string;
  covers: readonly string[];
  args?: readonly DictionaryArg[];
  condition?: boolean;
  onPrice?: boolean;
}

function define({ synonyms, args = [], condition = false, onPrice = false, ...spec }: Spec): DictionaryEntry {
  return { ...spec, kind: "syntax", args, synonyms: synonyms.split(" "), condition, onPrice };
}

const arg = (name: string, label: string, help: string, initial: string, optional = false): DictionaryArg => ({ name, label, help, initial, optional });

export const SYNTAX: readonly DictionaryEntry[] = [
  define({ name: "+ − × ÷", ko: "더하고 빼고 곱하고 나누기", group: "기호", signature: "값 / 값 * 100", insert: "(high + low) / 2", example: 'plot((high + low) / 2, "가운데 가격")', onPrice: true,
    description: "사칙 계산. 곱하기는 *, 나누기는 /", synonyms: "사칙 비율 나누기 곱하기 더하기 빼기", covers: [] }),
  define({ name: "> <", ko: "견주기", group: "기호", signature: "값 > 값", insert: "close > open", example: 'plot(1 if close > open else 0, "양봉")', condition: true, onPrice: true,
    description: "맞으면 참. 같음은 ==, 크거나 같음은 >=", synonyms: "비교 크다 작다 조건 양봉", covers: [] }),
  define({ name: "and·or·not", ko: "조건 묶기", group: "기호", signature: "조건 and 조건", insert: "close > open and value > sma(value, 20)", example: 'plot(1 if close > open and value > sma(value, 20) else 0, "거래 실린 양봉")', condition: true, onPrice: true,
    description: "둘 다, 하나라도, 반대", synonyms: "그리고 또는 아닌 동시에", covers: ["and", "or", "not"] }),
  define({ name: "if else", ko: "조건에 따라 고르기", group: "기호", signature: "값 if 조건 else 값", insert: "volume if close > open else 0", example: 'plot(volume if close > open else 0, "오른 날 거래량")',
    description: "조건이 맞으면 앞의 값, 아니면 뒤의 값", synonyms: "만약 이면 아니면 조건", covers: ["if"] }),
  define({ name: "x[n]", ko: "지난 봉의 값", group: "기호", signature: "값[몇 봉 전]", insert: "close[1]", example: 'plot(close[1], "1봉 전 종가")', onPrice: true,
    description: "대괄호에 적은 만큼 앞 봉의 값. shift(값, n)과 같음", synonyms: "첨자 대괄호 어제 전일 과거 이전", covers: [] }),
  define({ name: "+=", ko: "있던 값에 더하기", group: "기호", signature: "이름 += 값", insert: "score = 0\nscore += 1 if close > open else 0", example: 'score = 0\nscore += 1 if close > open else 0\nplot(score)',
    description: "이름에 담긴 값에 더해 다시 담기. -=, *=, /=도 같음", synonyms: "대입 누적 빼기 곱하기 나누기 점수", covers: [] }),
  define({ name: "if:", ko: "봉마다 갈라 담기", group: "기호", signature: "if 조건: … else: …", insert: "if close > open:\n    body_top = close\nelse:\n    body_top = open", example: 'if close > open:\n    body_top = close\nelse:\n    body_top = open\nplot(body_top, "몸통 위")', onPrice: true,
    description: "봉마다 조건에 맞는 갈래(if·elif·else)의 값을 담음. 갈래 안에는 plot·mark·fill처럼 그리는 함수와 alert를 쓰지 않음", synonyms: "만약 아니면 조건 분기 elif else", covers: [] }),
  define({ name: "a, b =", ko: "여러 이름에 한 번에 담기", group: "만들기", signature: "이름, 이름 = 값, 값", insert: "fast, slow = sma(close, 5), sma(close, 20)", example: "fast, slow = sma(close, 5), sma(close, 20)\nplot(fast)\nplot(slow)", onPrice: true,
    description: "한 줄에 여러 값을 담음. bb·macd·stoch의 여러 값도 이렇게 받음", synonyms: "묶음 받기 한번에 대입 튜플", covers: [] }),
  define({ name: "na", ko: "값 없음", group: "기호", signature: "na", insert: "close if close > open else na", example: 'plot(close if close > open else na, "양봉 종가")', onPrice: true,
    description: "값이 없는 칸. 선을 끊거나 for bar in bars 앞에서 처음 값을 비울 때 씀. 값이 있는지는 defined(x)로 봄", synonyms: "결측 빈칸 비움 없음 끊기", covers: ["na"] }),
  define({ name: "for bar in bars", ko: "앞 봉에서 이어 계산하기", group: "만들기", signature: "for bar in bars: …", onPrice: true,
    insert: '평균 = close\nfor bar in bars:\n    평균 += (close - 평균) * 2 / 21\nplot(평균, "이어 계산한 평균")',
    example: '평균 = close\nfor bar in bars:\n    평균 += (close - 평균) * 2 / 21\nplot(평균, "이어 계산한 평균")',
    description: "첫 봉부터 한 봉씩 돌며 앞 봉의 결과를 잇기. 묶음 앞에 처음 값을 적고, 묶음 안에서 바꾸기 전에 읽으면 앞 봉의 값. 그리기 함수는 묶음 밖에 씀", synonyms: "반복 반복문 재귀 누적 이전값 앞값 루프", covers: ["for"] }),
  define({ name: "param", ko: "조절값", group: "만들기", signature: 'param(처음 값, 최소, 최대, label="이름")', insert: 'n = param(20, 5, 60, label="기간")', example: 'n = param(20, 5, 60, label="기간")\nplot(sma(close, n), "평균")', onPrice: true,
    args: [arg("default", "처음 값", "막대가 처음 가리키는 숫자", "20"), arg("lo", "최소", "막대의 왼쪽 끝", "5"), arg("hi", "최대", "막대의 오른쪽 끝", "60"), arg("step", "간격", "막대가 한 번에 움직이는 크기", "1", true), arg("label", "이름", "막대 옆에 보일 이름", "기간", true)],
    description: "막대로 바꾸는 숫자", synonyms: "슬라이더 막대 변수 설정 숫자", covers: ["param"] }),
  define({ name: "plot", ko: "차트에 그리기", group: "만들기", signature: 'plot(값, "이름", color=조건)', insert: 'plot(close, "종가")', example: 'plot(close, "종가")',
    args: [arg("x", "값", "그릴 값", "close"), arg("label", "이름", "차트에 보일 이름. 같은 이름은 한 번만 씁니다. 값이 변수 이름 하나면 빼도 됩니다", "종가"), arg("shift", "옮기기", "그리는 자리만 앞(양수)이나 뒤(음수)로 옮깁니다. -200부터 200까지", "0", true), arg("own_scale", "눈금 따로", "True면 이 선만 눈금을 따로 씁니다. 크기가 많이 다른 값을 겹쳐 그릴 때 씁니다", "False", true), arg("color", "색 조건", "참인 봉은 상승 색, 거짓인 봉은 하락 색으로 그립니다. 참일 때 색은 지표 설정에서 바꿉니다", "close > open", true)],
    description: "값을 차트에 그리기. 값이 변수 이름 하나면 plot(ma)처럼 이름을 빼도 됨", synonyms: "그리기 선 표시 출력", covers: ["plot"] }),
  define({ name: "mark", ko: "봉에 표시 찍기", group: "만들기", signature: 'mark(조건, "이름")', insert: 'mark(cross_up(sma(close, 5), sma(close, 20)), "골든")', example: 'mark(cross_up(sma(close, 5), sma(close, 20)), "골든")', condition: true, onPrice: true,
    args: [arg("c", "조건", "표시를 찍을 봉을 고르는 식", "cross_up(sma(close, 5), sma(close, 20))"), arg("label", "이름", "표시에 붙일 이름. 선·채움과도 겹치지 않게 씁니다", "골든"), arg("at", "자리", '"below"는 봉 아래 ▲, "above"는 봉 위 ▼입니다', '"below"', true)],
    description: "조건이 맞은 봉에 ▲나 ▼ 찍기", synonyms: "표시 신호 화살표 마커", covers: ["mark"] }),
  define({ name: "alert", ko: "알림 울리기", group: "만들기", signature: 'alert(조건, "이름")', insert: 'alert(cross_up(sma(close, 5), sma(close, 20)), "골든")', example: 'alert(cross_up(sma(close, 5), sma(close, 20)), "골든")', condition: true, onPrice: true,
    args: [arg("c", "조건", "막 끝난 봉에서 견줄 식", "cross_up(sma(close, 5), sma(close, 20))"), arg("label", "이름", "알림에 보일 이름. 알림끼리 겹치지 않게 씁니다", "골든")],
    description: `막 끝난 봉에서 조건이 맞으면 알림. ${ALERT_SCOPE_TEXT}`, synonyms: "알림 알람 통지 소리", covers: ["alert"] }),
  define({ name: "fill", ko: "두 선 사이 칠하기", group: "만들기", signature: 'fill(값, 값, "이름")', insert: 'fill(sma(close, 5), sma(close, 20), "추세")', example: 'fill(sma(close, 5), sma(close, 20), "추세")', onPrice: true,
    args: [arg("a", "값 1", "위에 있으면 상승 색", "sma(close, 5)"), arg("b", "값 2", "앞의 값이 이 값보다 아래면 하락 색", "sma(close, 20)"), arg("label", "이름", "선·표시와도 겹치지 않게 씁니다", "추세")],
    description: "두 값 사이 칠하기", synonyms: "채움 구름 띠 색칠", covers: ["fill"] }),
  define({ name: "background", ko: "배경 칠하기", group: "만들기", signature: 'background(조건, "이름")', insert: 'background(close > sma(close, 20), "20일선 위")', example: 'background(close > sma(close, 20), "20일선 위")', condition: true, onPrice: true,
    args: [arg("c", "조건", "배경을 칠할 봉을 고르는 식", "close > sma(close, 20)"), arg("label", "이름", "선·표시·채움과도 겹치지 않게 씁니다", "20일선 위")],
    description: "조건이 맞은 봉의 배경을 가격 창 위아래 끝까지 칠하기. 선·표시와 합쳐 16개까지, 지표에서만 씀", synonyms: "배경색 바탕 구간 색칠", covers: ["background"] }),
  define({ name: "bar_color", ko: "봉 색 바꾸기", group: "만들기", signature: 'bar_color(조건, "이름")', insert: 'bar_color(volume > sma(volume, 20) * 2, "거래 급증")', example: 'bar_color(volume > sma(volume, 20) * 2, "거래 급증")', condition: true, onPrice: true,
    args: [arg("c", "조건", "색을 바꿀 봉을 고르는 식", "volume > sma(volume, 20) * 2"), arg("label", "이름", "선·표시·채움과도 겹치지 않게 씁니다", "거래 급증")],
    description: "조건이 맞은 봉의 몸통과 꼬리 색 바꾸기. 캔들과 바 모양에서 보임. 선·표시와 합쳐 16개까지, 지표에서만 씀", synonyms: "캔들색 강조 색칠 양봉", covers: ["bar_color"] }),
  define({ name: "number", ko: "봉에 숫자 적기", group: "만들기", signature: 'number(조건, 값, "이름")', insert: 'number(cross_up(sma(close, 5), sma(close, 20)), close, "돌파 가격")', example: 'number(cross_up(sma(close, 5), sma(close, 20)), close, "돌파 가격")', condition: true, onPrice: true,
    args: [arg("c", "조건", "숫자를 적을 봉을 고르는 식", "cross_up(sma(close, 5), sma(close, 20))"), arg("x", "값", "적을 값", "close"), arg("label", "이름", "선·표시·채움과도 겹치지 않게 씁니다", "돌파 가격"), arg("at", "자리", '"above"는 봉 위, "below"는 봉 아래입니다', '"above"', true)],
    description: "조건이 맞은 봉에 값을 숫자로 적기. 값이 없는 봉은 비우고 겹치는 숫자는 확대하면 보임. 선·표시와 합쳐 16개까지, 지표에서만 씀", synonyms: "숫자 라벨 값표시 글자", covers: ["number"] }),
  define({ name: "def", ko: "함수 만들기", group: "만들기", signature: "def 이름(인수): … return 값", insert: "def breakout(n):\n    return close > shift(highest(high, n), 1)", example: 'def breakout(n):\n    return close > shift(highest(high, n), 1)\nplot(1 if breakout(20) else 0, "돌파")', onPrice: true,
    args: [arg("name", "이름", "영어로 짓는 함수 이름", "breakout"), arg("params", "인수", "부를 때 넘겨받을 값", "n")],
    description: "계산에 이름을 붙여 다시 쓰기", synonyms: "함수 정의 return 반복", covers: ["def", "return"] }),
];
