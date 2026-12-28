// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { useSessionProfileStore, type SessionProfile } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DialogFrame } from "../../ui/DialogParts";
import { MyInfoSection, NO_NICKNAME_TEXT } from "./MyInfoSection";

resetDomAfterEach();

const namedProfile: SessionProfile = { nickname: "홍길동", chosenNickname: "schu", email: null };
const unnamedProfile: SessionProfile = { nickname: "홍길동", chosenNickname: null, email: "star@example.test" };

let sent: ReturnType<typeof stubFetch>;

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "public" });
  useSessionProfileStore.setState(namedProfile);
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "naver",
      accountId: "acct-self",
      signedInAt: 1_700_000_000,
      sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
  sent = stubFetch((call) => {
    if (call.method !== "PUT" || call.pathname !== "/v1/profile/nickname") return undefined;
    const { nickname } = call.json() as { nickname: string };
    if (nickname === "운영자") return { status: 400, body: { code: "invalid_request", message: "이 닉네임은 쓸 수 없습니다" } };
    return { body: { nickname } };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const renderSection = (ui: ReactNode, client = createTestQueryClient()) => ({
  client,
  ...render(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> }),
});

function StoredProfileSection() {
  const profile = useSessionProfileStore();
  return <MyInfoSection provider="naver" profile={profile} />;
}

const region = () => screen.getByRole("region", { name: "내 정보" });
const nicknameInput = () => screen.getByRole<HTMLInputElement>("textbox", { name: "닉네임" });
const savedNames = () => sent.callsTo("PUT", "/v1/profile/nickname").map((call) => (call.json() as { nickname: string }).nickname);

test("정한 닉네임과 이메일·로그인 제공자를 보이고 로그인 때 받은 이름은 보이지 않는다", () => {
  renderSection(<MyInfoSection provider="naver" profile={{ ...namedProfile, email: "star@example.test" }} />);
  expect(region().textContent).toContain("schu");
  expect(region().textContent).not.toContain("홍길동");
  expect(region().textContent).toContain("star@example.test");
  expect(region().textContent).toContain("네이버");
  expect(screen.getByRole("button", { name: "닉네임 바꾸기" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
});

test("로그인 제공자와 로그인 시각을 한 줄로 보인다", () => {
  renderSection(<MyInfoSection provider="google" profile={null} signedInAt={1_700_000_000} />);
  expect(region().textContent).toContain("Google로 로그인, 2023-11-15 07:13");
});

test("로그인 때 받은 이름만 있으면 닉네임 없음과 정하기를 보이고 입력은 비어 있다", () => {
  renderSection(<MyInfoSection provider="naver" profile={unnamedProfile} />);
  expect(region().textContent).toContain(NO_NICKNAME_TEXT);
  expect(region().textContent).not.toContain("홍길동");
  fireEvent.click(screen.getByRole("button", { name: "닉네임 정하기" }));
  expect(nicknameInput().value).toBe("");
});

test("프로필이 없는 연결에서도 닉네임 줄과 정하기 단추가 보인다", () => {
  renderSection(<MyInfoSection provider="google" profile={null} />);
  expect(region().textContent).toContain(NO_NICKNAME_TEXT);
  expect(screen.getByRole("button", { name: "닉네임 정하기" })).toBeTruthy();
  expect(region().textContent).toContain("Google");
});

test("저장하면 서버에 보내고 커뮤니티 조회를 새로 하며 바꾸기 단추로 초점이 돌아온다", async () => {
  useSessionProfileStore.setState(unnamedProfile);
  const { client } = renderSection(<StoredProfileSection />);
  client.setQueryData(["community", "chat"], []);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 정하기" }));
  fireEvent.change(nicknameInput(), { target: { value: "  schu  " } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));

  const changeButton = await screen.findByRole("button", { name: "닉네임 바꾸기" });
  expect(savedNames()).toEqual(["schu"]);
  expect(useSessionProfileStore.getState().chosenNickname).toBe("schu");
  expect(useSessionProfileStore.getState().nickname).toBe("홍길동");
  expect(client.getQueryState(["community", "chat"])?.isInvalidated).toBe(true);
  expect(region().textContent).toContain("schu");
  await waitFor(() => expect(document.activeElement).toBe(changeButton));
});

test("빈 값은 저장하지 않고 알려 준다", () => {
  renderSection(<StoredProfileSection />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(nicknameInput(), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(screen.getByRole("alert").textContent).toBe("닉네임을 입력하세요");
  expect(nicknameInput().getAttribute("aria-invalid")).toBe("true");
  expect(savedNames()).toEqual([]);
});

test("서버가 거절하면 서버 문구를 보이고 편집을 이어 간다", async () => {
  renderSection(<StoredProfileSection />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(nicknameInput(), { target: { value: "운영자" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("이 닉네임은 쓸 수 없습니다"));
  expect(useSessionProfileStore.getState().chosenNickname).toBe("schu");
  expect(nicknameInput().value).toBe("운영자");
});

test("바꾸지 않고 저장하면 서버에 보내지 않는다", () => {
  renderSection(<StoredProfileSection />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(savedNames()).toEqual([]);
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
});

test("취소와 Esc는 입력을 버리고 저장하지 않는다", () => {
  renderSection(<StoredProfileSection />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(nicknameInput(), { target: { value: "임시" } });
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닉네임 바꾸기" }));

  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  fireEvent.change(nicknameInput(), { target: { value: "임시2" } });
  fireEvent.keyDown(nicknameInput(), { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  expect(savedNames()).toEqual([]);
  expect(useSessionProfileStore.getState().chosenNickname).toBe("schu");
});

test("DialogFrame 안에서 편집 중 Esc는 대화상자를 닫지 않고 편집만 취소하며 두 번째 Esc는 대화상자를 닫는다", () => {
  const onDialogClose = vi.fn();
  renderSection(
    <DialogFrame
      labelledBy="settings-title"
      width="w-[480px]"
      onClose={onDialogClose}
    >
      <h2 id="settings-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={namedProfile} />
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
  const { rerender } = renderSection(
    <DialogFrame labelledBy="outer-title" width="w-[480px]" onClose={onOuterClose}>
      <h2 id="outer-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={namedProfile} />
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
      <MyInfoSection provider="naver" profile={namedProfile} />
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

test("닉네임 편집 중 바깥 입력칸에 초점이 있을 때 Esc는 바깥 입력칸의 초점을 빼앗지 않는다", () => {
  const onDialogClose = vi.fn();
  renderSection(
    <DialogFrame labelledBy="settings-title" width="w-[480px]" onClose={onDialogClose}>
      <h2 id="settings-title">시스템 설정</h2>
      <MyInfoSection provider="naver" profile={namedProfile} />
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

test("닉네임 입력칸은 안내 문구를 aria-describedby로 연결하고 13자는 거절하며 이모지 12자는 저장한다", async () => {
  renderSection(<StoredProfileSection />);
  fireEvent.click(screen.getByRole("button", { name: "닉네임 바꾸기" }));
  const input = nicknameInput();

  expect(input.getAttribute("maxlength")).toBeNull();
  const describedBy = input.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  const hint = document.getElementById(describedBy!.split(/\s+/)[0]!);
  expect(hint?.textContent).toContain("최대 12자");

  fireEvent.change(input, { target: { value: "가".repeat(13) } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(screen.getByRole("textbox", { name: "닉네임" })).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("12자");
  expect(savedNames()).toEqual([]);

  const twelveEmojis = "😀".repeat(12);
  fireEvent.change(input, { target: { value: twelveEmojis } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "닉네임" })).toBeNull());
  expect(savedNames()).toEqual([twelveEmojis]);
  expect(useSessionProfileStore.getState().chosenNickname).toBe(twelveEmojis);
});
