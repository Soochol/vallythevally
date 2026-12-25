import { expect, test } from "vitest";
import { object, partner, particle, subject, topic, toward, towardParticle } from "./josa";

test("'로'와 '으로'는 받침을 보고 고르고, ㄹ 받침에는 '로'를 쓴다", () => {
  expect(["삼성전자", "LG화학", "카카오뱅크", "셀트리온", "000270", "000660", "005931", "SK", "KODEX 200", "NAVER", "SPY(ETF)"].map(toward)).toEqual([
    "삼성전자로", "LG화학으로", "카카오뱅크로", "셀트리온으로", "000270으로", "000660으로", "005931로", "SK로", "KODEX 200으로", "NAVER로", "SPY(ETF)로",
  ]);
  expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1_007, 10_000].map((n) => toward(n.toLocaleString("ko-KR")))).toEqual([
    "1로", "2로", "3으로", "4로", "5로", "6으로", "7로", "8로", "9로", "10으로", "1,007로", "10,000으로",
  ]);
  expect(["상단", "가운데", "출발"].map(towardParticle)).toEqual(["으로", "로", "로"]);
});

test("받침이 있는 말과 없는 말에 맞는 조사를 붙인다", () => {
  expect([subject("거래량"), subject("종가")]).toEqual(["거래량이", "종가가"]);
  expect([object("거래량"), object("종가")]).toEqual(["거래량을", "종가를"]);
  expect([topic("거래량"), topic("종가")]).toEqual(["거래량은", "종가는"]);
  expect([partner("거래량"), partner("종가")]).toEqual(["거래량과", "종가와"]);
  expect(["10억 이하", "1.5배", "30%"].map((word) => particle(word, "이다", "다"))).toEqual(["다", "다", "다"]);
});

test("숫자는 읽는 소리로 받침을 본다", () => {
  expect(["2026-01-05", "2026-01-06", "005930", "7", "3.5"].map(subject)).toEqual(["2026-01-05가", "2026-01-06이", "005930이", "7이", "3.5가"]);
});

test("닫는 따옴표와 괄호는 건너뛰고 안쪽 말을 본다", () => {
  expect(["「모멘텀 전략 A」", "「내 전략」", "‘반도체’", "“실적”"].map(object)).toEqual(["「모멘텀 전략 A」를", "「내 전략」을", "‘반도체’를", "“실적”을"]);
});

test("괄호로 덧붙인 말은 빼고 앞말을 보고, 앞말이 없으면 괄호 안을 본다", () => {
  expect(["볼린저 아래 선(표준편차 2배)", "삼성전자(005930)", "미국S&P500(H)", "(평균선)", "(종가)", "()"].map(subject)).toEqual([
    "볼린저 아래 선(표준편차 2배)이", "삼성전자(005930)가", "미국S&P500(H)이", "(평균선)이", "(종가)가", "()가",
  ]);
});

test("영문은 약어의 글자 이름과 낱말의 끝소리로 본다", () => {
  expect(["LG", "HMM", "SOL", "KRX", "NAVER", "TIGER", "PER"].map(object)).toEqual(["LG를", "HMM을", "SOL을", "KRX를", "NAVER를", "TIGER를", "PER을"]);
  expect(["Google", "Momentum", "Ctrl+K", "Enter", "Trading", "setup.json"].map(object)).toEqual(["Google을", "Momentum을", "Ctrl+K를", "Enter를", "Trading을", "setup.json을"]);
});

test("단축키 이름은 끝의 기호나 키 이름을 읽는 소리로 본다", () => {
  expect(["Ctrl+/", "Ctrl+-", "Ctrl+=", "Ctrl+↑", "Num +", "Ctrl+L", "Tab", "PageUp", "Home", "Space"].map(topic)).toEqual([
    "Ctrl+/는", "Ctrl+-는", "Ctrl+=는", "Ctrl+↑는", "Num +는", "Ctrl+L은", "Tab은", "PageUp은", "Home은", "Space는",
  ]);
});
