// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { FloatingPortalLink } from "./PortalGuide";
import { PORTAL_WALK } from "./portalWalks";

const WALK = PORTAL_WALK.kiwoom!;
const PORTAL = "https://portal.test/apply";

resetDomAfterEach();
afterEach(() => {
  Reflect.deleteProperty(window, "documentPictureInPicture");
});

const renderLink = () => render(<FloatingPortalLink walk={WALK} portalUrl={PORTAL} ip={null} fallbackLabel="키움 포털 열기" onFinished={() => {}} />);

test("키를 내려받는 단계는 계좌 등록과 IP 확인 뒤에 온다", () => {
  expect([...new Set(WALK.map((action) => action.stage))]).toEqual(["로그인", "사용 신청", "계좌 등록", "IP 확인", "키 받기"]);
});

test("떠 있는 창을 쓸 수 없으면 포털 링크만 보인다", () => {
  renderLink();
  expect(screen.getByRole("link", { name: "키움 포털 열기" }).getAttribute("href")).toBe(PORTAL);
});

test("브라우저가 떠 있는 창을 거절하면 포털 링크로 바뀐다", async () => {
  const requestWindow = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
  Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: { requestWindow } });
  renderLink();
  const link = screen.getByRole("link", { name: "포털 열고 안내 띄우기" });
  link.addEventListener("click", (event) => event.preventDefault());
  await act(async () => {
    fireEvent.click(link);
  });
  expect(requestWindow).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: "키움 포털 열기" })).toBeTruthy();
});
