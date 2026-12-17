// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { Figure, FigureButton, TextButton, WindowSummary, WindowToolbar } from "./WindowRows";

resetDomAfterEach();

test("도구 줄은 앞쪽 내용 뒤에 오른쪽 끝 묶음을 두고, 오른쪽 끝이 없으면 묶음을 만들지 않는다", () => {
  const { container, rerender } = render(
    <WindowToolbar data-testid="bar" trailing={<button type="button">설정</button>}>
      <span>삼성전자</span>
    </WindowToolbar>,
  );
  const bar = screen.getByTestId("bar");
  expect(bar.classList.contains("win-toolbar")).toBe(true);
  expect([...bar.children].map((child) => child.className)).toEqual(["", "win-toolbar-trailing"]);
  expect(bar.querySelector(".win-toolbar-trailing")?.textContent).toBe("설정");

  rerender(<WindowToolbar data-testid="bar"><span>삼성전자</span></WindowToolbar>);
  expect(container.querySelector(".win-toolbar-trailing")).toBeNull();
});

test("요약 줄은 받은 속성을 그대로 두고 공용 클래스를 붙인다", () => {
  render(<WindowSummary data-testid="sum" className="extra"><Figure label="체결강도">108.40%</Figure></WindowSummary>);
  const sum = screen.getByTestId("sum");
  expect(sum.className).toBe("win-summary extra");
  expect(sum.textContent).toBe("체결강도108.40%");
});

test("Figure는 이름표 뒤에 값을 두고, 방향이 있을 때만 값에 tone을 붙인다", () => {
  const { container, rerender } = render(<Figure label="체결강도" tone="up">108.40%</Figure>);
  const label = container.querySelector(".win-figure-label")!;
  const value = container.querySelector(".win-figure-value")!;
  expect(label.textContent).toBe("체결강도");
  expect(label.nextElementSibling).toBe(value);
  expect(value.getAttribute("data-tone")).toBe("up");

  rerender(<Figure label="누적">1,238,581</Figure>);
  expect(container.querySelector(".win-figure-value")?.hasAttribute("data-tone")).toBe(false);
});

test("TextButton은 누름 토글일 때만 aria-pressed를, 펼침일 때만 aria-expanded를 갖고 tone을 data-tone으로 둔다", () => {
  const onClick = vi.fn();
  const { rerender } = render(<TextButton onClick={onClick}>단축키</TextButton>);
  const button = screen.getByRole("button", { name: "단축키" });
  expect(button.getAttribute("type")).toBe("button");
  expect(button.hasAttribute("aria-pressed")).toBe(false);
  expect(button.hasAttribute("aria-expanded")).toBe(false);
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);

  rerender(<TextButton pressed>단축키</TextButton>);
  expect(screen.getByRole("button", { name: "단축키" }).getAttribute("aria-pressed")).toBe("true");
  rerender(<TextButton pressed={false}>단축키</TextButton>);
  expect(screen.getByRole("button", { name: "단축키" }).getAttribute("aria-pressed")).toBe("false");
  rerender(<TextButton expanded>단축키</TextButton>);
  expect(screen.getByRole("button", { name: "단축키" }).getAttribute("aria-expanded")).toBe("true");
  rerender(<TextButton tone="cancel">취소</TextButton>);
  expect(screen.getByRole("button", { name: "취소" }).getAttribute("data-tone")).toBe("cancel");
  rerender(<TextButton tone="danger">모두 취소</TextButton>);
  expect(screen.getByRole("button", { name: "모두 취소" }).getAttribute("data-tone")).toBe("danger");
});

test("글자 단추는 받은 ref로 버튼 요소를 넘긴다", () => {
  const ref = createRef<HTMLButtonElement>();
  render(<TextButton ref={ref}>도움말</TextButton>);
  expect(ref.current).toBe(screen.getByRole("button", { name: "도움말" }));
});

test("누르는 이름표 값은 단추 하나 안에 이름표와 값을 두고, 이름표가 없으면 값만 둔다", () => {
  const onClick = vi.fn();
  const { container, rerender } = render(<FigureButton label="보유" tone="up" onClick={onClick}>120</FigureButton>);
  const button = screen.getByRole("button", { name: "보유 120" });
  expect(button.getAttribute("type")).toBe("button");
  expect(button.className).toBe("win-figure win-figure-btn");
  expect(container.querySelector(".win-figure-value")?.getAttribute("data-tone")).toBe("up");
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);

  rerender(<FigureButton>+91,200원</FigureButton>);
  expect(container.querySelector(".win-figure-label")).toBeNull();
  expect(container.querySelector(".win-figure-value")?.hasAttribute("data-tone")).toBe(false);
});

test("요약 줄은 단추로 채운 줄일 때만 buttons 표시를 단다", () => {
  const { rerender } = render(<WindowSummary data-testid="sum" />);
  expect(screen.getByTestId("sum").hasAttribute("data-buttons")).toBe(false);
  rerender(<WindowSummary data-testid="sum" buttons />);
  expect(screen.getByTestId("sum").hasAttribute("data-buttons")).toBe(true);
});
