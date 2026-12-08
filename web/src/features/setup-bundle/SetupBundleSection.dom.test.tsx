// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { PublicSystemSettings } from "../../public-mode/PublicSystemSettings";
import { useServerModeStore } from "../../public-mode/serverMode";
import { findForbiddenPublicCopy } from "../../lib/publicCopy";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../stores/serverClock";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { SetupBundleSection } from "./SetupBundleSection";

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

test("내보내기 파일명은 벽시계가 아니라 서버 시각의 KST이고 숫자가 금지어로 읽히지 않는다", async () => {
  stubFetch(({ pathname }) => ({ body: pathname.startsWith("/v1/documents") ? [] : {} }));
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:setup", revokeObjectURL: () => {} }));
  useServerClock.setState({ serverTimeOrigin: Date.UTC(2028, 4, 3, 23, 0, 55) - performance.now() });

  renderWithProviders(<SetupBundleSection />);
  fireEvent.click(screen.getByRole("button", { name: "셋업 내보내기" }));

  const shown = await screen.findByText(/vally-setup-.*\.json/);
  expect(shown.textContent).toContain("vally-setup-2028-05-04_08-00-55.json");
  expect(findForbiddenPublicCopy(shown.textContent ?? "")).toBeNull();
});
