// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { FooterClock } from "./LadderFooter";

resetDomAfterEach();
afterEach(() => {
  vi.useRealTimers();
});

const unixKst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;

test.each([
  [{ kind: "afterHours", session: "pre" }, /^장전 시간외 종가 잔량 보는 중 · 누르면 호가 총잔량/],
  [{ kind: "regular", session: "post", now: "afterMarket" }, /^애프터마켓 · 누르면 장후 시간외 종가 잔량/],
] as const)("가운데 보기 단추는 상태를 이름에만 담고 aria-pressed를 쓰지 않는다 (%j)", (view, name) => {
  installDomShims();
  render(<FooterClock view={view} ask={1} bid={2} onToggle={() => {}} />);
  const button = screen.getByTestId("footer-clock");
  expect(button.getAttribute("aria-label")).toMatch(name);
  expect(button.hasAttribute("aria-pressed")).toBe(false);
});

test.each([
  [1_050, 1_000, "복기 호가 11/09 09:04:59 · 매도/매수 1.05"],
  [90, 140, "복기 호가 11/09 09:04:59 · 매도/매수 0.64"],
  [null, 140, "복기 호가 11/09 09:04:59"],
  [90, null, "복기 호가 11/09 09:04:59"],
  [90, 0, "복기 호가 11/09 09:04:59"],
] as const)("같은 날 복기 보기는 HH:MM:SS만 보이고 매도/매수 비를 툴팁에 담는다 (%s/%s)", (ask, bid, expectedTitle) => {
  installDomShims();
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-09T14:00:00+09:00"));
  const at = unixKst("2026-11-09T09:04:59");
  render(<FooterClock view={{ kind: "replay", at, gap: false }} ask={ask} bid={bid} onToggle={() => {}} />);
  expect(screen.queryByTestId("footer-ratio")).toBeNull();
  const clock = screen.getByTestId("footer-clock");
  expect(clock.getAttribute("data-view")).toBe("replay");
  expect(clock.getAttribute("data-second")).toBe(String(at));
  expect(clock.hasAttribute("data-gap")).toBe(false);
  expect(clock.textContent).toBe("09:04:59");
  expect(clock.querySelector(".mw-strip-clock-date")).toBeNull();
  expect(clock.querySelector(".mw-strip-clock-sec")?.textContent).toBe(":59");
  expect(clock.getAttribute("title")).toBe(expectedTitle);
  expect(clock.getAttribute("aria-label")).toBe(expectedTitle);
});

test("다른 날 복기 보기는 날짜를 앞에 붙여 MM/DD HH:MM:SS로 보인다", () => {
  installDomShims();
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-09T14:00:00+09:00"));
  const at = unixKst("2026-11-08T09:04:59");
  render(<FooterClock view={{ kind: "replay", at, gap: false }} ask={100} bid={200} onToggle={() => {}} />);
  const clock = screen.getByTestId("footer-clock");
  expect(clock.getAttribute("data-view")).toBe("replay");
  expect(clock.textContent).toBe("11/08 09:04:59");
  expect(clock.querySelector(".mw-strip-clock-date")?.textContent).toBe("11/08 ");
  expect(clock.querySelector(".mw-strip-clock-sec")?.textContent).toBe(":59");
  expect(clock.getAttribute("title")).toBe("복기 호가 11/08 09:04:59 · 매도/매수 0.50");
});

test("자료가 끊긴 구간 복기 보기는 data-gap과 끊김 툴팁을 붙인다", () => {
  installDomShims();
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-09T14:00:00+09:00"));
  const at = unixKst("2026-11-09T09:29:59");
  render(<FooterClock view={{ kind: "replay", at, gap: true }} ask={null} bid={null} onToggle={() => {}} />);
  const clock = screen.getByTestId("footer-clock");
  expect(clock.hasAttribute("data-gap")).toBe(true);
  expect(clock.getAttribute("title")).toBe("자료가 끊긴 구간 11/09 09:29:59");
  expect(clock.getAttribute("aria-label")).toBe("자료가 끊긴 구간 11/09 09:29:59");
});
