// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { LadderSpacingField } from "./LadderSpacingField";

beforeEach(installDomShims);
resetDomAfterEach();

test("호가 간격은 자동과 여섯 단계를 한 줄에서 고르고 단계 이름과 크기를 설명으로 알린다", () => {
  const onChange = vi.fn();
  render(<LadderSpacingField value="auto" onChange={onChange} />);
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["자동", "1", "2", "3", "4", "5", "6"]);
  expect(screen.getByRole("button", { name: "자동" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "3 초촘촘" }).title).toContain("px 줄");
  fireEvent.click(screen.getByRole("button", { name: "3 초촘촘" }));
  expect(onChange).toHaveBeenCalledWith("ultra");
});
