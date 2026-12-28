// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { useAppUpdateStore } from "../../stores/appUpdate";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { AccountMenuButton } from "./AccountMenuButton";

vi.mock("./MePopover", () => {
  throw new Error("조각 없음");
});

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  stubFetch(() => ({ body: {} }));
  useAlertCenterStore.getState().close();
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState({ status: { state: "local_only" } });
});

test("팝오버 조각을 받지 못해도 지금 문제와 새로 고침 단추는 보인다", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  act(() => useAppUpdateStore.getState().note("screen"));
  renderWithProviders(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  expect((await screen.findByTestId("shell-alert-panel")).textContent).toContain("화면 일부를 받지 못했습니다");
  expect(screen.getByRole("button", { name: "새로 고침" })).toBeTruthy();
});
