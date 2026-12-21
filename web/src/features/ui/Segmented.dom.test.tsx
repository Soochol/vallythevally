// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { Segmented } from "./Segmented";

resetDomAfterEach();

test("조각마다 시험 식별자를 달 수 있고 누르면 값이 바뀐다", () => {
  const onChange = vi.fn();
  render(
    <Segmented
      label="비교 기간"
      mode="pressed"
      variant="plain"
      value="5"
      onChange={onChange}
      options={[
        { value: "5", label: "5일", testId: "range-5" },
        { value: "10", label: "2주", testId: "range-10" },
      ]}
    />,
  );

  expect(screen.getByTestId("range-5").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("range-10").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByTestId("range-10"));
  expect(onChange).toHaveBeenCalledWith("10");
});

test("가로 방향키만 받는 묶음은 위아래·Home·End를 바깥 목록에 남긴다", () => {
  const onChange = vi.fn();
  render(
    <Segmented
      label="보기"
      arrowKeys="horizontal"
      value="buy"
      onChange={onChange}
      options={[{ value: "buy", label: "순매수" }, { value: "sell", label: "순매도" }]}
    />,
  );
  const buy = screen.getByRole("radio", { name: "순매수" });
  buy.focus();
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) expect(fireEvent.keyDown(buy, { key })).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(buy, { key: "ArrowRight" })).toBe(false);
  expect(onChange).toHaveBeenCalledWith("sell");
});
