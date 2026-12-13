// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { IpRegisterCard } from "./IpRegisterCard";

resetDomAfterEach();

test("웹에서 직결하는 증권사는 안내 두 줄과 이 PC IP 확인 단추를 보이고, 누를 때만 확인을 요청한다", () => {
  const onCheck = vi.fn();
  render(<IpRegisterCard mode="public" broker="kiwoom" ipConfirmed={false} onIpConfirmed={() => {}} directIp={{ ip: null, error: null, checking: false, onCheck }} />);

  const notes = screen.getByRole("list", { name: "키움 안내" }).textContent ?? "";
  expect(notes).toContain("직접 연결해 시세를 받고 주문합니다");
  expect(notes).toContain("계좌 하나에 앱키 하나");
  const group = screen.getByRole("group", { name: "이 PC에서 직접 연결하는 IP" });
  expect(group.textContent).toContain("한 번 등록하면 모든 키에 적용됩니다");
  expect(group.textContent).toContain("그 PC에서도 IP를 확인해 같은 목록에 더하세요");
  expect(group.textContent).toContain("api.ipify.org");
  expect(onCheck).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "이 PC의 공인 IP 확인" }));
  expect(onCheck).toHaveBeenCalledTimes(1);
});

test("확인한 IP는 복사 칩으로, 실패는 경고로 보인다", () => {
  const { rerender } = render(<IpRegisterCard mode="public" broker="kiwoom" ipConfirmed={false} onIpConfirmed={() => {}} directIp={{ ip: "203.0.113.7", error: null, checking: false, onCheck: () => {} }} />);
  expect(screen.getByRole("group", { name: "이 PC에서 직접 연결하는 IP" }).textContent).toContain("203.0.113.7");
  rerender(<IpRegisterCard mode="public" broker="kiwoom" ipConfirmed={false} onIpConfirmed={() => {}} directIp={{ ip: null, error: "공인 IP를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.", checking: false, onCheck: () => {} }} />);
  expect(screen.getByRole("alert").textContent).toContain("확인하지 못했습니다");
});

test("앱 전용 증권사도 게이트웨이 문구 없이 이 PC IP 칸만 보이고, IP 확인 칸이 없으면 경로 한 줄만 보인다", () => {
  const onCheck = vi.fn();
  const { rerender } = render(<IpRegisterCard mode="public" broker="kis" ipConfirmed={false} onIpConfirmed={() => {}} directIp={{ ip: null, error: null, checking: false, onCheck }} />);
  expect(screen.getByRole("list", { name: "한국투자 안내" }).textContent).toContain("데스크톱 앱에서 주문할 수 있습니다");
  expect(document.body.textContent).not.toContain("게이트웨이");
  expect(document.body.textContent).not.toContain("출구");
  const group = screen.getByRole("group", { name: "이 PC에서 직접 연결하는 IP" });
  expect(group.textContent).toContain("데스크톱 앱");
  fireEvent.click(screen.getByRole("button", { name: "이 PC의 공인 IP 확인" }));
  expect(onCheck).toHaveBeenCalledTimes(1);

  rerender(<IpRegisterCard mode="public" broker="kis" ipConfirmed={false} onIpConfirmed={() => {}} />);
  expect(document.body.textContent).not.toContain("게이트웨이");
  expect(document.body.textContent).not.toContain("출구");
});
