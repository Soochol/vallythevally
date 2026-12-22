// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { symbolLogos } from "../../stores/symbolLogos";
import { SymbolMark, symbolMarkText } from "./SymbolMark";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("글자 원은 이름에서 글자·숫자만 앞 두 자를 대문자로 쓰고 지수는 지수, 이름을 모르면 비운다", () => {
  expect(symbolMarkText("005930", "삼성전자")).toBe("삼성");
  expect(symbolMarkText("000660", "SK하이닉스")).toBe("SK");
  expect(symbolMarkText("069500", "KODEX 200")).toBe("KO");
  expect(symbolMarkText("035420", "e-편한")).toBe("E편");
  expect(symbolMarkText("005930", "005930")).toBe("");
  expect(symbolMarkText("IDX:KOSPI", "코스피")).toBe("지수");
});

test("종목명 옆과 검색 줄의 작은 글자 원은 첫 글자만 쓴다", () => {
  expect(symbolMarkText("069500", "KODEX 200", "name")).toBe("K");
  expect(symbolMarkText("005930", "삼성전자", "option")).toBe("삼");
  expect(symbolMarkText("000660", "SK하이닉스", "result")).toBe("S");
  expect(symbolMarkText("035420", "NAVER", "row")).toBe("N");
});

test("letterOnly가 true이면 로고가 있어도 로고를 요청하지 않고 글자 원을 그린다", () => {
  const logoUrl = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E";
  vi.spyOn(symbolLogos, "image").mockImplementation((code) => (code === "069500" ? logoUrl : null));
  const wantSpy = vi.spyOn(symbolLogos, "want").mockImplementation(() => {});

  const defaultView = render(createElement(SymbolMark, { code: "069500", name: "KODEX 200" }));
  expect(defaultView.container.querySelector("img")?.getAttribute("src")).toBe(logoUrl);
  expect(wantSpy).toHaveBeenCalledWith("069500");
  defaultView.unmount();

  wantSpy.mockClear();

  const letterView = render(
    createElement(SymbolMark, { code: "069500", name: "KODEX 200", letterOnly: true }),
  );
  const mark = letterView.container.querySelector(".symbol-mark")!;
  expect(mark.querySelector("img")).toBeNull();
  expect(mark.textContent).toBe("KO");
  expect(wantSpy).toHaveBeenCalledWith("");
  expect(wantSpy).not.toHaveBeenCalledWith("069500");
});
