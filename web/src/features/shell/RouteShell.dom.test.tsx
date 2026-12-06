// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test } from "vitest";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { LandingBar } from "../landing/LandingBar";
import { RouteShell } from "./RouteShell";

beforeEach(() => {
  installDomShims();
  useAccountStore.setState({ status: null, loginFailure: null });
  usePersistStore.setState({ phase: { kind: "restoring" } });
  useSelectionStore.setState({ dialog: null, toast: null });
});

resetDomAfterEach();

test("F12: 복원 중(restoring)에는 LandingBar 계정 메뉴 단추가 비활성이고 RouteShell이 시스템 설정 창을 열지 않는다", () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useSelectionStore.setState({ dialog: { kind: "system-settings", menu: null } });
  const ref = createRef<HTMLButtonElement>();
  const wrap = (overlaysEnabled: boolean, restoring: boolean) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RouteShell overlaysEnabled={overlaysEnabled}>
          <LandingBar signedOut={false} restoring={restoring} loginOpen={false} loginRef={ref} onToggleLogin={() => {}} />
        </RouteShell>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(wrap(false, true));

  const button = screen.getByTestId("account-menu-button") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByRole("menu", { name: "계정 메뉴" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "시스템 설정" })).toBeNull();

  usePersistStore.setState({ phase: { kind: "ready" } });
  useAccountStore.setState({ status: { state: "local_only" }, loginFailure: null });
  rerender(wrap(true, false));

  expect((screen.getByTestId("account-menu-button") as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByRole("dialog", { name: "시스템 설정" })).toBeTruthy();
});
