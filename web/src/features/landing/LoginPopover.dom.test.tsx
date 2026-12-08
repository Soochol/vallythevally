// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, test, vi } from "vitest";
import type { AccountProvider } from "../../api/generated/AccountProvider";
import { THEME_KEYS } from "../../persist/theme";
import { parseThemeProperties } from "../../styles/colorMath";
import tokensCss from "../../styles/tokens.css?raw";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { LoginPopover } from "./LoginPopover";

resetDomAfterEach();

function Harness({ onLogin }: { onLogin(provider: AccountProvider): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button">열기</button>
      <LoginPopover anchor={anchor} failure={null} leaving={null} error={null} onLogin={onLogin} onClose={() => {}} />
    </>
  );
}

describe("LoginPopover", () => {
  test("Google과 네이버 로그인 버튼을 렌더링하고 네이버 버튼에 심볼 SVG와 클릭 전달을 갖춘다", () => {
    installDomShims();
    const onLogin = vi.fn();
    render(<Harness onLogin={onLogin} />);

    const googleButton = screen.getByRole("button", { name: "Google로 로그인" });
    const naverButton = screen.getByRole("button", { name: "네이버 로그인" });
    const symbol = naverButton.querySelector('svg[aria-hidden="true"]');

    expect(googleButton).toBeTruthy();
    expect(googleButton.querySelector("svg")).toBeNull();
    expect(naverButton).toBeTruthy();
    expect(symbol).not.toBeNull();
    expect(symbol?.querySelector("path")).not.toBeNull();

    fireEvent.click(naverButton);
    fireEvent.click(googleButton);
    expect(onLogin.mock.calls).toEqual([["naver"], ["google"]]);
  });

  test("Google과 네이버 로그인의 수집 정보와 약관·개인정보처리방침 동의 안내를 표시한다", () => {
    installDomShims();
    render(<Harness onLogin={vi.fn()} />);

    expect(screen.getByText("Google과 네이버 로그인은 고유 식별자·이름(닉네임)·이메일을 받아 계정 표시·알림·계정 찾기에 씁니다.")).toBeTruthy();
    expect(screen.queryByText(/Google 로그인은 고유 번호만 받습니다/)).toBeNull();
    const termsLink = screen.getByRole("link", { name: "이용약관" });
    const privacyLink = screen.getByRole("link", { name: "개인정보처리방침" });
    expect(termsLink.getAttribute("href")).toBe("/terms.html");
    expect(privacyLink.getAttribute("href")).toBe("/privacy.html");
    expect(termsLink.closest("p")?.textContent).toBe("로그인하면 이용약관과 개인정보처리방침에 동의합니다.");
  });

  test("tokens.css가 모든 테마에서 네이버 공식 브랜드 색 토큰을 유지한다", () => {
    for (const theme of THEME_KEYS) {
      const tokens = parseThemeProperties(tokensCss, theme);
      expect(tokens.get("--naver-bg"), theme).toBe("#03C75A");
      expect(tokens.get("--naver-hover"), theme).toBe("#02B351");
      expect(tokens.get("--naver-active"), theme).toBe("#029E48");
      expect(tokens.get("--naver-ink"), theme).toBe("#FFFFFF");
    }
  });
});
