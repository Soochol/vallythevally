// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as communityApi from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSessionProfileStore } from "../../session/session";
import { createTestQueryClient } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  useSessionProfileStore.setState({ nickname: "홍길동", chosenNickname: null, email: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const renderDialog = (ui: ReactNode) => {
  const client = createTestQueryClient();
  return render(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

const acceptNickname = () => vi.spyOn(communityApi, "updateNickname").mockImplementation(async (nickname) => ({ nickname }));

const nicknameInput = () => screen.getByRole<HTMLInputElement>("textbox", { name: "닉네임" });

const submit = (value: string) => {
  fireEvent.change(nicknameInput(), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
};

function ResolvedNickname() {
  return <output>{useResolvedNickname() ?? "없음"}</output>;
}

test("로그인 때 받은 이름만 있으면 커뮤니티 닉네임은 없다", () => {
  renderDialog(<ResolvedNickname />);
  expect(screen.getByRole("status").textContent).toBe("없음");
});

test("1~12자 안내, 공개·채팅 보관 안내 문구, 이용 규칙 링크를 보이고 입력은 빈 채로 시작한다", () => {
  renderDialog(<NicknameDialog open onClose={vi.fn()} onSaved={vi.fn()} />);

  const dialog = screen.getByRole("dialog", { name: "커뮤니티 닉네임 정하기" });
  expect(dialog.textContent).toContain("(1~12자)");
  expect(dialog.textContent).toContain("닉네임과 글은 다른 사용자에게 공개됩니다. 채팅은 30일 뒤 지워집니다.");

  const rulesLink = screen.getByRole("link", { name: "커뮤니티 이용 규칙" });
  expect(rulesLink.getAttribute("href")).toBe("/terms.html#community");

  const input = nicknameInput();
  expect(input.value).toBe("");
  expect(input.getAttribute("maxlength")).toBeNull();
  const describedBy = input.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  const desc = describedBy ? document.getElementById(describedBy) : null;
  expect(desc?.textContent).toContain("(1~12자)");
});

test("1자와 12자 닉네임은 서버 저장 후 onSaved를 호출하고 정한 닉네임만 바꾼다", async () => {
  const updateSpy = acceptNickname();
  const onSaved = vi.fn();
  renderDialog(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);

  submit("별");
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("별"));
  expect(updateSpy).toHaveBeenCalledWith("별");
  expect(useSessionProfileStore.getState().chosenNickname).toBe("별");

  const maxName = "가".repeat(12);
  await waitFor(() => expect(screen.getByRole("button", { name: "저장" }).hasAttribute("disabled")).toBe(false));
  submit(maxName);
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(maxName));
  expect(useSessionProfileStore.getState().chosenNickname).toBe(maxName);
  expect(useSessionProfileStore.getState().nickname).toBe("홍길동");
});

test("13자 닉네임은 길이 오류를 보이고 저장 요청을 보내지 않는다", () => {
  const updateSpy = acceptNickname();
  const onSaved = vi.fn();
  renderDialog(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);

  submit("가".repeat(13));

  expect(screen.getByRole("alert").textContent).toContain("최대 12자");
  expect(updateSpy).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

test("서로게이트 페어 이모지 12자는 코드 포인트로 세어 저장한다", async () => {
  const emojiName = "😀".repeat(12);
  const updateSpy = acceptNickname();
  const onSaved = vi.fn();
  renderDialog(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);

  submit(emojiName);

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(emojiName));
  expect(updateSpy).toHaveBeenCalledWith(emojiName);
});

test("서버가 거절하면 서버 문구를 보인다", async () => {
  vi.spyOn(communityApi, "updateNickname").mockRejectedValue(new ApiRequestError("bad_request", "이 닉네임은 쓸 수 없습니다"));
  const onSaved = vi.fn();
  renderDialog(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);

  submit("운영자");

  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("이 닉네임은 쓸 수 없습니다"));
  expect(onSaved).not.toHaveBeenCalled();
});

test("저장한 뒤 다시 열어도 입력은 빈 채로 시작한다", async () => {
  acceptNickname();
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const { rerender } = renderDialog(<NicknameDialog open onClose={onClose} onSaved={onSaved} />);
  submit("schu");
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("schu"));

  rerender(<NicknameDialog open={false} onClose={onClose} onSaved={onSaved} />);
  rerender(<NicknameDialog open onClose={onClose} onSaved={onSaved} />);

  expect(nicknameInput().value).toBe("");
});
