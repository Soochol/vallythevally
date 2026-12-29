// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { type PresenceKey, useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { AccountMenuButton } from "./AccountMenuButton";
import "./MePopover";

const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "naver",
  accountId: "0123456789abcdef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const KEY: PresenceKey = { id: "k", broker: "kiwoom", alias: "내 키", view: { type: "ready" }, owner: "owned", ownerDetail: null, account: null, disabled: false };
const INITIAL = useKeyPresenceStore.getState();

const meta = (name: string, content: string) => {
  const element = document.createElement("meta");
  element.name = name;
  element.content = content;
  document.head.append(element);
};

beforeEach(() => {
  installDomShims();
  meta("tikk-direct", "on");
  meta("tikk-vault", "https://vault.example.test/vault.html");
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: SIGNED_IN });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

afterEach(() => {
  document.head.innerHTML = "";
  useKeyPresenceStore.setState(INITIAL, true);
});

resetDomAfterEach();

const card = () => within(screen.getByRole("dialog", { name: "알림과 계정" }));
const present = (state: Record<string, unknown>) => act(() => useKeyPresenceStore.setState(state));
const open = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AccountMenuButton />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId("account-menu-button"));
  await screen.findByRole("dialog", { name: "알림과 계정" });
};

test("금고 답을 받기 전에는 확인 중이다", async () => {
  await open();
  expect(card().getByText("시세 연결 확인 중")).toBeTruthy();
});

test("금고에 키가 없으면 키 등록 시작을 안내한다", async () => {
  await open();
  present({ vault: { type: "keys", count: 0 } });
  expect(card().getByText("시세 연결 키 없음")).toBeTruthy();
  expect(card().getByRole("button", { name: "키 등록 시작" })).toBeTruthy();
});

test("직결 키가 토큰을 받았으면 연결됨이다", async () => {
  await open();
  present({ vault: { type: "keys", count: 1 }, engine: "ready", keys: [KEY] });
  expect(card().getByText("시세 연결됨")).toBeTruthy();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).not.toContain("시세 연결");
});

test("토큰을 받는 중이면 연결 중이고 단추 이름에도 알린다", async () => {
  await open();
  present({ vault: { type: "keys", count: 1 }, engine: "starting" });
  expect(card().getByText("시세 연결 중")).toBeTruthy();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toContain("시세 연결 중");
});

test("이 PC의 IP가 거절되면 IP 등록 안내 하나만 보이고 같은 문제를 연결 오류로 되풀이하지 않는다", async () => {
  await open();
  present({ vault: { type: "keys", count: 1 }, engine: "ready", pool: { type: "ip_registration_needed", sinceMs: 1 }, keys: [KEY] });
  expect(card().getByRole("region", { name: "IP 등록 필요" })).toBeTruthy();
  expect(card().queryByRole("region", { name: "시세 연결" })).toBeNull();
  expect(screen.getByTestId("account-menu-button").textContent).toContain("IP 등록 필요");
});

test("엔진을 시작하지 못하면 오류와 고치기를 보이고 고치기가 증권사 · 계좌 설정 탭을 연다", async () => {
  useSelectionStore.setState({ dialog: null });
  await open();
  present({ vault: { type: "keys", count: 1 }, engine: "unavailable" });
  expect(card().getByText("시세 연결 오류")).toBeTruthy();
  const fixButton = card().getByRole("button", { name: "고치기" });
  expect(fixButton).toBeTruthy();
  expect(screen.getByRole("region", { name: "시세 연결" }).textContent).not.toMatch(/키움|한투|점검/);
  fireEvent.click(fixButton);
  expect(useSelectionStore.getState().dialog).toEqual({
    kind: "system-settings",
    place: { at: "menu", menu: "kiwoom" },
  });
});

test("금고가 답하지 않으면 확인 중에 머무르지 않는다", async () => {
  await open();
  present({ vault: { type: "silent" } });
  expect(card().getByText("시세 연결 오류")).toBeTruthy();
});

test("모든 키를 쓰지 않으면 연결 안 함이다", async () => {
  await open();
  present({ vault: { type: "keys", count: 1 }, engine: "ready", keys: [{ ...KEY, disabled: true, view: { type: "disabled" } }] });
  expect(card().getByText("시세 연결 안 함")).toBeTruthy();
});

test("직결이 아닌 공개 화면은 불러오는 중에 머무르지 않는다", async () => {
  document.head.innerHTML = "";
  await open();
  expect(card().getByText("시세 연결 안 함")).toBeTruthy();
});
