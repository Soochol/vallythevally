// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { splitChanged, TickNumber } from "./TickNumber";

resetDomAfterEach();

const tail = (container: HTMLElement) => container.querySelector(".tick-digits");

test("처음 바뀐 자리부터 끝까지를 가른다", () => {
  expect(splitChanged("70,100", "70,200")).toEqual({ head: "70,", tail: "200" });
  expect(splitChanged("70,100", "70,110")).toEqual({ head: "70,1", tail: "10" });
  expect(splitChanged("70,100", "70,100")).toEqual({ head: "70,100", tail: "" });
});

test("자릿수가 바뀌는 99,900에서 100,000은 전체가 바뀐 자리다", () => {
  expect(splitChanged("99,900", "100,000")).toEqual({ head: "", tail: "100,000" });
});

test("처음에는 강조가 없고 값이 오르면 바뀐 자리만 오름 방향으로 칠한다", () => {
  const { container, rerender } = render(<TickNumber value={70_100} text="70,100" />);
  expect(tail(container)).toBeNull();
  rerender(<TickNumber value={70_200} text="70,200" />);
  expect(container.textContent).toBe("70,200");
  expect(tail(container)?.textContent).toBe("200");
  expect(tail(container)?.getAttribute("data-flash")).toBe("up");
});

test("값이 내리면 내림 방향이다", () => {
  const { container, rerender } = render(<TickNumber value={70_200} text="70,200" />);
  rerender(<TickNumber value={70_100} text="70,100" />);
  expect(tail(container)?.getAttribute("data-flash")).toBe("down");
});

test("범위가 바뀌면 강조 없이 새 값으로 시작한다", () => {
  const { container, rerender } = render(<TickNumber value={70_100} text="70,100" scope="005930" />);
  rerender(<TickNumber value={12_000} text="12,000" scope="000660" />);
  expect(tail(container)).toBeNull();
  expect(container.textContent).toBe("12,000");
});
