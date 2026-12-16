// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DialogFrame } from "../../ui/DialogParts";
import { MyInfoSection, NO_NICKNAME_TEXT } from "./MyInfoSection";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

const region = () => screen.getByRole("region", { name: "내 정보" });

test("네이버 닉네임만 있으면 닉네임·바꾸기와 이메일·로그인 제공자를 보인다", () => {
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: "star@example.test" }} />);
  expect(region().textContent).toContain("별빛");
  expect(region().textContent).toContain("star@example.test");
  expect(region().textContent).toContain("네이버");
  expect(screen.getByRole("button", { name: "닉네임 바꾸기" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
});

test("로그인 제공자와 로그인 시각을 한 줄로 보인다", () => {
  render(<MyInfoSection provider="google" profile={null} signedInAt={1_700_000_000} />);
  expect(region().textContent).toContain("Google로 로그인, 2023-11-15 07:13");
});

test("직접 정한 이름만 있으면 그 이름과 바꾸기를 보이고 되돌리기는 없다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "수진" } } });
  render(<MyInfoSection provider="google" profile={null} />);
  expect(region().textContent).toContain("수진");
  expect(region().textContent).toContain("Google");
  expect(screen.getByRole("button", { name: "닉네임 바꾸기" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  expect(region().textContent).not.toContain("@");
});

test("직접 정한 이름과 네이버 닉네임이 둘 다 있으면 보조 줄과 되돌리기를 보인다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "수진" } } });
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: "star@example.test" }} />);
  expect(region().textContent).toContain("수진");
  expect(region().textContent).toContain("네이버 닉네임: 별빛");
  expect(screen.getByRole("button", { name: "닉네임 바꾸기" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "되돌리기" })).toBeTruthy();
});

test("둘 다 없으면 닉네임 없음과 정하기를 보이고 이메일 줄은 없다", () => {
  render(<MyInfoSection provider="naver" profile={{ nickname: null, email: null }} />);
  expect(region().textContent).toContain(NO_NICKNAME_TEXT);
  expect(screen.getByRole("button", { name: "닉네임 정하기" })).toBeTruthy();
  expect(region().textContent).not.toContain("@");
});

test("프로필이 없는 연결에서도 닉네임 줄과 정하기 단추가 보인다", () => {
  render(<MyInfoSection provider="google" profile={null} />);
  expect(region().textContent).toContain(NO_NICKNAME_TEXT);
  expect(screen.getByRole("button", { name: "닉네임 정하기" })).toBeTruthy();
  expect(region().textContent).toContain("Google");
});

test("정하기에서 이름을 저장하면 스토어가 갱신되고 바꾸기 단추로 초점이 돌아온다", () => {
  render(<MyInfoSection provider="google" profile={null} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 정하기" }));
  const input = screen.getByRole("textbox", { name: "닉네임" });
  fireEvent.change(input, { target: { value: "수진" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBe("수진");
  expect(region().textContent).toContain("수진");
  const changeButton = screen.getByRole("button", { name: "닉네임 바꾸기" });
  expect(document.activeElement).toBe(changeButton);
});

test("바꾸기에서 빈 값으로 저장하면 직접 정한 이름이 지워진다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "수진" } } });
  render(<MyInfoSection provider="google" profile={null} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  const input = screen.getByRole("textbox", { name: "닉네임" });
  fireEvent.change(input, { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(region().textContent).toContain(NO_NICKNAME_TEXT);
  expect(screen.getByRole("button", { name: "닉네임 정하기" })).toBeTruthy();
});

test("되돌리기를 누르면 직접 정한 이름이 지워지고 네이버 닉네임으로 돌아간다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "수진" } } });
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(region().textContent).toContain("별빛");
  expect(region().textContent).not.toContain("네이버 닉네임: 별빛");
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닉네임 바꾸기" }));
});

test("취소와 Esc는 입력을 버리고 스토어를 바꾸지 않는다", () => {
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(screen.getByRole("textbox", { name: "닉네임" }), { target: { value: "임시" } });
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닉네임 바꾸기" }));

  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  const input = screen.getByRole("textbox", { name: "닉네임" });
  fireEvent.change(input, { target: { value: "임시2" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닉네임 바꾸기" }));
});

test("네이버 닉네임을 바꾸지 않고 저장하면 직접 정한 이름으로 저장하지 않는다", () => {
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  expect(region().textContent).toContain("별빛");
});

test("덮어쓴 상태에서 제공자 닉네임과 같은 값으로 저장하면 직접 정한 이름이 지워진다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "수진" } } });
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(screen.getByRole("textbox", { name: "닉네임" }), { target: { value: "별빛" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  expect(region().textContent).not.toContain("네이버 닉네임: 별빛");
  expect(region().textContent).toContain("별빛");
});

test("12자를 넘는 제공자 닉네임에 공백만 붙여 저장해도 덮어쓰지 않는다", () => {
  const longProvider = "긴네이버닉네임열다섯글자이상임";
  render(<MyInfoSection provider="naver" profile={{ nickname: longProvider, email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(screen.getByRole("textbox", { name: "닉네임" }), { target: { value: `  ${longProvider}  ` } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(region().textContent).toContain(longProvider);
});

test("DialogFrame 안에서 편집 중 Esc는 대화상자를 닫지 않고 편집만 취소하며 두 번째 Esc는 대화상자를 닫는다", () => {
  const onDialogClose = vi.fn();
  render(
    <DialogFrame
      labelledBy="settings-title"
      width="w-[480px]"
      onClose={onDialogClose}
    >
      <h2 id="settings-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />
    </DialogFrame>,
  );

  const dispatchWindowEscape = (init: KeyboardEventInit = {}) => {
    act(() => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(event);
    });
  };

  for (const focusTarget of ["input", "저장", "취소"] as const) {
    fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
    if (focusTarget === "input") screen.getByRole("textbox", { name: "닉네임" }).focus();
    else screen.getByRole("button", { name: focusTarget }).focus();
    dispatchWindowEscape();
    expect(onDialogClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  }

  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  dispatchWindowEscape({ isComposing: true });
  expect(screen.getByRole("textbox", { name: "닉네임" })).toBeTruthy();
  expect(onDialogClose).not.toHaveBeenCalled();

  dispatchWindowEscape({ keyCode: 229 });
  expect(screen.getByRole("textbox", { name: "닉네임" })).toBeTruthy();
  expect(onDialogClose).not.toHaveBeenCalled();

  dispatchWindowEscape();
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
  expect(onDialogClose).not.toHaveBeenCalled();

  dispatchWindowEscape();
  expect(onDialogClose).toHaveBeenCalledTimes(1);
});

test("DialogFrame에 별도 배선 없이도 편집 중 Esc는 편집만 취소하고 중첩 대화상자 Esc와 충돌하지 않는다", () => {
  const onOuterClose = vi.fn();
  const onInnerClose = vi.fn();
  const { rerender } = render(
    <DialogFrame labelledBy="outer-title" width="w-[480px]" onClose={onOuterClose}>
      <h2 id="outer-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />
    </DialogFrame>,
  );

  const dispatchWindowEscape = () => {
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  };

  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  dispatchWindowEscape();
  expect(onOuterClose).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  rerender(
    <DialogFrame labelledBy="outer-title" width="w-[480px]" onClose={onOuterClose}>
      <h2 id="outer-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />
      <DialogFrame labelledBy="inner-title" width="w-[320px]" onClose={onInnerClose}>
        <h2 id="inner-title">확인</h2>
      </DialogFrame>
    </DialogFrame>,
  );
  dispatchWindowEscape();
  expect(onInnerClose).toHaveBeenCalledTimes(1);
  expect(onOuterClose).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "닉네임" })).toBeTruthy();
});

test("저장된 displayName이 공급자 닉네임과 같을 때 같은 값 저장 시 displayName을 null로 정리한다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "별빛" } } });
  render(<MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
});

test("닉네임 편집 중 바깥 입력칸에 초점이 있을 때 Esc는 바깥 입력칸의 초점을 빼앗지 않는다", () => {
  const onDialogClose = vi.fn();
  render(
    <DialogFrame labelledBy="settings-title" width="w-[480px]" onClose={onDialogClose}>
      <h2 id="settings-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={{ nickname: "별빛", email: null }} />
      <input aria-label="계정 삭제 확인" />
    </DialogFrame>,
  );

  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  const deleteInput = screen.getByRole("textbox", { name: "계정 삭제 확인" });
  deleteInput.focus();
  expect(document.activeElement).toBe(deleteInput);

  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
  expect(onDialogClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(deleteInput);
});

test("닉네임 입력칸은 안내 문구를 aria-describedby로 연결하고 이모지 12자와 12자 초과 경고를 정확히 처리한다", () => {
  const longProvider = "긴네이버닉네임열다섯글자이상임";
  render(<MyInfoSection provider="naver" profile={{ nickname: longProvider, email: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  const input = screen.getByRole("textbox", { name: "닉네임" }) as HTMLInputElement;

  expect(input.getAttribute("maxlength")).toBeNull();
  const describedBy = input.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  const hint = document.getElementById(describedBy!.split(/\s+/)[0]!);
  expect(hint?.textContent).toContain("최대 12자");

  fireEvent.change(input, { target: { value: longProvider.slice(0, -1) } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  expect(screen.getByRole("textbox", { name: "닉네임" })).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("12자");

  const twelveEmojis = "😀".repeat(12);
  fireEvent.change(input, { target: { value: twelveEmojis } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(useUiStore.getState().prefs.profile.displayName).toBe(twelveEmojis);
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
});
