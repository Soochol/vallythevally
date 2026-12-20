// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as communityApi from "../../api/community";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useSessionProfileStore } from "../../session/session";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { NicknameDialog } from "./NicknameDialog";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  useSessionProfileStore.setState({ nickname: null, email: null });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("1~24자 안내, 공개·채팅 보관 안내 문구, 커뮤니티 이용 규칙 링크와 입력 설명 연결을 표시한다", () => {
  render(<NicknameDialog open onClose={vi.fn()} onSaved={vi.fn()} />);

  const dialog = screen.getByRole("dialog", { name: "커뮤니티 닉네임 정하기" });
  expect(dialog.textContent).toContain("(1~24자)");
  expect(dialog.textContent).toContain("닉네임과 글은 다른 사용자에게 공개됩니다. 채팅은 30일 뒤 지워집니다.");

  const rulesLink = screen.getByRole("link", { name: "커뮤니티 이용 규칙" });
  expect(rulesLink.getAttribute("href")).toBe("/terms.html#community");

  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "닉네임" });
  expect(input.getAttribute("maxlength")).toBeNull();
  const describedBy = input.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  const desc = describedBy ? document.getElementById(describedBy) : null;
  expect(desc?.textContent).toContain("(1~24자)");
});

test("1자 닉네임과 24자 닉네임 제출은 서버 저장 후 onSaved를 호출한다", async () => {
  const updateSpy = vi
    .spyOn(communityApi, "updateNickname")
    .mockImplementation(async (nickname) => ({ nickname }));
  const onSaved = vi.fn();

  render(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);
  const input = screen.getByRole("textbox", { name: "닉네임" });
  const submit = screen.getByRole("button", { name: "저장" });

  fireEvent.change(input, { target: { value: "별" } });
  fireEvent.click(submit);

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("별"));
  expect(updateSpy).toHaveBeenCalledWith("별");
  expect(useSessionProfileStore.getState().nickname).toBe("별");

  const maxName = "가".repeat(24);
  fireEvent.change(input, { target: { value: maxName } });
  fireEvent.click(submit);

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(maxName));
  expect(updateSpy).toHaveBeenCalledWith(maxName);
  expect(useSessionProfileStore.getState().nickname).toBe(maxName);
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
});

test("25자 닉네임은 길이 오류를 보이고 저장 요청을 보내지 않는다", () => {
  const updateSpy = vi.spyOn(communityApi, "updateNickname");
  const onSaved = vi.fn();

  render(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);
  const input = screen.getByRole("textbox", { name: "닉네임" });

  fireEvent.change(input, { target: { value: "가".repeat(25) } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));

  expect(screen.getByRole("alert").textContent).toContain("1자 이상 24자 이하");
  expect(updateSpy).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

test("서로게이트 페어 이모지 13자 닉네임은 검증을 통과하고 서버에 저장된다", async () => {
  const emojiName = "😀".repeat(13);
  const updateSpy = vi
    .spyOn(communityApi, "updateNickname")
    .mockImplementation(async (nickname) => ({ nickname }));
  const onSaved = vi.fn();

  render(<NicknameDialog open onClose={vi.fn()} onSaved={onSaved} />);
  const input = screen.getByRole("textbox", { name: "닉네임" });

  fireEvent.change(input, { target: { value: emojiName } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(emojiName));
  expect(updateSpy).toHaveBeenCalledWith(emojiName);
  expect(useSessionProfileStore.getState().nickname).toBe(emojiName);
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
});

test("24자 닉네임 저장 후 대화상자를 다시 열면 잘리지 않은 전체 닉네임을 채운다", async () => {
  const maxName = "가".repeat(24);
  vi.spyOn(communityApi, "updateNickname").mockImplementation(async (nickname) => ({ nickname }));
  const onSaved = vi.fn();
  const onClose = vi.fn();

  const { rerender } = render(<NicknameDialog open onClose={onClose} onSaved={onSaved} />);
  fireEvent.change(screen.getByRole("textbox", { name: "닉네임" }), { target: { value: maxName } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(maxName));

  rerender(<NicknameDialog open={false} onClose={onClose} onSaved={onSaved} />);
  rerender(<NicknameDialog open onClose={onClose} onSaved={onSaved} />);

  const reopenedInput = screen.getByRole<HTMLInputElement>("textbox", { name: "닉네임" });
  expect(reopenedInput.value).toBe(maxName);
});
