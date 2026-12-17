// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { PortalGuide } from "./PortalGuide";
import { PORTAL_WALK, stagesOf } from "./portalWalks";

const WALK = PORTAL_WALK.kiwoom!;
const PORTAL = "https://portal.test/apply";

resetDomAfterEach();
afterEach(() => {
  Reflect.deleteProperty(window, "documentPictureInPicture");
});

const renderGuide = (ip: string | null = "203.0.113.7") => render(<PortalGuide walk={WALK} portalUrl={PORTAL} ip={ip} onFinished={() => {}} />);
const forwardTo = (stage: string) => {
  for (let moved = 0; moved < WALK.length && screen.getByRole("heading", { level: 4 }).textContent !== stage; moved += 1) {
    fireEvent.click(screen.getByRole("button", { name: "안내 넘기기" }));
  }
};

test("키를 내려받는 단계는 계좌 등록과 IP 확인 뒤에 온다", () => {
  expect(stagesOf(WALK)).toEqual(["로그인", "사용 신청", "계좌 등록", "IP 확인", "키 받기"]);
});

test("떠 있는 창을 쓸 수 없으면 안내를 카드 안에서 한 단계씩 넘긴다", () => {
  renderGuide();
  expect(screen.getByRole("link", { name: "포털 열기" }).getAttribute("href")).toBe(PORTAL);
  expect(screen.getByRole("button", { name: "안내 되돌리기" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("1 / 8")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "안내 넘기기" }));
  expect(screen.getByText("API 사용신청")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "안내 되돌리기" }));
  expect(screen.getByText("간편인증")).toBeTruthy();
});

test("마지막 단계는 App Secret 내려받기이고 한 번만 받을 수 있다고 경고한다", () => {
  renderGuide();
  for (let moved = 1; moved < WALK.length; moved += 1) fireEvent.click(screen.getByRole("button", { name: "안내 넘기기" }));
  expect(screen.getByText("App Secret")).toBeTruthy();
  expect(screen.getByText(/한 번만 내려받을 수 있습니다/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "안내 넘기기" }).hasAttribute("disabled")).toBe(true);
});

test("IP 확인 단계는 아는 IP만 복사 단추와 함께 보인다", () => {
  const { unmount } = renderGuide();
  forwardTo("IP 확인");
  expect(screen.getAllByText("203.0.113.7").length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "복사" })).toBeTruthy();
  unmount();

  renderGuide(null);
  forwardTo("IP 확인");
  expect(screen.getByText("현재 나의 IP")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "복사" })).toBeNull();
});

test("브라우저가 떠 있는 창을 거절하면 안내를 카드 안에 보인다", async () => {
  const requestWindow = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
  Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: { requestWindow } });
  renderGuide();
  const link = screen.getByRole("link", { name: "포털 열고 안내 띄우기" });
  link.addEventListener("click", (event) => event.preventDefault());
  await act(async () => {
    fireEvent.click(link);
  });
  expect(requestWindow).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "안내 넘기기" })).toBeTruthy();
});
