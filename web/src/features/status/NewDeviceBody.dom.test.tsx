// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { AccountProvider } from "../../api/accountTypes";
import { useLinkedProvidersStore, useSessionProfileStore } from "../../session/session";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useNewDeviceStore } from "../../vault-client/newDevices";
import { NewDeviceBody } from "./NewDeviceBody";

resetDomAfterEach();

function refusedDevice(providers: readonly AccountProvider[], email: string | null) {
  installDomShims();
  useLinkedProvidersStore.setState({ providers });
  useSessionProfileStore.setState({ nickname: null, chosenNickname: null, email });
  useNewDeviceStore.setState({
    account: "acct",
    ledger: { cursor: 1, joined: true, confirmed: [], waiting: [{ deviceKey: "other", atMs: 0, device: null, refusal: { blobDeleted: false, othersLoggedOut: false } }] },
  });
  render(<NewDeviceBody onClose={() => {}} />);
}

describe("새 기기 안내의 로그인 보안 단계", () => {
  test.each([
    ["me@gmail.com", "https://myaccount.google.com/security"],
    ["me@naver.com", "https://nid.naver.com/user2/help/myInfoV2?menu=security"],
  ])("이메일 로그인 %s는 그 메일 서비스의 보안 화면을 연다", (email, url) => {
    refusedDevice(["email"], email);
    expect(screen.getByText("메일 계정 비밀번호 변경")).toBeTruthy();
    expect(screen.getByRole("link", { name: "열기" }).getAttribute("href")).toBe(url);
  });

  test("보안 화면 주소를 모르는 메일이면 링크 없이 안내만 한다", () => {
    refusedDevice(["email"], "me@example.test");
    expect(screen.getByText("메일 계정 비밀번호 변경")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "열기" })).toBeNull();
  });

  test("네이버 로그인은 네이버 보안 화면을 연다", () => {
    refusedDevice(["naver"], null);
    expect(screen.getByText("네이버 비밀번호 변경")).toBeTruthy();
    expect(screen.getByRole("link", { name: "열기" }).getAttribute("href")).toContain("nid.naver.com");
  });

  test("연결된 로그인 방법마다 비밀번호 변경 안내를 순서대로 보인다", () => {
    refusedDevice(["email", "google", "naver"], "me@example.test");
    const steps = screen.getAllByRole("listitem").map((step) => [step.querySelector(".device-step-mark")?.textContent, step.querySelector("b")?.textContent]);
    expect(steps.slice(3)).toEqual([
      ["4", "메일 계정 비밀번호 변경"],
      ["5", "Google 비밀번호 변경"],
      ["6", "네이버 비밀번호 변경"],
    ]);
    expect(screen.getAllByRole("link", { name: "열기" })).toHaveLength(2);
  });
});
