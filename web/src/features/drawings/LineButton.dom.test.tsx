// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { LineButton, type LineLook } from "./LineButton";

resetDomAfterEach();
beforeEach(() => { installDomShims(); });

function Harness() {
  const [look, setLook] = useState<LineLook>({ color: "$draw", width: 2 });
  return <><output data-testid="color">{look.color}</output><LineButton label="선" look={look} capture={() => () => setLook(look)} onChange={(patch) => setLook((now) => ({ ...now, ...patch }))} /></>;
}

test("다른 색을 고르다 Esc를 누르면 테마를 따르는 원래 색으로 돌아가고 선 창은 남는다", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "선 색·굵기" }));
  fireEvent.click(screen.getByRole("button", { name: "다른 색 고르기" }));
  const picker = screen.getByRole("dialog", { name: "선 색" });
  fireEvent.change(within(picker).getByRole("textbox", { name: "HEX" }), { target: { value: "#336699" } });
  expect(screen.getByTestId("color").textContent?.toLowerCase()).toBe("#336699");
  fireEvent.keyDown(within(picker).getByRole("textbox", { name: "HEX" }), { key: "Escape" });
  expect(screen.getByTestId("color").textContent).toBe("$draw");
  expect(screen.getByRole("dialog", { name: "선 색·굵기" })).toBeTruthy();
});
