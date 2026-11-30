// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { applyDensity } from "../../persist/density";
import { resetDomAfterEach } from "../../test/domSetup";
import { LadderSpacingField } from "./LadderSpacingField";

resetDomAfterEach();

beforeEach(() => {
  applyDensity("compact");
});

test("호가 간격은 다섯 선택지를 보이고 시스템 따름일 때 전역 7단계 밀도에 맞춘 안내를 aria-describedby로 잇는다", () => {
  const onChange = vi.fn();
  const { container } = render(<LadderSpacingField value="auto" onChange={onChange} />);

  const group = container.querySelector<HTMLElement>('[role="group"][aria-label="호가 간격"]')!;
  const buttons = group.querySelectorAll("button");
  expect([...buttons].map((button) => button.getAttribute("aria-label"))).toEqual(["시스템 따름", "초촘촘", "촘촘", "보통", "여유"]);
  expect([...buttons].slice(1).map((button) => button.querySelector(".ui-seg-sub")?.textContent)).toEqual([
    "16px · 12",
    "20px · 13",
    "24px · 13",
    "30px · 14",
  ]);
  expect(screen.getByRole("button", { name: "시스템 따름" }).getAttribute("aria-pressed")).toBe("true");

  const describedBy = group.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  const note = document.getElementById(describedBy!);
  expect(note?.textContent).toBe("목록 밀도(촘촘)를 따라 20px 줄 · 글자 13px입니다");

  act(() => applyDensity("micro"));
  expect(note?.textContent).toBe("목록 밀도(최대 밀집)를 따라 14px 줄 · 글자 11px입니다");

  act(() => applyDensity("ultra"));
  expect(note?.textContent).toBe("목록 밀도(초촘촘)를 따라 16px 줄 · 글자 12px입니다");

  act(() => applyDensity("normal"));
  expect(note?.textContent).toBe("목록 밀도(보통)를 따라 24px 줄 · 글자 13px입니다");

  act(() => applyDensity("spacious"));
  expect(note?.textContent).toBe("목록 밀도(여유)를 따라 30px 줄 · 글자 14px입니다");

  act(() => applyDensity("relaxed"));
  expect(note?.textContent).toBe("목록 밀도(더 여유)를 따라 32px 줄 · 글자 14px입니다");

  act(() => applyDensity("max"));
  expect(note?.textContent).toBe("목록 밀도(최대 여유)를 따라 34px 줄 · 글자 14px입니다");

  fireEvent.click(screen.getByRole("button", { name: "초촘촘" }));
  expect(onChange).toHaveBeenCalledWith("ultra");
});

test("호가 간격을 직접 고르면 목록 밀도와 무관한 줄 높이를 안내한다", () => {
  applyDensity("spacious");
  const { container } = render(<LadderSpacingField value="ultra" onChange={() => {}} />);

  const group = container.querySelector<HTMLElement>('[role="group"][aria-label="호가 간격"]')!;
  const note = document.getElementById(group.getAttribute("aria-describedby")!);
  expect(note?.textContent).toBe("목록 밀도와 무관하게 16px 줄 · 글자 12px입니다");
});
