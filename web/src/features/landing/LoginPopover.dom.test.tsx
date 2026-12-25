// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, test, vi } from "vitest";
import type { AccountProvider } from "../../api/accountTypes";
import { findForbiddenPublicCopy } from "../../lib/publicCopy";
import type { MailOutcome } from "../../session/emailLogin";
import { THEME_KEYS } from "../../persist/theme";
import { parseThemeProperties } from "../../styles/colorMath";
import landingCss from "../../styles/landing.css?raw";
import tokensCss from "../../styles/tokens.css?raw";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useMailLogin } from "../email-login/useMailLogin";
import { LoginPopover } from "./LoginPopover";

resetDomAfterEach();

function Harness({
  onLogin,
  onClose = () => {},
  failure = null,
  error = null,
  leaving = null,
  desktopApp = false,
  methods = ["google", "naver"],
  request = async () => ({ kind: "failed", failure: "unreachable" }),
}: {
  onLogin(provider: AccountProvider): void;
  onClose?: () => void;
  failure?: string | null;
  error?: string | null;
  leaving?: AccountProvider | null;
  desktopApp?: boolean;
  methods?: readonly AccountProvider[];
  request?(email: string): Promise<MailOutcome>;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const mail = useMailLogin({ request });
  return (
    <>
      <button ref={anchor} type="button">열기</button>
      <LoginPopover anchor={anchor} failure={failure} leaving={leaving} error={error} desktopApp={desktopApp} methods={methods} mail={mail} onLogin={onLogin} onClose={onClose} />
    </>
  );
}

function stubPhoneMatchMedia() {
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

describe("LoginPopover", () => {
  test("Google·네이버만 켜지면 큰 로그인 버튼을 렌더링하고 두 버튼에 심볼 SVG와 클릭 전달을 갖춘다", () => {
    installDomShims();
    const onLogin = vi.fn();
    render(<Harness onLogin={onLogin} />);

    const googleButton = screen.getByRole("button", { name: "Google로 로그인" });
    const naverButton = screen.getByRole("button", { name: "네이버 로그인" });
    const symbol = naverButton.querySelector('svg[aria-hidden="true"]');

    expect(screen.queryByTestId("phone-login-sheet")).toBeNull();
    expect(screen.getByRole("dialog", { name: "로그인" }).className).toContain("ui-popover");
    expect(googleButton).toBeTruthy();
    expect(googleButton.className).toContain("landing-google-login");
    expect(googleButton.querySelectorAll('svg[aria-hidden="true"] path')).toHaveLength(4);
    expect(naverButton).toBeTruthy();
    expect(symbol).not.toBeNull();
    expect(symbol?.querySelector("path")).not.toBeNull();

    fireEvent.click(naverButton);
    fireEvent.click(googleButton);
    expect(onLogin.mock.calls).toEqual([["naver"], ["google"]]);
  });

  test("로그인 창은 약관·개인정보처리방침 링크가 든 동의 안내를 보인다", () => {
    installDomShims();
    render(<Harness onLogin={vi.fn()} />);

    const termsLink = screen.getByRole("link", { name: "이용약관" });
    expect(termsLink.getAttribute("href")).toBe("/terms.html");
    expect(screen.getByRole("link", { name: "개인정보처리방침" }).getAttribute("href")).toBe("/privacy.html");
    expect(termsLink.closest("p")?.textContent).toBe("계속하면 이용약관과 개인정보처리방침에 동의합니다. 처음이면 계정이 만들어집니다. 만 14세 미만은 가입할 수 없습니다.");
    expect(screen.queryByText(/서로 다른 계정/)).toBeNull();
  });

  test("이메일 방식이 없으면 이메일 칸 없이 Google·네이버만 보인다", () => {
    installDomShims();
    render(<Harness onLogin={vi.fn()} methods={["google", "naver"]} />);

    expect(screen.queryByRole("textbox", { name: "이메일" })).toBeNull();
    expect(screen.queryByRole("button", { name: "메일로 계속하기" })).toBeNull();
  });

  test("이메일 방식만 켜져 있으면 Google·네이버 단추가 없다", () => {
    installDomShims();
    render(<Harness onLogin={vi.fn()} methods={["email"]} />);

    expect(screen.getByRole("textbox", { name: "이메일" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Google로 로그인" })).toBeNull();
    expect(screen.queryByRole("button", { name: "네이버 로그인" })).toBeNull();
    expect(screen.queryByText("또는")).toBeNull();
  });

  test("이메일 모양이 될 때까지 계속하기는 눌리지 않고, 누르면 다듬은 주소로 메일을 요청한다", async () => {
    installDomShims();
    const request = vi.fn(async (): Promise<MailOutcome> => ({ kind: "failed", failure: "mail_failed" }));
    render(<Harness onLogin={vi.fn()} methods={["email", "google", "naver"]} request={request} />);
    const input = screen.getByRole("textbox", { name: "이메일" });
    const next = screen.getByRole("button", { name: "메일로 계속하기" }) as HTMLButtonElement;

    fireEvent.change(input, { target: { value: "me@example" } });
    expect(next.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  me@example.test " } });
    await act(async () => {
      fireEvent.click(next);
    });

    expect(request).toHaveBeenCalledWith("me@example.test");
    expect(screen.getByRole("alert").textContent).toBe("메일을 보내지 못했습니다. 잠시 뒤 다시 시도하세요.");
  });

  test("데스크톱 앱에서는 이메일 칸 대신 이메일로 로그인 단추가 email 방식을 넘긴다", () => {
    installDomShims();
    const onLogin = vi.fn();
    render(<Harness onLogin={onLogin} desktopApp methods={["email", "google", "naver"]} />);

    expect(screen.queryByRole("textbox", { name: "이메일" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "이메일로 로그인" }));
    expect(onLogin.mock.calls).toEqual([["email"]]);
  });

  test("데스크톱 앱과 브라우저에서 로그인 진행 안내 문구가 알맞고 금지어가 없다", () => {
    installDomShims();
    const { rerender } = render(<Harness onLogin={vi.fn()} leaving="google" desktopApp={false} />);
    const webStatus = screen.getByRole("status").textContent ?? "";
    expect(webStatus).toBe("Google 로그인 화면으로 이동합니다");
    expect(findForbiddenPublicCopy(webStatus)).toBeNull();

    rerender(<Harness onLogin={vi.fn()} leaving="naver" desktopApp />);
    const desktopStatus = screen.getByRole("status").textContent ?? "";
    expect(desktopStatus).toBe("기본 브라우저에서 네이버 로그인을 진행합니다");
    expect(findForbiddenPublicCopy(desktopStatus)).toBeNull();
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

  test("tokens.css가 모든 테마에서 Google 로그인 단추의 공식 색을 유지한다", () => {
    for (const theme of THEME_KEYS) {
      const tokens = parseThemeProperties(tokensCss, theme);
      expect(tokens.get("--google-bg"), theme).toBe("#FFFFFF");
      expect(tokens.get("--google-ink"), theme).toBe("#1F1F1F");
      expect(tokens.get("--google-line"), theme).toBe("#747775");
      expect(["blue", "green", "yellow", "red"].map((name) => tokens.get(`--google-${name}`)), theme).toEqual(["#4285F4", "#34A853", "#FBBC05", "#EA4335"]);
    }
  });

  test("폰에서는 바텀 시트로 열리고 48px 로그인 버튼, 동의 안내, 44px 약관 링크를 렌더링한다", () => {
    stubPhoneMatchMedia();
    const onLogin = vi.fn();
    const onClose = vi.fn();
    render(
      <Harness
        onLogin={onLogin}
        onClose={onClose}
        failure="로그인이 취소되었습니다"
        error="잠시 뒤 다시 시도해 주세요"
      />,
    );

    const sheet = screen.getByTestId("phone-login-sheet");
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.getAttribute("aria-label")).toBe("로그인");
    expect(within(sheet).getByRole("heading", { name: "로그인" })).toBeTruthy();
    expect(within(sheet).getByRole("status").textContent).toBe("로그인이 취소되었습니다");
    expect(within(sheet).getByRole("alert").textContent).toBe("잠시 뒤 다시 시도해 주세요");

    const googleButton = within(sheet).getByRole("button", { name: "Google로 로그인" });
    const naverButton = within(sheet).getByRole("button", { name: "네이버 로그인" });
    expect(googleButton.className).toContain("landing-google-login");
    expect(googleButton.className).toContain("landing-sheet-google");
    expect(googleButton.querySelectorAll('svg[aria-hidden="true"] path')).toHaveLength(4);
    expect(naverButton.className).toContain("landing-naver-login");
    expect(naverButton.className).toContain("landing-sheet-naver");
    expect(naverButton.querySelector('svg[aria-hidden="true"] path')).not.toBeNull();

    fireEvent.click(googleButton);
    fireEvent.click(naverButton);
    expect(onLogin.mock.calls).toEqual([["google"], ["naver"]]);

    expect(within(sheet).getByText(/계속하면 이용약관과 개인정보처리방침에 동의합니다/)).toBeTruthy();

    const termsLink = within(sheet).getByRole("link", { name: "이용약관" });
    const privacyLink = within(sheet).getByRole("link", { name: "개인정보처리방침" });
    expect(termsLink.getAttribute("href")).toBe("/terms.html");
    expect(termsLink.getAttribute("target")).toBe("_blank");
    expect(termsLink.className).toContain("landing-sheet-legal-link");
    expect(privacyLink.getAttribute("href")).toBe("/privacy.html");
    expect(privacyLink.getAttribute("target")).toBe("_blank");
    expect(privacyLink.className).toContain("landing-sheet-legal-link");

    expect(landingCss).toMatch(/\.landing-sheet-google,\s*\.landing-sheet-naver\s*\{[^}]*min-height:\s*48px/);
    expect(landingCss).toMatch(/\.landing-sheet-naver\s*\{[^}]*min-height:\s*48px/);
    expect(landingCss).toMatch(/\.landing-sheet-legal-link\s*\{[^}]*display:\s*inline-flex[^}]*min-height:\s*var\(--touch-min\)/);

    fireEvent.click(within(sheet).getByRole("button", { name: "닫기" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
