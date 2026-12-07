// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { PublicSystemSettings } from "../../public-mode/PublicSystemSettings";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";

beforeEach(() => {
  useServerModeStore.setState({ kind: "public" });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
});

resetDomAfterEach();

test("로그인 상태의 공개 시스템 설정에는 데이터 메뉴가 보이고 로그아웃 상태에서는 숨겨진다", () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    return { body: {} };
  });

  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "user-1",
      signedInAt: 1_700_000_000,
      sync: { state: "running", lastSuccessAt: 1_700_000_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });

  const signedInView = renderWithProviders(<PublicSystemSettings menu={null} />);
  const dataTab = screen.getByRole("tab", { name: "데이터" });
  expect(dataTab).toBeTruthy();
  fireEvent.click(dataTab);
  expect(screen.getByRole("button", { name: "셋업 내보내기" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "셋업 가져오기" })).toBeTruthy();
  signedInView.unmount();
  signedInView.client.clear();

  useAccountStore.setState({ status: { state: "signed_out" } });
  const signedOutView = renderWithProviders(<PublicSystemSettings menu={null} />);
  expect(screen.queryByRole("tab", { name: "데이터" })).toBeNull();
  signedOutView.unmount();
  signedOutView.client.clear();
});
