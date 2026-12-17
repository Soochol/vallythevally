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
