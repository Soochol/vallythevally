// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneMore } from "./PhoneMore";
import { PhoneTabs } from "./PhoneTabs";

const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "naver",
  accountId: "0123456789abcdef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: SIGNED_IN });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useSelectionStore.setState({ dialog: { kind: "phone-more" } });
});

resetDomAfterEach();

test("더보기에서 로그아웃 확인 중 Esc는 확인 단계만 닫고 더보기는 남긴다", () => {
  render(<MemoryRouter><PhoneMore page="workspace" /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "로그아웃" }));
  expect(screen.getByRole("alertdialog", { name: "로그아웃 확인" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("공개 모드에서는 모바일 더보기 시트와 탭 활성 판정에서 모으기가 빠진다", () => {
  render(<MemoryRouter><PhoneMore page="workspace" /></MemoryRouter>);
  expect(screen.queryByRole("button", { name: "모으기" })).toBeNull();
  for (const label of ["히트맵", "ETF", "매매 복기", "백테스트"]) {
    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  }

  useSelectionStore.setState({ dialog: null });
  const { rerender } = render(<MemoryRouter><PhoneTabs page="accumulate" /></MemoryRouter>);
  expect(screen.getByRole("button", { name: /^더보기/ }).getAttribute("aria-current")).toBeNull();
  rerender(<MemoryRouter><PhoneTabs page="heatmap" /></MemoryRouter>);
  expect(screen.getByRole("button", { name: /^더보기/ }).getAttribute("aria-current")).toBe("page");
});

test("앱 모드에서는 모바일 더보기 시트와 탭 활성 판정에 모으기가 들어간다", () => {
  useServerModeStore.setState({ kind: "local" });
  render(<MemoryRouter><PhoneMore page="workspace" /></MemoryRouter>);
  expect(screen.getByRole("button", { name: "모으기" })).toBeTruthy();

  useSelectionStore.setState({ dialog: null });
  render(<MemoryRouter><PhoneTabs page="accumulate" /></MemoryRouter>);
  expect(screen.getByRole("button", { name: /^더보기/ }).getAttribute("aria-current")).toBe("page");
});
