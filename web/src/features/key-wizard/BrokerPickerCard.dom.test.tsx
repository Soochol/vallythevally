// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { BrokerPickerCard } from "./BrokerPickerCard";

resetDomAfterEach();

test("켜진 증권사 카드는 이름과 지원·주의 칩을 보이고 누르면 고른다", () => {
  const onSelect = vi.fn();
  render(<BrokerPickerCard brokers={["kiwoom", "kis"]} enabled={["kiwoom", "kis"]} connected={[]} selected={null} onSelect={onSelect} />);

  const kis = screen.getByRole("button", { name: /^한국투자증권/ });
  expect(screen.getByRole("list", { name: "한국투자증권 주의" }).textContent).toContain("연결 중 시크릿 보관");
  expect(screen.getByRole("list", { name: "키움증권 지원" }).textContent).toContain("NXT");
  fireEvent.click(kis);
  expect(onSelect).toHaveBeenCalledWith("kis");
});

test("게이트웨이가 켜지 않은 증권사는 준비 중으로 누를 수 없다", () => {
  const onSelect = vi.fn();
  render(<BrokerPickerCard brokers={["kiwoom", "kis"]} enabled={["kiwoom"]} connected={[]} selected={null} onSelect={onSelect} />);

  const kis = screen.getByRole("button", { name: /^한국투자증권/ }) as HTMLButtonElement;
  expect(kis.disabled).toBe(true);
  expect(kis.textContent).toContain("준비 중");
  fireEvent.click(kis);
  expect(onSelect).not.toHaveBeenCalled();
});

test("고른 카드는 눌림 상태이고 이미 연결한 증권사는 연결됨을 보인다", () => {
  render(<BrokerPickerCard brokers={["kiwoom", "kis"]} enabled={["kiwoom", "kis"]} connected={["kiwoom"]} selected="kis" onSelect={() => {}} />);

  expect((screen.getByRole("button", { name: /^한국투자증권/ })).getAttribute("aria-pressed")).toBe("true");
  const kiwoom = screen.getByRole("button", { name: /^키움증권/ });
  expect(kiwoom.getAttribute("aria-pressed")).toBe("false");
  expect(kiwoom.textContent).toContain("연결됨");
});
