// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AccountProvider } from "../../api/accountTypes";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DeleteAccountConfirm } from "./DeleteAccountConfirm";
import { NAVER_UNLINK_NOTE } from "./LegalLinksSection";

const EXPECTED_COMMUNITY_KEEP_NOTE =
  "커뮤니티에 쓴 글·댓글·채팅은 지워지지 않고 ‘탈퇴한 사용자’로 표시됩니다. 지우려면 계정을 삭제하기 전에 직접 지우세요.";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
});

function ControlledConfirm({
  linkedProviders,
  onConfirm,
}: {
  readonly linkedProviders: readonly AccountProvider[];
  readonly onConfirm: () => void;
}) {
  const [phrase, setPhrase] = useState("");
  return (
    <DeleteAccountConfirm
      linkedProviders={linkedProviders}
      phrase={phrase}
      busy={false}
      error={null}
      onPhraseChange={setPhrase}
      onConfirm={onConfirm}
      onCancel={vi.fn()}
    />
  );
}

test("Google과 네이버 계정 모두에서 커뮤니티 게시물 유지 안내를 보이고 네이버 연동 해제는 네이버가 연결된 계정에서만 보인다", () => {
  const { rerender } = render(<ControlledConfirm linkedProviders={["email", "google"]} onConfirm={vi.fn()} />);
  const googleDialog = screen.getByRole("alertdialog", { name: "계정을 삭제할까요?" });
  expect(googleDialog.textContent).toContain(EXPECTED_COMMUNITY_KEEP_NOTE);
  expect(googleDialog.textContent).not.toContain(NAVER_UNLINK_NOTE);

  rerender(<ControlledConfirm linkedProviders={["email", "naver"]} onConfirm={vi.fn()} />);
  const naverDialog = screen.getByRole("alertdialog", { name: "계정을 삭제할까요?" });
  expect(naverDialog.textContent).toContain(EXPECTED_COMMUNITY_KEEP_NOTE);
  expect(naverDialog.textContent).toContain(NAVER_UNLINK_NOTE);
});

test("확인 문구로 '계정 삭제'를 입력해야 삭제 단추가 열리고 누르면 onConfirm이 호출된다", () => {
  const onConfirm = vi.fn();
  render(<ControlledConfirm linkedProviders={["google"]} onConfirm={onConfirm} />);

  const confirmButton = screen.getByRole<HTMLButtonElement>("button", { name: "계정 삭제" });
  const input = screen.getByRole("textbox");
  expect(confirmButton.disabled).toBe(true);

  fireEvent.change(input, { target: { value: "계정" } });
  expect(confirmButton.disabled).toBe(true);

  fireEvent.change(input, { target: { value: "계정 삭제" } });
  expect(confirmButton.disabled).toBe(false);

  fireEvent.click(confirmButton);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});
