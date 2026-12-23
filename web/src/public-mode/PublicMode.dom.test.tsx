// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { KiwoomKeyList } from "../api/generated/KiwoomKeyList";
import { takeLoginFailure } from "../lib/loginFailure";
import { applyDensity, DEFAULT_DENSITY } from "../persist/density";
import { applyTheme, DEFAULT_THEME } from "../persist/theme";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { useAccountStore } from "../stores/account";
import { useKiwoomLinkStore } from "../stores/kiwoomLink";
import { useSelectionStore } from "../stores/selection";
import { useUiStore } from "../stores/ui";
import { resetDomAfterEach } from "../test/domSetup";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { getJson } from "../api/http";
import { PublicSetupWizard } from "./PublicSetupWizard";
import { PublicSystemSettings } from "./PublicSystemSettings";
import { KeyGate } from "../features/order/KeyGate";
import { useServerModeStore } from "../api/serverMode";
import { useWizardStore } from "../stores/setupWizardOpen";

const SESSION = { provider: "google" as const, createdAt: Math.floor(Date.now() / 1000) - 600 };

beforeEach(() => {
  localStorage.clear();
  applyTheme(DEFAULT_THEME);
  applyDensity(DEFAULT_DENSITY);
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useServerModeStore.setState({ kind: "public" });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useKiwoomLinkStore.setState({ status: null });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: SESSION.provider,
      accountId: "user-1",
      signedInAt: SESSION.createdAt,
      sync: { state: "running", lastSuccessAt: SESSION.createdAt, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
});

resetDomAfterEach();

test("로그인 실패 reason은 안내 문구를 만들고 URL 질의를 지운다", () => {
  const cases = [
    ["cancelled", "로그인을 취소했습니다"],
    ["idp_failed", "Google 또는 네이버가 로그인을 마치지 못했습니다"],
    ["account_limit", "가입 인원이 가득 찼습니다. 자리가 나면 다시 열립니다."],
    ["signup_paused", "지금은 새 가입을 잠시 받지 않습니다. 이미 가입한 계정은 그대로 로그인할 수 있습니다."],
    ["rate_limited", "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요."],
    ["blocked", "이 계정은 쓸 수 없습니다"],
  ] as const;
  for (const [reason, expected] of cases) {
    const taken = takeLoginFailure(new URL(`http://127.0.0.1:8080/?login=error&reason=${reason}`));
    expect(taken?.text).toContain(expected);
    expect(taken?.cleaned).toBe("/");
  }
});

test("키 안내 카드와 공개 시스템 설정은 키움 키 탭 없이 일반 탭으로 열리고 키움 API를 부르지 않는다", async () => {
  const api = stubFetch(({ pathname }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    if (pathname === "/api/system/kiwoom/keys") return { body: { keys: [], limit: 5, ipHalt: null, keyFileProblem: null } satisfies KiwoomKeyList };
    return { body: {} };
  });

  const { client } = renderWithProviders(
    <>
      <KeyGate />
      <PublicSystemSettings place={{ at: "home" }} />
    </>,
  );

  expect(screen.getByTestId("key-gate").textContent).toContain("주문하려면 증권사 키를 연결하세요");
  expect(screen.getByRole("button", { name: "키 연결하기" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "화면" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "단축키" }).getAttribute("aria-selected")).toBe("false");
  expect(screen.queryByRole("tab", { name: "증권사 · 계좌" })).toBeNull();
  expect(screen.getByRole("region", { name: "화면 색상" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "목록 밀도" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "화면 배율" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.calls.filter((c) => c.pathname.startsWith("/api/system/"))).toEqual([]);
  client.clear();
});

test("공개 시스템 설정 일반 탭에서 색상 모드·목록 밀도를 변경할 수 있다", () => {
  const api = stubFetch(({ pathname }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    return { body: {} };
  });

  const { client } = renderWithProviders(<PublicSystemSettings place={{ at: "home" }} />);

  const themeSection = screen.getByRole("region", { name: "화면 색상" });
  expect(document.documentElement.dataset.theme).toBe("dark");

  fireEvent.click(within(themeSection).getByRole("radio", { name: "화이트" }));
  expect(document.documentElement.dataset.theme).toBe("light");

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  const slider = within(densitySection).getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  fireEvent.change(slider, { target: { value: "1" } });
  expect(document.documentElement.dataset.density).toBe("nano");
  fireEvent.click(within(densitySection).getByRole("button", { name: "처음 값" }));
  expect(document.documentElement.dataset.density).toBe("compact");

  expect(api.calls.filter((c) => c.pathname.startsWith("/api/system/"))).toEqual([]);
  client.clear();
});

test("공개 계정 메뉴에서 로그아웃 POST 및 확인 입력 후 계정 삭제 DELETE 요청을 보낸다", async () => {
  const api = stubFetch(({ pathname }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    if (pathname === "/v1/session/logout") return { body: {} };
    if (pathname === "/v1/account") return { body: {} };
    return { body: {} };
  });

  const { client } = renderWithProviders(<PublicSystemSettings place={{ at: "menu", menu: "account" }} />);
  expect(screen.getByRole("region", { name: "내 정보" }).textContent).toContain("Google로 로그인");
  expect(screen.getByRole("link", { name: "이용약관" }).getAttribute("href")).toBe("/terms.html");
  expect(screen.getByRole("link", { name: "개인정보처리방침" }).getAttribute("href")).toBe("/privacy.html");

  fireEvent.click(screen.getByRole("button", { name: "계정 삭제…" }));
  const confirm = screen.getByRole("alertdialog", { name: "계정을 삭제할까요?" });
  expect(confirm.textContent).toContain("계정 서버에 있는 이 계정과 올려 둔 셋업을 지웁니다");
  expect(api.callsTo("DELETE", "/v1/account")).toHaveLength(0);
  const deleteButton = within(confirm).getByRole<HTMLButtonElement>("button", { name: "계정 삭제" });
  expect(deleteButton.disabled).toBe(true);

  fireEvent.change(confirm.querySelector("input")!, { target: { value: "계정 삭제" } });
  expect(deleteButton.disabled).toBe(false);
  fireEvent.click(deleteButton);
  await waitFor(() => expect(api.callsTo("DELETE", "/v1/account")).toHaveLength(1));
  expect(api.callsTo("DELETE", "/v1/account")[0]!.headers.get("content-type")).toContain("application/json");
  expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });

  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: SESSION.provider,
      accountId: "user-1",
      signedInAt: SESSION.createdAt,
      sync: { state: "running", lastSuccessAt: SESSION.createdAt, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "로그아웃" }));
  const logoutConfirm = screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  expect(api.callsTo("POST", "/v1/session/logout")).toHaveLength(0);
  fireEvent.click(within(logoutConfirm).getByRole("button", { name: "로그아웃" }));
  await waitFor(() => expect(api.callsTo("POST", "/v1/session/logout")).toHaveLength(1));
  expect(api.callsTo("POST", "/v1/session/logout")[0]!.headers.get("content-type")).toContain("application/json");
  expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });
  client.clear();
});

test("로그아웃·계정 삭제 확인창을 열고 닫아도 뒤의 두 단추는 같은 자리에 그대로 있다", () => {
  stubFetch(() => ({ body: {} }));
  const { client } = renderWithProviders(<PublicSystemSettings place={{ at: "menu", menu: "account" }} />);
  const logout = screen.getByRole("button", { name: "로그아웃" });
  const remove = screen.getByRole("button", { name: "계정 삭제…" });

  fireEvent.click(logout);
  expect(screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" })).toBeTruthy();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(logout.isConnected && remove.isConnected).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("button", { name: "로그아웃" })).toBe(logout);
  expect(document.activeElement).toBe(logout);

  fireEvent.click(remove);
  expect(screen.getByRole("alertdialog", { name: "계정을 삭제할까요?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("button", { name: "계정 삭제…" })).toBe(remove);
  expect(document.activeElement).toBe(remove);
  client.clear();
});

test("공개 모드에서 401 signed_out 응답은 세션을 로그아웃 상태로 바꾸고 429 retryAt 전 재요청은 막는다", async () => {
  const futureRetryAt = Math.floor(Date.now() / 1000) + 30;
  let attempts = 0;
  const api = stubFetch(({ pathname }) => {
    if (pathname === "/api/rankings") {
      attempts++;
      return {
        status: 429,
        body: { error: { code: "kiwoom_unavailable", message: "잠시 뒤 다시 시도하세요", reason: "rate_limited", retryAt: futureRetryAt, manualActionRequired: false } },
      };
    }
    if (pathname === "/api/rankings-signed-out") {
      return { status: 401, body: { error: { code: "signed_out", message: "로그아웃됨", reason: null, retryAt: null, manualActionRequired: false } } };
    }
    return { body: {} };
  });

  await expect(getJson("/api/rankings?hold=public-mode-test")).rejects.toMatchObject({ retryAt: futureRetryAt });
  await expect(getJson("/api/rankings?hold=public-mode-test")).rejects.toMatchObject({ retryAt: futureRetryAt });
  expect(attempts).toBe(1);

  await expect(getJson("/api/rankings-signed-out")).rejects.toMatchObject({ code: "signed_out" });
  expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });
  expect(api.callsTo("GET", "/api/rankings-signed-out")).toHaveLength(1);
});

test("PublicSetupWizard는 금고 메타가 없으면 안내만 보이고, 금고·직결 메타가 있으면 4단계 마법사와 직결 경로를 표시한다", async () => {
  sessionStorage.clear();
  useWizardStore.getState().show();
  const { client, unmount } = renderWithProviders(<PublicSetupWizard />);
  expect(screen.getByText(/지금은 연결 단계가 없습니다/)).toBeTruthy();
  unmount();

  const vaultMeta = document.createElement("meta");
  vaultMeta.name = "tikk-vault";
  vaultMeta.content = "https://vault.tikk.test/vault.html";
  const directMeta = document.createElement("meta");
  directMeta.name = "tikk-direct";
  directMeta.content = "on";
  document.head.append(vaultMeta, directMeta);

  try {
    stubFetch(() => ({ body: {} }));

    const rendered = renderWithProviders(<PublicSetupWizard />);
    expect(screen.getByRole("list", { name: "설정 단계" }).querySelectorAll("li")).toHaveLength(4);
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("내 브라우저")).toBeTruthy();
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(false);
    rendered.client.clear();
  } finally {
    vaultMeta.remove();
    directMeta.remove();
  }
  client.clear();
});
