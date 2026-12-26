import type { DictionaryArg, DictionaryEntry } from "./types";

interface Spec {
  name: string;
  ko: string;
  group: "기호" | "만들기";
  signature: string;
  description: string;
  use: string;
  insert: string;
  example: string;
  synonyms: string;
  related: readonly string[];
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
    description: "값끼리 계산합니다. 곱하기는 *, 나누기는 /로 씁니다. 먼저 계산할 곳은 괄호로 묶습니다.", use: "두 값의 비율이나 차이를 볼 때 씁니다.", synonyms: "사칙 비율 나누기 곱하기 더하기 빼기", related: [], covers: [] }),
  define({ name: "> <", ko: "견주기", group: "기호", signature: "값 > 값", insert: "close > open", example: 'plot(1 if close > open else 0, "양봉")', condition: true, onPrice: true,
    description: "앞이 크면 참, 아니면 거짓입니다. >= 는 크거나 같음, == 는 같음입니다.", use: "양봉인지, 평균선 위인지처럼 조건을 만들 때 씁니다.", synonyms: "비교 크다 작다 조건 양봉", related: ["and·or·not"], covers: [] }),
  define({ name: "and·or·not", ko: "조건 묶기", group: "기호", signature: "조건 and 조건", insert: "close > open and value > sma(value, 20)", example: 'plot(1 if close > open and value > sma(value, 20) else 0, "거래 실린 양봉")', condition: true, onPrice: true,
    description: "and는 둘 다, or는 하나라도 맞으면 참입니다. not은 반대로 뒤집습니다.", use: "조건을 여러 개 함께 볼 때 씁니다.", synonyms: "그리고 또는 아닌 동시에", related: ["> <"], covers: ["and", "or", "not"] }),
  define({ name: "if else", ko: "조건에 따라 고르기", group: "기호", signature: "값 if 조건 else 값", insert: "volume if close > open else 0", example: 'plot(volume if close > open else 0, "오른 날 거래량")',
    description: "조건이 맞으면 앞의 값, 아니면 뒤의 값을 씁니다.", use: "오른 날의 거래량만 보는 것처럼 골라서 그릴 때 씁니다.", synonyms: "만약 이면 아니면 조건", related: ["> <"], covers: ["if"] }),
  define({ name: "param", ko: "조절값", group: "만들기", signature: 'param(처음 값, 최소, 최대, label="이름")', insert: 'n = param(20, 5, 60, label="기간")', example: 'n = param(20, 5, 60, label="기간")\nplot(sma(close, n), "평균")', onPrice: true,
    args: [arg("default", "처음 값", "막대가 처음 가리키는 숫자", "20"), arg("lo", "최소", "막대의 왼쪽 끝", "5"), arg("hi", "최대", "막대의 오른쪽 끝", "60"), arg("step", "간격", "막대가 한 번에 움직이는 크기", "1", true), arg("label", "이름", "막대 옆에 보일 이름", "기간", true)],
    description: "편집기 아래에 움직이는 막대를 만듭니다. 막대를 움직이면 그 차트의 값만 바뀌고 코드는 그대로입니다.", use: "자주 바꿔 볼 숫자에 씁니다.", synonyms: "슬라이더 막대 변수 설정 숫자", related: ["plot"], covers: ["param"] }),
  define({ name: "plot", ko: "차트에 그리기", group: "만들기", signature: 'plot(값, "이름", color=조건)', insert: 'plot(close, "종가")', example: 'plot(close, "종가")',
    args: [arg("x", "값", "그릴 값", "close"), arg("label", "이름", "차트에 보일 이름. 같은 이름은 한 번만 씁니다", "종가"), arg("shift", "옮기기", "그리는 자리만 앞(양수)이나 뒤(음수)로 옮깁니다. -200부터 200까지", "0", true), arg("own_scale", "눈금 따로", "True면 이 선만 눈금을 따로 씁니다. 크기가 많이 다른 값을 겹쳐 그릴 때 씁니다", "False", true), arg("color", "색 조건", "참인 봉은 상승 색, 거짓인 봉은 하락 색으로 그립니다. 참일 때 색은 지표 설정에서 바꿉니다", "close > open", true)],
    description: "값을 차트에 그립니다. color에 조건을 넣으면 봉마다 색이 바뀝니다. 선·표시·채움은 한 지표에 합쳐 16개까지입니다.", use: "만든 값을 눈으로 보고 싶을 때 씁니다. 조건은 1 if 조건 else 0으로 바꿔 그립니다.", synonyms: "그리기 선 표시 출력", related: ["param"], covers: ["plot"] }),
  define({ name: "mark", ko: "봉에 표시 찍기", group: "만들기", signature: 'mark(조건, "이름")', insert: 'mark(cross_up(sma(close, 5), sma(close, 20)), "골든")', example: 'mark(cross_up(sma(close, 5), sma(close, 20)), "골든")', condition: true, onPrice: true,
    args: [arg("c", "조건", "표시를 찍을 봉을 고르는 식", "cross_up(sma(close, 5), sma(close, 20))"), arg("label", "이름", "표시에 붙일 이름. 선·채움과도 겹치지 않게 씁니다", "골든"), arg("at", "자리", '"below"는 봉 아래 ▲, "above"는 봉 위 ▼입니다', '"below"', true)],
    description: "조건이 맞은 봉에 ▲나 ▼와 이름을 붙입니다. 아래 패널에 놓은 지표도 표시는 봉에 찍습니다.", use: "신호가 난 봉을 가격 위에서 바로 보고 싶을 때 씁니다.", synonyms: "표시 신호 화살표 마커", related: ["plot", "fill"], covers: ["mark"] }),
  define({ name: "fill", ko: "두 선 사이 칠하기", group: "만들기", signature: 'fill(값, 값, "이름")', insert: 'fill(sma(close, 5), sma(close, 20), "추세")', example: 'fill(sma(close, 5), sma(close, 20), "추세")', onPrice: true,
    args: [arg("a", "값 1", "위에 있으면 상승 색", "sma(close, 5)"), arg("b", "값 2", "앞의 값이 이 값보다 아래면 하락 색", "sma(close, 20)"), arg("label", "이름", "선·표시와도 겹치지 않게 씁니다", "추세")],
    description: "두 값 사이를 칠합니다. 앞의 값이 위면 상승 색, 아래면 하락 색이고 지표 설정에서 한 가지 색으로 바꿀 수 있습니다.", use: "두 평균선의 위아래가 바뀌는 흐름을 볼 때 씁니다.", synonyms: "채움 구름 띠 색칠", related: ["plot", "mark"], covers: ["fill"] }),
  define({ name: "def", ko: "함수 만들기", group: "만들기", signature: "def 이름(인수): … return 값", insert: "def breakout(n):\n    return close > shift(highest(high, n), 1)", example: 'def breakout(n):\n    return close > shift(highest(high, n), 1)\nplot(1 if breakout(20) else 0, "돌파")', onPrice: true,
    args: [arg("name", "이름", "영어로 짓는 함수 이름", "breakout"), arg("params", "인수", "부를 때 넘겨받을 값", "n")],
    description: "같은 계산을 이름 붙여 다시 씁니다. 마지막 줄의 return이 함수의 값을 돌려줍니다.", use: "같은 식을 여러 번 쓸 때 씁니다.", synonyms: "함수 정의 return 반복", related: ["plot"], covers: ["def", "return"] }),
];
