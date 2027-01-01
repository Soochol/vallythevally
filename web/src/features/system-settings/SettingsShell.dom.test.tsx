// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import type { SettingsPlace } from "../../lib/settingsPlace";
import { useAccountStore } from "../../stores/account";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useHotkeyRecording } from "./hotkeyRecording";
import { SystemSettingsDialog } from "./SystemSettingsDialog";

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => true }));
vi.mock("../../lib/media", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/media")>();
  return { ...original, useMediaQuery: (query: string) => (query === original.DESKTOP_QUERY ? !layout.phone : original.useMediaQuery(query)) };
});

resetDomAfterEach();

const KEY = "A".repeat(43);
const dialogPlace = () => {
  const dialog = useSelectionStore.getState().dialog;
  return dialog?.kind === "system-settings" ? dialog.place : null;
};
const open = (place: SettingsPlace) => act(() => useSelectionStore.getState().openSystemSettings(place));
const openers = { account: { at: "detail", detail: { kind: "account", keyId: KEY } } } as const;

beforeEach(() => {
  installDomShims();
  layout.phone = false;
  document.head.innerHTML = '<meta name="tikk-vault" content="https://vault.tikk.test/vault.html">';
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({
    status: { state: "signed_in", provider: "google", accountId: "user-1", signedInAt: 1_700_000_000, sync: { state: "running", lastSuccessAt: 1_700_000_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null } },
  });
  stubFetch(({ pathname }) => (pathname === "/api/collector/access" ? { body: { access: "denied" } } : { body: {} }));
  useKeyPresenceStore.getState().setEngine("off");
  useKeyPresenceStore.getState().setEngine("ready");
  useKeyPresenceStore.getState().receiveKeys([{ id: KEY, broker: "kiwoom", alias: "주계좌" }]);
  useHotkeyRecording.getState().stop();
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
});

const menuLabel = (tab: HTMLElement) => tab.querySelector(".truncate")?.textContent;

test("다섯 상세를 오가는 동안 대화상자는 하나이고 이름은 그대로이며 제목이 상세에 맞는다", () => {
  open({ at: "menu", menu: "kiwoom" });
  renderWithProviders(<SystemSettingsDialog />);
  const details: readonly [SettingsPlace, string][] = [
    [{ at: "detail", detail: { kind: "account-add" } }, "계좌 연결"],
    [{ at: "detail", detail: { kind: "key-restore" } }, "키 불러오기"],
    [openers.account, "주계좌"],
    [{ at: "detail", detail: { kind: "vault-sync" } }, "다른 기기에서도 쓰기"],
    [{ at: "detail", detail: { kind: "bundle-import", file: new File(["{}"], "setup.json") } }, "셋업 가져오기"],
  ];
  for (const [place, title] of details) {
    open(place);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog", { name: "시스템 설정" });
    expect(within(dialog).getByRole("heading", { name: title, level: 2 })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  }
});

test("증권사 · 계좌 머리에 계좌번호 보이기와 계좌 연결 단추가 있고 상세나 다른 탭에서는 사라진다", () => {
  open({ at: "menu", menu: "kiwoom" });
  renderWithProviders(<SystemSettingsDialog />);
  const head = screen.getByRole("dialog", { name: "시스템 설정" }).querySelector(".sys-head") as HTMLElement;
  expect(within(head).getByRole("button", { name: "계좌번호 보이기" })).toBeTruthy();
  expect(within(head).getByRole("button", { name: "계좌 연결" })).toBeTruthy();

  open({ at: "detail", detail: { kind: "account-add" } });
  expect(within(head).queryByRole("button", { name: "계좌번호 보이기" })).toBeNull();

  open({ at: "menu", menu: "hotkeys" });
  expect(within(head).queryByRole("button", { name: "계좌번호 보이기" })).toBeNull();
});

test("키움 IP가 거절된 상태에서 증권사 · 계좌 탭을 열면 키움 IP 칸이 저절로 펼쳐진다", () => {
  useKeyPresenceStore.getState().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } });
  open({ at: "menu", menu: "kiwoom" });
  renderWithProviders(<SystemSettingsDialog />);
  expect(screen.getByTestId("broker-ip-panel-kiwoom")).toBeTruthy();
});

test("상세에서 뒤로 버튼은 그 메뉴로 돌아가 상세를 연 조작에 초점을 돌려준다", () => {
  open({ at: "menu", menu: "kiwoom" });
  renderWithProviders(<SystemSettingsDialog />);
  const opener = screen.getByRole("button", { name: "주계좌 키 교체 · 삭제" });
  opener.focus();
  fireEvent.click(opener);
  expect(dialogPlace()).toEqual(openers.account);
  const title = screen.getByRole("heading", { name: "주계좌", level: 2 });
  expect(document.activeElement).toBe(title);

  fireEvent.click(screen.getByRole("button", { name: "증권사 · 계좌로 돌아가기" }));
  expect(dialogPlace()).toEqual({ at: "menu", menu: "kiwoom" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "주계좌 키 교체 · 삭제" }));
});

test("Esc는 상세에서 그 메뉴로, 메뉴에서 닫기로 한 단계씩 올라간다", () => {
  open({ at: "detail", detail: { kind: "vault-sync" } });
  renderWithProviders(<SystemSettingsDialog />);
  const dialog = () => screen.getByRole("dialog", { name: "시스템 설정" });
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(dialogPlace()).toEqual({ at: "menu", menu: "kiwoom" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(dialogPlace()).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

const pressOutside = () => {
  const backdrop = document.querySelector<HTMLElement>(".ui-dialog-backdrop")!;
  fireEvent.pointerDown(backdrop, { button: 0 });
};

test("메뉴에서는 바깥을 누르면 닫히고 키를 다루는 상세에서는 닫히지 않는다", () => {
  open({ at: "detail", detail: { kind: "account-add" } });
  renderWithProviders(<SystemSettingsDialog />);
  pressOutside();
  expect(dialogPlace()).toEqual({ at: "detail", detail: { kind: "account-add" } });
  open({ at: "menu", menu: "general" });
  pressOutside();
  expect(dialogPlace()).toBeNull();
});

test("단축키를 녹화하는 중의 Esc는 녹화만 취소하고 자리를 옮기지 않는다", () => {
  open({ at: "detail", detail: { kind: "vault-sync" } });
  renderWithProviders(<SystemSettingsDialog />);
  act(() => useHotkeyRecording.getState().start("chart.next"));
  fireEvent.keyDown(screen.getByRole("dialog", { name: "시스템 설정" }), { key: "Escape" });
  expect(useHotkeyRecording.getState().actionId).toBeNull();
  expect(dialogPlace()).toEqual({ at: "detail", detail: { kind: "vault-sync" } });
});

test("닫기 단추는 상세에서도 바로 닫고, 왼쪽 메뉴를 누르면 그 메뉴로 간다", () => {
  open({ at: "detail", detail: { kind: "vault-sync" } });
  renderWithProviders(<SystemSettingsDialog />);
  fireEvent.click(screen.getByRole("tab", { name: "단축키" }));
  expect(dialogPlace()).toEqual({ at: "menu", menu: "hotkeys" });
  expect(screen.getByRole("tab", { name: "단축키" }).getAttribute("aria-selected")).toBe("true");
  open({ at: "detail", detail: { kind: "account-add" } });
  fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "닫기" })[0]!);
  expect(dialogPlace()).toBeNull();
});

test("상세 머리에는 이 메뉴 이름이 붙은 뒤로 단추가 있고 메뉴 화면에는 데스크톱에서 뒤로 단추가 없다", () => {
  open({ at: "menu", menu: "kiwoom" });
  renderWithProviders(<SystemSettingsDialog />);
  expect(screen.queryByRole("button", { name: /돌아가기|목록으로/ })).toBeNull();
  open({ at: "detail", detail: { kind: "vault-sync" } });
  expect(screen.getByRole("button", { name: "증권사 · 계좌로 돌아가기" })).toBeTruthy();
});

test("메뉴는 자주 바꾸는 순서로 놓이고 PC에서는 묶음 이름과 계정 머리가 없다", () => {
  open({ at: "home" });
  renderWithProviders(<SystemSettingsDialog />);
  expect(screen.getAllByRole("tab").map(menuLabel)).toEqual(["화면", "소리", "단축키", "증권사 · 계좌", "계정", "데이터", "정보"]);
  const nav = screen.getByRole("navigation", { name: "시스템 설정 메뉴" });
  expect(nav.querySelector(".sys-nav-label, .sys-nav-who")).toBeNull();
});

test("휴대폰은 목록에서 내용으로 들어가고 상세에서 한 단계씩 돌아온다", () => {
  layout.phone = true;
  open({ at: "home" });
  renderWithProviders(<SystemSettingsDialog />);
  expect(screen.getByRole("tab", { name: "화면" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "증권사 · 계좌" }));
  expect(screen.queryByRole("tab")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "증권사 · 계좌", level: 2 }));
  fireEvent.click(screen.getByRole("button", { name: "주계좌 키 교체 · 삭제" }));
  expect(screen.getByRole("heading", { name: "주계좌", level: 2 })).toBeTruthy();
  const dialog = screen.getByRole("dialog", { name: "시스템 설정" });
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(dialogPlace()).toEqual({ at: "menu", menu: "kiwoom" });
  fireEvent.keyDown(screen.getByRole("dialog", { name: "시스템 설정" }), { key: "Escape" });
  expect(dialogPlace()).toEqual({ at: "home" });
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "증권사 · 계좌" }));
  fireEvent.keyDown(screen.getByRole("dialog", { name: "시스템 설정" }), { key: "Escape" });
  expect(dialogPlace()).toBeNull();
});

test("키가 모두 없어지면 열려 있던 키 상세는 증권사 메뉴로 돌아온다", () => {
  open({ at: "detail", detail: { kind: "vault-sync" } });
  renderWithProviders(<SystemSettingsDialog />);
  expect(dialogPlace()).toEqual({ at: "detail", detail: { kind: "vault-sync" } });
  act(() => useKeyPresenceStore.getState().receiveKeys([]));
  expect(dialogPlace()).toEqual({ at: "menu", menu: "kiwoom" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("휴대폰 공용 설정에서는 단축키 메뉴와 화면 배율 안내를 숨긴다", () => {
  layout.phone = true;
  open({ at: "home" });
  renderWithProviders(<SystemSettingsDialog />);
  expect(screen.getAllByRole("tab").map(menuLabel)).toEqual([
    "화면",
    "증권사 · 계좌",
    "계정",
    "데이터",
    "정보",
  ]);
  expect(screen.queryByRole("tab", { name: "단축키" })).toBeNull();

  open({ at: "menu", menu: "general" });
  expect(screen.queryByRole("region", { name: "화면 배율" })).toBeNull();

  open({ at: "menu", menu: "hotkeys" });
  expect(screen.queryByRole("heading", { name: "단축키", level: 2 })).toBeNull();
});

test("휴대폰 로컬 설정에서는 단축키, 서버 데이터·정보 메뉴, 화면 배율, 서버 읽기 전용 설정을 숨긴다", () => {
  layout.phone = true;
  useServerModeStore.setState({ kind: "local" });
  useAccountStore.setState({ status: { state: "local_only" } });
  open({ at: "home" });
  renderWithProviders(<SystemSettingsDialog />);

  const tabLabels = screen.getAllByRole("tab").map(menuLabel);
  expect(tabLabels).not.toContain("단축키");
  expect(tabLabels).not.toContain("데이터 · 저장소");
  expect(tabLabels).not.toContain("정보");
  expect(tabLabels).toContain("증권사 · 계좌");
  expect(tabLabels).toContain("화면");

  open({ at: "menu", menu: "general" });
  expect(screen.queryByRole("region", { name: "화면 배율" })).toBeNull();
  expect(screen.queryByText(/서버 설정 · 읽기 전용/)).toBeNull();
});
