import { expect, test } from "vitest";
import { clampName, copyName, DEFAULT_NAME, MAX_NAME_CHARS, nameOf, nextRevision, setName } from "./drawer";

test("전략 이름은 코드의 strategy 첫 인수에서 읽고 40자로 자른다", () => {
  expect(nameOf('strategy("60일 신고가 돌파", period="1D")\nbuy(when=close > open)\n')).toBe("60일 신고가 돌파");
  expect(nameOf("# 주석\n  strategy('작은 따옴표')\n")).toBe("작은 따옴표");
  expect(nameOf("buy(when=close > open)\n")).toBe(DEFAULT_NAME);
  expect(nameOf('strategy("   ")\n')).toBe(DEFAULT_NAME);
  expect(Array.from(nameOf(`strategy("${"가".repeat(50)}")`))).toHaveLength(MAX_NAME_CHARS);
  expect(clampName(" 앞뒤 ")).toBe("앞뒤");
});

test("복제 이름은 사본을 붙여도 40자를 넘지 않는다", () => {
  expect(copyName("신고가")).toBe("신고가 사본");
  const long = copyName("나".repeat(MAX_NAME_CHARS));
  expect(Array.from(long)).toHaveLength(MAX_NAME_CHARS);
  expect(long.endsWith(" 사본")).toBe(true);
});

test("revision은 저장된 값보다 크고 지금 밀리초보다 작지 않다", () => {
  expect(nextRevision(5, 1_000)).toBe(1_000);
  expect(nextRevision(2_000, 1_000)).toBe(2_001);
});

test("이름을 고치면 strategy 첫 인수만 바꾸고, 없으면 첫 줄에 넣으며, 따옴표는 뺀다", () => {
  expect(setName('strategy("예전", period="1D")\nbuy(when=close > open)\n', "새 이름")).toBe('strategy("새 이름", period="1D")\nbuy(when=close > open)\n');
  expect(setName("strategy('예전')\n", "새 이름")).toBe('strategy("새 이름")\n');
  expect(setName("buy(when=close > open)\n", "새 이름")).toBe('strategy("새 이름")\nbuy(when=close > open)\n');
  expect(nameOf(setName('strategy("예전")\n', '큰 "따옴표"'))).toBe("큰 따옴표");
});
