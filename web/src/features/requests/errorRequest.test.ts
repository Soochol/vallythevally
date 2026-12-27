import { describe, expect, it } from "vitest";
import { errorRequestBody, errorRequestDetail, errorText } from "./errorRequest";

const crash = (message: string, stack?: string): Error => {
  const error = new TypeError(message);
  error.stack = stack ?? `TypeError: ${message}\n    at draw (chart.js:1:1)`;
  return error;
};

const length = (text: string): number => Array.from(text).length;

describe("오류 요청 본문", () => {
  it("설명을 앞에, 빈 줄 뒤에 오류 이름·메시지·스택을 둔다", () => {
    expect(errorRequestBody("  주문 창을 열었습니다  ", crash("x is undefined"))).toBe(
      "주문 창을 열었습니다\n\nTypeError: x is undefined\n    at draw (chart.js:1:1)",
    );
  });

  it("스택 첫 줄이 이름과 메시지면 겹쳐 적지 않고, 아니면 앞에 붙인다", () => {
    expect(errorText(crash("boom")).match(/boom/g)).toHaveLength(1);
    expect(errorText(crash("boom", "draw@chart.js:1:1"))).toBe("TypeError: boom\ndraw@chart.js:1:1");
  });

  it("설명이 비면 오류부터 적는다", () => {
    expect(errorRequestBody(" \n ", crash("boom")).startsWith("TypeError: boom")).toBe(true);
  });

  it("긴 스택은 뒤쪽을 잘라 서버 한도 2,000자에 맞추고 설명은 그대로 둔다", () => {
    const description = "가".repeat(300);
    const body = errorRequestBody(description, crash("boom", `TypeError: boom\n${"at frame\n".repeat(500)}끝`));
    expect(length(body)).toBeLessThanOrEqual(2000);
    expect(length(body)).toBeGreaterThan(1990);
    expect(body.startsWith(`${description}\n\nTypeError: boom\nat frame`)).toBe(true);
    expect(body).not.toContain("끝");
  });

  it("이모지는 서버처럼 코드 포인트 하나로 세고 반으로 자르지 않는다", () => {
    const body = errorRequestBody("", crash("boom", `TypeError: boom\n${"😀".repeat(3000)}`));
    expect(length(body)).toBe(2000);
    expect(/\p{Surrogate}/u.test(body)).toBe(false);
    expect(body.endsWith("😀")).toBe(true);
  });

  it("줄바꿈과 탭 말고 제어 문자는 뺀다", () => {
    const body = errorRequestBody("첫 줄\r\n둘째\u0007 줄", crash("bad\u0000\u001b[31m", "at\tdraw\u009f"));
    expect(body).toBe("첫 줄\n둘째 줄\n\nTypeError: bad[31m\nat\tdraw");
  });

  it("설명이 2,000자면 설명만 보내고 오류는 넣지 않는다", () => {
    const description = "설".repeat(2000);
    expect(errorRequestBody(description, crash("boom"))).toBe(description);
    expect(errorRequestDetail(description, crash("boom"))).toBe("");
    expect(length(errorRequestBody("설".repeat(1999), crash("boom")))).toBe(1999);
  });

  it("반쪽만 남은 이모지는 서버가 읽을 수 있는 글자로 바꾼다", () => {
    expect(errorRequestBody("\ud83d", crash("종목 \ud83d 없음", "at draw"))).toBe("\ufffd\n\nTypeError: 종목 \ufffd 없음\nat draw");
  });

  it("스택이 글자가 아니면 이름과 메시지만 적는다", () => {
    const error = new Error("boom");
    Object.defineProperty(error, "stack", { value: 42 });
    expect(errorText(error)).toBe("Error: boom");
  });
});
