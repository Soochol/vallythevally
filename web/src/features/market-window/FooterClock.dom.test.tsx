// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { FooterClock } from "./parts";

resetDomAfterEach();

test.each([
  [{ kind: "afterHours", session: "pre" }, /^장전 시간외 종가 잔량 보는 중 · 누르면 정규장 총잔량/],
  [{ kind: "clock", session: "post" }, /^서버 시각 .* · 누르면 장후 시간외 종가 잔량/],
] as const)("가운데 시계 단추는 상태를 이름에만 담고 aria-pressed를 쓰지 않는다 (%j)", (view, name) => {
  installDomShims();
  render(<FooterClock view={view} ask={1} bid={2} onToggle={() => {}} />);
  const button = screen.getByTestId("footer-clock");
  expect(button.getAttribute("aria-label")).toMatch(name);
  expect(button.hasAttribute("aria-pressed")).toBe(false);
});

test.each([
  [1_050, 1_000, "매도/매수 1.05"],
  [90, 140, "매도/매수 0.64"],
  [null, 140, ""],
  [90, null, ""],
  [90, 0, ""],
] as const)("복기 보기는 시계 대신 매도/매수 비를 가운데에 보인다 (%s/%s)", (ask, bid, text) => {
  installDomShims();
  render(<FooterClock view={{ kind: "replay", at: 1_800_000_000, gap: false }} ask={ask} bid={bid} onToggle={() => {}} />);
  expect(screen.queryByTestId("footer-clock")).toBeNull();
  const ratio = screen.getByTestId("footer-ratio");
  expect(ratio.textContent).toBe(text);
  expect(ratio.getAttribute("data-view")).toBe("replay");
});
