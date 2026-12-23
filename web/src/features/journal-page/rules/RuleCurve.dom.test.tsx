// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { resetDomAfterEach } from "../../../test/domSetup";
import { RuleCurve } from "./RuleCurve";

resetDomAfterEach();

const labels = () => [...screen.getByTestId("journal-rule-curve").querySelectorAll("text")].map((node) => node.textContent);

describe("규칙 곡선의 끝 이름표", () => {
  it("결과가 실제와 같으면 이름표를 하나만 둔다", () => {
    render(<RuleCurve points={[{ day: "2026-11-02", actual: 810_000, simulated: 810_000 }]} showSimulated />);
    expect(labels()).toContain("실제와 같음");
    expect(labels()).not.toContain("이렇게 했다면");
    expect(labels().filter((text) => text === "+81만원")).toHaveLength(1);
  });

  it("결과가 다르면 두 값에 각각 이름을 붙인다", () => {
    render(<RuleCurve points={[{ day: "2026-11-02", actual: 810_000, simulated: 820_000 }]} showSimulated />);
    expect(labels()).toEqual(expect.arrayContaining(["실제", "+81만원", "이렇게 했다면", "+82만원"]));
  });
});
