// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { KiwoomKeyList } from "../api/generated/KiwoomKeyList";
import { takeLoginFailure } from "../features/account/loginFailure";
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
import { KeyGate } from "./KeyGate";
import { useServerModeStore } from "./serverMode";
import { useWizardStore } from "../features/setup-wizard/wizardOpen";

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
      <PublicSystemSettings menu={null} />
    </>,
  );

  expect(screen.getByTestId("key-gate").textContent).toContain("주문하려면 증권사 키를 연결하세요");
  expect(screen.getByRole("button", { name: "키 연결하기" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "일반" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "단축키" }).getAttribute("aria-selected")).toBe("false");
  expect(screen.queryByRole("tab", { name: "증권사 · 계좌" })).toBeNull();
  expect(screen.getByRole("region", { name: "화면 스타일과 색상" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "목록 밀도" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "화면 배율" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.calls.filter((c) => c.pathname.startsWith("/api/system/"))).toEqual([]);
  client.clear();
});

test("공개 시스템 설정 일반 탭에서 스타일·색상 모드·목록 밀도를 변경할 수 있다", () => {
  const api = stubFetch(({ pathname }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    return { body: {} };
  });

  const { client } = renderWithProviders(<PublicSystemSettings menu={null} />);

  const themeSection = screen.getByRole("region", { name: "화면 스타일과 색상" });
  fireEvent.click(within(themeSection).getByRole("radio", { name: "소프트 카드" }));
  expect(document.documentElement.dataset.style).toBe("bento");
  expect(document.documentElement.dataset.theme).toBe("dark");

  fireEvent.click(within(themeSection).getByRole("radio", { name: "화이트" }));
  expect(document.documentElement.dataset.style).toBe("bento");
  expect(document.documentElement.dataset.theme).toBe("light");

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  const slider = within(densitySection).getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  fireEvent.change(slider, { target: { value: "1" } });
  expect(document.documentElement.dataset.density).toBe("micro");
  fireEvent.click(within(densitySection).getByRole("button", { name: "기본값" }));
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

  const { client } = renderWithProviders(<PublicSystemSettings menu="account" />);
  expect(screen.getByText("Google")).toBeTruthy();
  expect(screen.getByRole("link", { name: "이용약관" }).getAttribute("href")).toBe("/terms.html");
  expect(screen.getByRole("link", { name: "개인정보처리방침" }).getAttribute("href")).toBe("/privacy.html");

  fireEvent.click(screen.getByRole("button", { name: "계정 삭제" }));
  const confirm = screen.getByRole("region", { name: "계정 삭제" });
  expect(confirm.textContent).toContain("계정 서버에 있는 이 계정과 올려 둔 셋업을 지웁니다");
  expect(api.callsTo("DELETE", "/v1/account")).toHaveLength(0);

  fireEvent.change(confirm.querySelector("input")!, { target: { value: "계정 삭제" } });
  fireEvent.click(screen.getByRole("button", { name: "계정 삭제 실행" }));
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
  await waitFor(() => expect(api.callsTo("POST", "/v1/session/logout")).toHaveLength(1));
  expect(api.callsTo("POST", "/v1/session/logout")[0]!.headers.get("content-type")).toContain("application/json");
  expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });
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

test("PublicSetupWizard는 금고 메타가 없으면 안내만 보이고, 금고 메타가 있으면 4단계 마법사와 출구 IP를 표시한다", async () => {
  sessionStorage.clear();
  useWizardStore.getState().show();
  const { client, unmount } = renderWithProviders(<PublicSetupWizard />);
  expect(screen.getByText(/지금은 연결 단계가 없습니다/)).toBeTruthy();
  unmount();

  const vaultMeta = document.createElement("meta");
  vaultMeta.name = "tikk-vault";
  vaultMeta.content = "https://vault.tikk.test/vault.html";
  const gwMeta = document.createElement("meta");
  gwMeta.name = "tikk-gw";
  gwMeta.content = "wss://gw.tikk.test/v1/gateway";
  document.head.append(vaultMeta, gwMeta);

  try {
    stubFetch(({ pathname }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24", "203.0.113.25"], assignment: "register_all" } };
      return { body: {} };
    });

    const rendered = renderWithProviders(<PublicSetupWizard />);
    expect(screen.getByRole("list", { name: "설정 단계" }).querySelectorAll("li")).toHaveLength(4);
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("203.0.113.24")).toBeTruthy();
    expect(screen.getByText("203.0.113.25")).toBeTruthy();
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(false);
    rendered.client.clear();
  } finally {
    vaultMeta.remove();
    gwMeta.remove();
  }
  client.clear();
});
