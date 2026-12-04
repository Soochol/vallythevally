// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DESKTOP_QUERY } from "../../lib/media";
import { DEFAULT_UI_PREFS, readCoachState } from "../../persist/uiState";
import { SystemSettingsDialog } from "../system-settings/SystemSettingsDialog";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useWizardStore } from "../setup-wizard/wizardOpen";
import { CoachTourHost } from "./CoachTour";
import { useCoachStore } from "./coachStore";
import { COACH_STEPS } from "./tour";

function mockMatchMedia(desktop: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === DESKTOP_QUERY ? desktop : !desktop,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function setRect(element: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  vi.spyOn(element, "getBoundingClientRect").mockImplementation(() => ({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  }));
}

beforeEach(() => {
  mockMatchMedia(true);
  Object.defineProperty(window, "innerWidth", { value: 1440, writable: true, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 900, writable: true, configurable: true });
  useCoachStore.getState().reset();
  useServerModeStore.setState({ kind: "public" });
  usePersistStore.setState({ phase: { kind: "ready" } });
  useUiStore.getState().load(DEFAULT_UI_PREFS, { coach: "pending" });
  useSelectionStore.setState({ dialog: null });
  useWizardStore.setState({ open: false });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "user-1",
      signedInAt: 1_762_650_000,
      sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
});

afterEach(() => {
  useCoachStore.getState().reset();
});

resetDomAfterEach();

test("공개 모드·데스크톱·pending 상태에서만 자동으로 열리고 조건이 어긋나면 열리지 않는다", () => {
  useServerModeStore.setState({ kind: "local" });
  const local = render(<CoachTourHost page="workspace" />);
  expect(screen.queryByTestId("coach-tour")).toBeNull();
  local.unmount();

  useServerModeStore.setState({ kind: "public" });
  mockMatchMedia(false);
  const phone = render(<CoachTourHost page="workspace" />);
  expect(screen.queryByTestId("coach-tour")).toBeNull();
  phone.unmount();

  mockMatchMedia(true);
  useUiStore.getState().load(DEFAULT_UI_PREFS, { coach: "done" });
  const done = render(<CoachTourHost page="workspace" />);
  expect(screen.queryByTestId("coach-tour")).toBeNull();
  done.unmount();

  useUiStore.getState().load(DEFAULT_UI_PREFS, { coach: "pending" });
  useWizardStore.setState({ open: true });
  const wizard = render(<CoachTourHost page="workspace" />);
  expect(screen.queryByTestId("coach-tour")).toBeNull();
  wizard.unmount();

  useWizardStore.setState({ open: false });
  render(<CoachTourHost page="workspace" />);
  const tour = screen.getByTestId("coach-tour");
  expect(tour.querySelector("[data-coach-progress]")?.textContent).toBe(`1 / ${COACH_STEPS.length}`);
  expect(screen.queryByRole("button", { name: "이전" })).toBeNull();
  expect(screen.getByRole("button", { name: "다음" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "건너뛰기 (Esc)" })).toBeTruthy();
});

test("Esc로 닫으면 done을 저장하고 초점이 복귀하며 열리는 동안 차트 단축키를 막는다", () => {
  const outsideButton = document.createElement("button");
  outsideButton.textContent = "바깥";
  document.body.appendChild(outsideButton);
  outsideButton.focus();

  const bubbleHotkey = vi.fn();
  window.addEventListener("keydown", bubbleHotkey);

  try {
    renderWithProviders(<CoachTourHost page="workspace" />);
    expect(screen.getByTestId("coach-tour")).toBeTruthy();

    fireEvent.keyDown(window, { key: "/" });
    expect(bubbleHotkey).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("coach-tour")).toBeNull();
    expect(document.querySelector("[data-coach-shade]")).toBeNull();
    expect(document.querySelector("[data-coach-ring]")).toBeNull();
    expect(readCoachState(useUiStore.getState().extra)).toBe("done");
    expect(document.activeElement).toBe(outsideButton);
  } finally {
    window.removeEventListener("keydown", bubbleHotkey);
    outsideButton.remove();
  }
});

test("대상이 없으면 고리 없이 가운데 카드로 보이고 창 크기가 바뀌면 구멍이 대상 사각형을 따라간다", () => {
  const { container } = renderWithProviders(
    <>
      <header aria-label="차트 도구 막대">
        <button type="button" aria-label="종목·지표·명령 찾기">검색</button>
      </header>
      <CoachTourHost page="workspace" />
    </>,
  );

  const searchButton = container.querySelector<HTMLElement>('button[aria-label="종목·지표·명령 찾기"]')!;
  const card = screen.getByTestId("coach-tour").querySelector<HTMLElement>("[data-coach-card]")!;
  expect(card.getAttribute("data-coach-placement")).toBe("center");
  expect(document.querySelector("[data-coach-ring]")).toBeNull();

  let box = { left: 420, top: 10, width: 220, height: 34 };
  setRect(searchButton, box);

  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  try {
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    const ring = document.querySelector<HTMLElement>("[data-coach-ring]")!;
    expect(ring).not.toBeNull();
    expect(ring.style.left).toBe("414px");

    box = { left: 300, top: 12, width: 180, height: 34 };
    setRect(searchButton, box);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(document.querySelector<HTMLElement>("[data-coach-ring]")?.style.left).toBe("294px");
  } finally {
    rafSpy.mockRestore();
  }
});

test("공개 시스템 설정 일반 탭의 화면 안내 다시 보기는 설정 창을 닫고 기록을 바꾸지 않고 투어를 연다", () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    return { body: {} };
  });
  useUiStore.getState().load(DEFAULT_UI_PREFS, { coach: "done" });
  useSelectionStore.setState({ dialog: { kind: "system-settings", menu: "general" } });

  const { client } = renderWithProviders(
    <>
      <SystemSettingsDialog />
      <CoachTourHost page="workspace" />
    </>,
  );

  fireEvent.click(screen.getByRole("button", { name: "화면 안내 다시 보기" }));
  expect(useSelectionStore.getState().dialog).toBeNull();
  expect(screen.getByTestId("coach-tour")).toBeTruthy();

  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByTestId("coach-tour")).toBeNull();
  expect(readCoachState(useUiStore.getState().extra)).toBe("done");
  client.clear();
});
