// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { RecoveryCard } from "./RecoveryCard";

resetDomAfterEach();

test("8050 IP 미등록 카드는 확인 두 칸을 모두 체크해야 다시 연결 버튼이 켜지고 acknowledged=true로 부른다", () => {
  const onRetry = vi.fn();
  render(<RecoveryCard mode="public" refusal="ip_not_registered" ips={["203.0.113.24"]} onRetry={onRetry} />);

  expect(screen.getByRole("heading", { name: "증권사가 이 IP를 거절했습니다" })).toBeTruthy();
  expect(screen.getByText("203.0.113.24")).toBeTruthy();
  const retry = screen.getByRole("button", { name: "다시 연결" }) as HTMLButtonElement;
  expect(retry.disabled).toBe(true);

  fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
  expect(retry.disabled).toBe(true);

  fireEvent.click(screen.getByLabelText("반복 발급 잠금이 풀렸는지 확인했습니다"));
  expect(retry.disabled).toBe(false);

  fireEvent.click(retry);
  expect(onRetry).toHaveBeenCalledWith(true);
});

test("8050 카드는 발급 간격이 남아 있으면 두 칸을 체크해도 다시 연결이 비활성이다", () => {
  render(<RecoveryCard mode="local" refusal="ip_not_registered" ips={["198.51.100.7"]} remainingSeconds={75} onRetry={() => {}} />);

  fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
  fireEvent.click(screen.getByLabelText("반복 발급 잠금이 풀렸는지 확인했습니다"));
  expect((screen.getByRole("button", { name: "다시 연결" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/1:15 뒤 다시 연결할 수 있습니다/)).toBeTruthy();
});

test("키 오류 카드는 점검 목록과 키 다시 넣기 버튼을 보인다", () => {
  const onEditKeys = vi.fn();
  render(<RecoveryCard mode="public" refusal="key_rejected" onEditKeys={onEditKeys} />);

  expect(screen.getByRole("heading", { name: "증권사가 앱키·시크릿을 받지 않았습니다" })).toBeTruthy();
  expect(screen.getByText(/모의투자 키/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "키 다시 넣기" }));
  expect(onEditKeys).toHaveBeenCalledTimes(1);
});

test("일시 장애 카드는 남은 시간이 있으면 m:ss 뒤 다시 시도를 보이고 비활성화한다", () => {
  const onRetry = vi.fn();
  const { rerender } = render(<RecoveryCard mode="public" refusal="broker_unavailable" remainingSeconds={65} onRetry={onRetry} />);

  const waitBtn = screen.getByRole("button", { name: "1:05 뒤 다시 시도" }) as HTMLButtonElement;
  expect(waitBtn.disabled).toBe(true);

  rerender(<RecoveryCard mode="public" refusal="broker_unavailable" remainingSeconds={0} onRetry={onRetry} />);
  const readyBtn = screen.getByRole("button", { name: "다시 시도" }) as HTMLButtonElement;
  expect(readyBtn.disabled).toBe(false);
  fireEvent.click(readyBtn);
  expect(onRetry).toHaveBeenCalledWith(false);
});

test("다른 곳 사용 중·진행 중·셀 가득 참·로그인 불일치 카드가 원인별 버튼 하나를 보인다", () => {
  const onRetry = vi.fn();
  const onRelogin = vi.fn();

  const { rerender } = render(<RecoveryCard mode="public" refusal="key_in_use" onRetry={onRetry} />);
  expect(screen.getByRole("button", { name: "이 기기로 가져오기" })).toBeTruthy();

  rerender(<RecoveryCard mode="local" refusal="key_in_use" onRetry={onRetry} />);
  expect(screen.getByRole("button", { name: "다시 연결" })).toBeTruthy();

  rerender(<RecoveryCard mode="public" refusal="busy" onRetry={onRetry} />);
  expect(screen.getByRole("heading", { name: "다른 탭에서 연결하고 있습니다" })).toBeTruthy();

  rerender(<RecoveryCard mode="public" refusal="cell_full" onRetry={onRetry} />);
  expect(screen.getByRole("heading", { name: "지금 연결 자리가 없습니다" })).toBeTruthy();

  rerender(<RecoveryCard mode="public" refusal="signed_out" onRelogin={onRelogin} />);
  fireEvent.click(screen.getByRole("button", { name: "다시 로그인" }));
  expect(onRelogin).toHaveBeenCalledTimes(1);
});

test("연결 불가 복구 카드는 증권사 탓을 하지 않고 상세 이유를 보이며 게이트웨이 단어가 없다", () => {
  const onRetry = vi.fn();
  render(
    <RecoveryCard
      mode="public"
      refusal="gateway_unavailable"
      detail="연결 서버를 확인하지 못해 키를 보내지 않았습니다."
      onRetry={onRetry}
    />,
  );
  expect(screen.getByRole("heading", { name: "지금 연결할 수 없습니다" })).toBeTruthy();
  expect(screen.getByText("연결 서버를 확인하지 못해 키를 보내지 않았습니다.")).toBeTruthy();
  expect(document.body.textContent).not.toContain("게이트웨이");
  expect(screen.queryByText(/키움이 지금 응답하지 않습니다/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(onRetry).toHaveBeenCalledWith(false);
});

test("로컬 8050 카드에 IP가 없으면 내 공인 IP 확인 버튼을 제공하고 복사 없는 포털 열기로 표시한다", () => {
  const onCheckLocalIp = vi.fn();
  render(<RecoveryCard mode="local" refusal="ip_not_registered" ips={[]} onCheckLocalIp={onCheckLocalIp} onRetry={() => {}} />);

  expect(screen.getByRole("link", { name: "포털 열기" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "내 공인 IP 확인" }));
  expect(onCheckLocalIp).toHaveBeenCalledTimes(1);
});

test("직결 증권사의 8050 카드는 게이트웨이 출구 대신 이 PC IP와 확인 단추를 준다", () => {
  const onCheck = vi.fn();
  render(<RecoveryCard mode="public" direct refusal="ip_not_registered" ips={["203.0.113.7"]} onCheckLocalIp={onCheck} onRetry={() => {}} />);
  expect(screen.getByText("203.0.113.7")).toBeTruthy();
  expect(document.body.textContent).not.toContain("tikk 게이트웨이");
  expect(document.body.textContent).toContain("이 PC의 공인 IP가 등록되지 않았습니다");
  fireEvent.click(screen.getByRole("button", { name: "내 공인 IP 확인" }));
  expect(onCheck).toHaveBeenCalledTimes(1);
});

test("직결 모드의 다른 곳 사용 중 카드에는 게이트웨이 시절의 유예 시간 문구가 없다", () => {
  render(<RecoveryCard mode="public" direct refusal="key_in_use" onRetry={() => {}} />);
  expect(document.body.textContent).not.toContain("유예");
  expect(document.body.textContent).toContain("다른 탭이나 기기에서 같은 키로 연결돼 있습니다");
  expect(screen.getByRole("button", { name: "이 기기로 가져오기" })).toBeTruthy();
});

test("게이트웨이 모드의 다른 곳 사용 중 카드는 지금처럼 유예 시간을 안내한다", () => {
  render(<RecoveryCard mode="public" refusal="key_in_use" onRetry={() => {}} />);
  expect(document.body.textContent).toContain("유예 2분");
});
