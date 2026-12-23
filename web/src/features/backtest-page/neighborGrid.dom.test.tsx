// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { NeighborGrid } from "./VerdictPanel";

afterEach(cleanup);

test("휴대폰 파라미터 지형은 받은 순서대로 소수 한 자리에 더하기 기호 없이 보인다", () => {
  const cells = [
    { dx: -1, dy: -1, value: 0.1234, isCenter: false },
    { dx: 0, dy: -1, value: -0.04, isCenter: false },
    { dx: -1, dy: 1, value: 0.2, isCenter: false },
  ];
  const view = render(<NeighborGrid cells={cells} />);
  expect([...view.container.querySelectorAll(".bt-neighbor-cell")].map((cell) => cell.textContent)).toEqual(["12.3%", "-4.0%", "20.0%"]);
});
