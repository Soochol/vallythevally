// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { applyDensity } from "../../persist/density";
import { resetDomAfterEach } from "../../test/domSetup";
import { useWindowedRows } from "./useWindowedRows";

resetDomAfterEach();

function Probe({ count }: { count: number }) {
  const windowed = useWindowedRows(count);
  return (
    <div ref={windowed.scroller} data-testid="probe-scroller">
      <div
        ref={windowed.list}
        data-testid="probe-list"
        data-start={windowed.range.start}
        data-end={windowed.range.end}
        data-top={windowed.spacing.paddingTop}
        data-bottom={windowed.spacing.paddingBottom}
      />
    </div>
  );
}

beforeEach(() => {
  applyDensity("normal");
});

test("가상 스크롤 행 높이가 7단계 목록 밀도 변경을 즉시 따른다", () => {
  render(<Probe count={100} />);
  const list = screen.getByTestId("probe-list");
  const bottomAt = () => Number(list.getAttribute("data-bottom"));
  const endAt = () => Number(list.getAttribute("data-end"));

  expect(bottomAt()).toBe((100 - endAt()) * 24);

  act(() => applyDensity("micro"));
  expect(bottomAt()).toBe((100 - endAt()) * 16);

  act(() => applyDensity("ultra"));
  expect(bottomAt()).toBe((100 - endAt()) * 18);

  act(() => applyDensity("compact"));
  expect(bottomAt()).toBe((100 - endAt()) * 21);

  act(() => applyDensity("spacious"));
  expect(bottomAt()).toBe((100 - endAt()) * 28);

  act(() => applyDensity("relaxed"));
  expect(bottomAt()).toBe((100 - endAt()) * 30);

  act(() => applyDensity("max"));
  expect(bottomAt()).toBe((100 - endAt()) * 32);
});
