// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { MyInfoSection, NO_NICKNAME_TEXT } from "./MyInfoSection";

installDomShims();
resetDomAfterEach();

const region = () => screen.getByRole("region", { name: "내 정보" });

test("닉네임과 이메일과 로그인 제공자를 보인다", () => {
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: "star@example.test" }} />);
  expect(region().textContent).toContain("별빛");
  expect(region().textContent).toContain("star@example.test");
  expect(region().textContent).toContain("네이버");
});

test("닉네임이 없으면 이름 없음을 보이고 이메일이 없으면 이메일 줄을 두지 않는다", () => {
  render(<MyInfoSection provider="naver" profile={{ nickname: null, email: null }} />);
  expect(region().textContent).toContain(NO_NICKNAME_TEXT);
  expect(screen.queryByText("이메일")).toBeNull();
});

test("프로필을 받지 않는 연결에서는 로그인 제공자만 보인다", () => {
  render(<MyInfoSection provider="google" profile={null} />);
  expect(region().textContent).toContain("Google");
  expect(region().textContent).not.toContain(NO_NICKNAME_TEXT);
  expect(screen.queryByText("닉네임")).toBeNull();
});
