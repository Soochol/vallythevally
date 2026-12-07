// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import { readWizardProgress, writeWizardProgress } from "../features/key-wizard/flow";
import { useWizardOpening, useWizardStore } from "../features/setup-wizard/wizardOpen";
import * as ticketModule from "../feed/ticket";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { installDirectControls } from "../feed/direct/controls";
import { useSelectionStore } from "../stores/selection";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import type { VaultReply } from "../vault/protocol";
import { SyncResetDialog } from "../vault-client/SyncResetDialog";
import { PublicSetupWizard } from "./PublicSetupWizard";
import { PublicSystemSettings } from "./PublicSystemSettings";
import { useServerModeStore } from "./serverMode";

const VAULT_ORIGIN = "https://vault.tikk.test";

const SAMPLE_BLOB = (version: number): VaultBlob => ({
  format: 1,
  version,
  kdf: { kind: "pbkdf2_sha256", iterations: 600_000 },
  salt: "c2FsdA",
  iv: "aXY",
  ciphertext: "Y2lwaGVy",
});

const SAMPLE_VIEW = (version: number): VaultBlobView => ({
  blob: SAMPLE_BLOB(version),
  updatedAtMs: 1_762_650_000_000,
});

function installVaultMetas() {
  const vaultMeta = document.createElement("meta");
  vaultMeta.name = "tikk-vault";
  vaultMeta.content = `${VAULT_ORIGIN}/vault.html`;
  const gwMeta = document.createElement("meta");
  gwMeta.name = "tikk-gw";
  gwMeta.content = "wss://gw.tikk.test/v1/gateway";
  document.head.append(vaultMeta, gwMeta);
  return () => {
    vaultMeta.remove();
    gwMeta.remove();
  };
}

function attachFakeVault(iframe: HTMLIFrameElement) {
  const sent: Array<{ type: string; id: number; [key: string]: unknown }> = [];
  const fakeWindow = {
    postMessage(message: unknown) {
      sent.push(message as { type: string; id: number });
    },
  };
  Object.defineProperty(iframe, "contentWindow", { configurable: true, value: fakeWindow });
  const deliver = (reply: VaultReply) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: VAULT_ORIGIN, source: fakeWindow as unknown as Window, data: reply }));
    });
  };
  return { sent, deliver };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.spyOn(ticketModule, "browserDeviceSigner").mockReturnValue({
    publicKey: async () => new Uint8Array(65).fill(1),
    sign: async () => new Uint8Array(64).fill(2),
  });
  useServerModeStore.setState({ kind: "public" });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useWizardStore.getState().show();
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "user-pub-1",
      signedInAt: 1_762_650_000,
      sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("key_rejected 뒤 키를 다시 저장하면 4단계에서 주문 서버에 연결 버튼이 복구되고, gateway_key_untrusted는 2번째 단계를 fail로 표시한다", async () => {
  const cleanupMetas = installVaultMetas();
  try {
    stubFetch(({ pathname }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
      if (pathname === "/v1/tickets") return { body: { ticket: "synth-gw-ticket", expiresAt: 1_900_000_000 } };
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("203.0.113.24")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    vault.deliver({ type: "changed", reason: "key_saved", status: { keys: 1, brokers: [], connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    fireEvent.click(screen.getByRole("button", { name: "주문 서버에 연결" }));
    await waitFor(() => expect(vault.sent.some((m) => m.type === "connect")).toBe(true));
    const firstConnect = vault.sent.filter((m) => m.type === "connect").at(-1)!;
    vault.deliver({ type: "failed", id: firstConnect.id, code: "key_rejected", status: { keys: 1, brokers: [], connected: false } });

    expect(await screen.findByRole("heading", { name: "증권사가 앱키·시크릿을 받지 않았습니다" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "키 다시 넣기" }));

    vault.deliver({ type: "changed", reason: "key_saved", status: { keys: 1, brokers: [], connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    const reconnect = screen.getByRole("button", { name: "주문 서버에 연결" });
    expect(reconnect).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "증권사가 앱키·시크릿을 받지 않았습니다" })).toBeNull();

    fireEvent.click(reconnect);
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "connect")).toHaveLength(2));
    const secondConnect = vault.sent.filter((m) => m.type === "connect").at(-1)!;
    vault.deliver({ type: "failed", id: secondConnect.id, code: "gateway_key_untrusted", status: { keys: 1, brokers: [], connected: false } });

    expect(await screen.findByRole("heading", { name: "지금 연결할 수 없습니다" })).toBeTruthy();
    const stages = screen.getByRole("list", { name: "연결 단계" }).querySelectorAll("li");
    expect(stages[1]!.getAttribute("data-stage-state")).toBe("fail");
    expect(stages[3]!.getAttribute("data-stage-state")).toBe("idle");

    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("동기화 PUT 409 충돌 시 거짓 성공을 띄우지 않고 재업로드를 허용하며, 대기 중 로컬 전환 시 프롬프트를 취소해 syncBusy를 푼다", async () => {
  const cleanupMetas = installVaultMetas();
  try {
    let putCount = 0;
    stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 404, body: { code: "not_found" } };
      if (pathname === "/v1/vault-blob" && method === "PUT") {
        putCount += 1;
        if (putCount === 1) return { status: 409, body: { code: "version_conflict", latest: SAMPLE_VIEW(3) } };
        return { status: 200, body: SAMPLE_VIEW(4) };
      }
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 1, brokers: [], connected: false } });

    expect(await screen.findByRole("group", { name: "키 보관 방식" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /기기 간 암호화 동기화/ }));
    fireEvent.click(screen.getByLabelText("이해했습니다"));

    const uploadBtn = screen.getByRole("button", { name: "금고에서 비밀번호 정하고 올리기" }) as HTMLButtonElement;
    fireEvent.click(uploadBtn);
    await waitFor(() => expect(vault.sent.some((m) => m.type === "view" && m.view === "sync")).toBe(true));
    vault.deliver({ type: "result", id: vault.sent.at(-1)!.id, status: { keys: 1, brokers: [], connected: false } });
    await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_seal")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: /이 브라우저에만 보관/ }));
    expect(vault.sent.some((m) => m.type === "view" && m.view === "keys")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /기기 간 암호화 동기화/ }));
    expect((screen.getByRole("button", { name: "금고에서 비밀번호 정하고 올리기" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "금고에서 비밀번호 정하고 올리기" }));
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "view" && m.view === "sync")).toHaveLength(2));
    vault.deliver({ type: "result", id: vault.sent.at(-1)!.id, status: { keys: 1, brokers: [], connected: false } });
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "sync_seal")).toHaveLength(2));
    vault.deliver({ type: "sync_sealed", id: vault.sent.at(-1)!.id, blob: SAMPLE_BLOB(1), status: { keys: 1, brokers: [], connected: false } });

    expect(await screen.findByText(/다른 기기가 먼저 올렸습니다/)).toBeTruthy();
    expect(screen.queryByText(/암호화 묶음 3판을 올렸습니다/)).toBeNull();
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "금고에서 비밀번호 정하고 올리기" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "금고에서 비밀번호 정하고 올리기" }));
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "view" && m.view === "sync")).toHaveLength(3));
    vault.deliver({ type: "result", id: vault.sent.at(-1)!.id, status: { keys: 1, brokers: [], connected: false } });
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "sync_seal")).toHaveLength(3));
    expect(vault.sent.at(-1)!.version).toBe(4);
    vault.deliver({ type: "sync_sealed", id: vault.sent.at(-1)!.id, blob: SAMPLE_BLOB(4), status: { keys: 1, brokers: [], connected: false } });

    expect(await screen.findByText(/암호화 묶음 4판을 올렸습니다/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "다음" }) as HTMLButtonElement).disabled).toBe(false);
    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("비밀번호 오입력·취소 시 GET /v1/vault-blob을 재요청하지 않으며, 초기화 409 재시도는 최신 버전을 쓰고 오류를 모달 안에 표시한다", async () => {
  const cleanupMetas = installVaultMetas();
  try {
    const deleteVersions: number[] = [];
    let deleteAttempt = 0;
    const api = stubFetch(({ pathname, method, rawBody }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW(2) };
      if (pathname === "/v1/vault-blob" && method === "DELETE") {
        deleteVersions.push((JSON.parse(rawBody ?? "{}") as { readVersion: number }).readVersion);
        deleteAttempt += 1;
        if (deleteAttempt <= 2) return { status: 409, body: { code: "version_conflict", latest: SAMPLE_VIEW(5) } };
        return { status: 204, body: "" };
      }
      if (pathname === "/v1/accumulate/lease" && method === "DELETE") return { status: 204, body: "" };
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("203.0.113.24")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByText("동기화한 금고가 있습니다")).toBeTruthy();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "비밀번호로 되살리기" }));
    await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_open")).toBe(true));
    vault.deliver({ type: "failed", id: vault.sent.at(-1)!.id, code: "wrong_password", status: { keys: 0, brokers: [], connected: false } });

    expect(await screen.findByText(/동기화 비밀번호가 맞지 않습니다/)).toBeTruthy();
    expect(screen.getByText("동기화한 금고가 있습니다")).toBeTruthy();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "비밀번호로 되살리기" }));
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "sync_open")).toHaveLength(2));
    vault.deliver({ type: "failed", id: vault.sent.at(-1)!.id, code: "reset_requested", status: { keys: 0, brokers: [], connected: false } });

    const resetModal = await screen.findByRole("alertdialog", { name: "서버 저장을 초기화합니다" });
    fireEvent.click(screen.getByRole("button", { name: "서버 저장 초기화" }));
    await waitFor(() => expect(resetModal.textContent).toContain("다른 기기가 막 올려서 지우지 못했습니다"));
    expect(deleteVersions).toEqual([2, 5]);

    fireEvent.click(screen.getByRole("button", { name: "서버 저장 초기화" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(deleteVersions).toEqual([2, 5, 5]);

    vault.deliver({ type: "changed", reason: "key_removed", status: { keys: 0, brokers: [], connected: false } });
    await waitFor(() => expect(api.callsTo("DELETE", "/v1/accumulate/lease")).toHaveLength(1));
    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("되살리기 성공 뒤 3단계로 돌아가면 동기화 선택이 유지되고, 완료 시 계정 진행 기록을 지운다", async () => {
  const cleanupMetas = installVaultMetas();
  try {
    stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW(2) };
      if (pathname === "/v1/tickets") return { body: { ticket: "synth-gw-ticket", expiresAt: 1_900_000_000 } };
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("203.0.113.24")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByText("동기화한 금고가 있습니다")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "비밀번호로 되살리기" }));
    await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_open")).toBe(true));
    vault.deliver({ type: "result", id: vault.sent.at(-1)!.id, status: { keys: 1, brokers: [], connected: false } });

    expect(await screen.findByRole("button", { name: "주문 서버에 연결" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(screen.getByRole("button", { name: /기기 간 암호화 동기화/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    fireEvent.click(screen.getByRole("button", { name: "주문 서버에 연결" }));
    await waitFor(() => expect(vault.sent.some((m) => m.type === "connect")).toBe(true));
    vault.deliver({ type: "result", id: vault.sent.at(-1)!.id, status: { keys: 1, brokers: ["kiwoom"], connected: true } });

    fireEvent.click(await screen.findByRole("button", { name: "완료" }));
    expect(readWizardProgress("user-pub-1")).toEqual({ broker: null, ipConfirmedAt: null, storageChosen: null });
    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("SyncResetDialog에서 Escape를 누르면 부모 PublicSystemSettings가 아니라 SyncResetDialog만 닫힌다", () => {
  stubFetch(() => ({ body: {} }));
  useSelectionStore.setState({ dialog: { kind: "system-settings", menu: "account" } });
  function Host() {
    const [resetOpen, setResetOpen] = useState(true);
    return (
      <>
        <PublicSystemSettings menu="account" />
        <SyncResetDialog open={resetOpen} busy={false} error="오류 테스트" onCancel={() => setResetOpen(false)} onConfirm={() => {}} />
      </>
    );
  }
  const { client } = renderWithProviders(<Host />);

  const resetDialog = screen.getByRole("alertdialog", { name: "서버 저장을 초기화합니다" });
  expect(resetDialog.textContent).toContain("오류 테스트");
  fireEvent.keyDown(resetDialog, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", menu: "account" });
  expect(screen.getByRole("dialog", { name: "시스템 설정" })).toBeTruthy();
  client.clear();
});

test("useWizardOpening은 공개 모드에서 로그인 표식을 지우기만 하고 열지 않으며, 로컬 모드에서는 연다", () => {
  const signedIn = useAccountStore.getState().status;
  function Probe() {
    useWizardOpening(signedIn);
    return null;
  }

  useWizardStore.getState().hide();
  sessionStorage.setItem("vv.login-started", "1");
  useServerModeStore.setState({ kind: "public" });
  const pub = renderWithProviders(<Probe />);
  expect(useWizardStore.getState().open).toBe(false);
  expect(sessionStorage.getItem("vv.login-started")).toBeNull();
  pub.unmount();
  pub.client.clear();

  useWizardStore.getState().hide();
  sessionStorage.setItem("vv.login-started", "1");
  useServerModeStore.setState({ kind: "local" });
  const local = renderWithProviders(<Probe />);
  expect(useWizardStore.getState().open).toBe(true);
  expect(sessionStorage.getItem("vv.login-started")).toBeNull();
  local.unmount();
  local.client.clear();
});

test("직결 meta가 켜져 있으면 키움 준비 단계에서 게이트웨이 출구 IP를 묻지 않고 이 PC IP 칸만 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  try {
    const api = stubFetch(({ pathname }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    expect(screen.queryByText("203.0.113.24")).toBeNull();
    expect(screen.queryByRole("button", { name: "IP 다시 불러오기" })).toBeNull();
    expect(document.body.textContent).not.toContain("게이트웨이 출구");
    expect(api.callsTo("GET", "/v1/gateway-egress")).toHaveLength(0);
    client.clear();
  } finally {
    direct.remove();
    cleanupMetas();
  }
});

test("직결 모드 마법사는 gw 입장권과 connect 명령을 보내지 않고 엔진 사건과 키 주인 상태로 결과를 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  const reconnect = vi.fn();
  const takeover = vi.fn();
  const retry = vi.fn();
  installDirectControls({ reconnect, takeover, retry, keepOff: vi.fn(), resume: vi.fn(), checkIp: async () => null });
  const keyId = "B".repeat(43);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    const api = stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    vault.deliver({ type: "changed", reason: "key_saved", status: { keys: 1, brokers: ["kiwoom"], connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(screen.queryByRole("button", { name: "주문 서버에 연결" })).toBeNull();
    expect(document.body.textContent).not.toContain("게이트웨이");

    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌", disabled: false }]);
      useKeyPresenceStore.getState().setOwner(keyId, "elsewhere", { place: "app", sinceMs: Date.now() });
    });
    expect(await screen.findByRole("heading", { name: "이 키를 다른 곳에서 쓰고 있습니다" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이 기기로 가져오기" }));
    expect(takeover).toHaveBeenCalledWith(keyId);

    act(() => {
      useKeyPresenceStore.getState().setOwner(keyId, "owned");
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
      useKeyPresenceStore.getState().receiveEvent({ type: "key_account", key: keyId, account: "5000000100" });
    });
    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("게이트웨이");
    expect(vault.sent.filter((m) => m.type === "connect")).toEqual([]);
    expect(api.callsTo("POST", "/v1/tickets")).toHaveLength(0);
    expect(api.callsTo("GET", "/v1/gateway-egress")).toHaveLength(0);
    client.clear();
  } finally {
    installDirectControls(null);
    useKeyPresenceStore.getState().setEngine("off");
    direct.remove();
    cleanupMetas();
  }
});

test("직결 모드에서 한투를 고르면 준비 단계에 게이트웨이 문구·출구 IP 요청이 없고 이 PC IP 칸만 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  try {
    const api = stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
    fireEvent.click(await screen.findByRole("button", { name: /^한국투자증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("게이트웨이");
    expect(screen.queryByRole("button", { name: "IP 다시 불러오기" })).toBeNull();
    expect(api.callsTo("GET", "/v1/gateway-egress")).toHaveLength(0);
    client.clear();
  } finally {
    direct.remove();
    cleanupMetas();
  }
});

test("직결 모드에서 저장된 한투 키로 마법사를 다시 열면 증권사를 키에서 따라 완료 단추가 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 1, brokers: [], connected: false } });
    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([], [{ broker: "kis", brokerAccount: null, alias: "한투" }]);
    });
    if (screen.queryByRole("button", { name: "완료" }) === null) fireEvent.click(await screen.findByRole("button", { name: "다음" }));
    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("게이트웨이");
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    direct.remove();
    cleanupMetas();
  }
});

function installDirectMeta() {
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  return () => direct.remove();
}

function stubRestorableVault() {
  stubFetch(({ pathname, method }) => {
    if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
    if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW(2) };
    if (pathname === "/v1/tickets") return { body: { ticket: "synth-gw-ticket", expiresAt: 1_900_000_000 } };
    return { body: {} };
  });
}

async function chooseKiwoomThenRestore(vault: ReturnType<typeof attachFakeVault>) {
  vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
  fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.click(await screen.findByLabelText("포털에 이 IP를 등록했습니다"));
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.click(await screen.findByRole("button", { name: "비밀번호로 되살리기" }));
  await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_open")).toBe(true));
  vault.deliver({ type: "result", id: vault.sent.findLast((m) => m.type === "sync_open")!.id, status: { keys: 1, brokers: [], connected: false } });
}

async function connectToGateway(vault: ReturnType<typeof attachFakeVault>) {
  fireEvent.click(await screen.findByRole("button", { name: "주문 서버에 연결" }));
  await waitFor(() => expect(vault.sent.some((m) => m.type === "connect")).toBe(true));
  vault.deliver({ type: "result", id: vault.sent.findLast((m) => m.type === "connect")!.id, status: { keys: 1, brokers: ["kis"], connected: true } });
}

function receiveKisAppOnlyKey() {
  act(() => {
    useKeyPresenceStore.getState().setEngine("ready");
    useKeyPresenceStore.getState().receiveKeys([], [{ broker: "kis", brokerAccount: null, alias: "한투" }]);
  });
}

test("키움을 고른 뒤 동기화 금고를 되살리면 연결 전에는 증권사를 모르고, 연결 응답의 증권사를 따른다", async () => {
  const cleanupMetas = installVaultMetas();
  try {
    stubRestorableVault();
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    await chooseKiwoomThenRestore(vault);

    expect(await screen.findByText("증권사에 연결해 계좌를 확인합니다")).toBeTruthy();
    expect(readWizardProgress("user-pub-1").broker).toBeNull();
    await connectToGateway(vault);

    expect(await screen.findByText("한국투자에 연결했습니다")).toBeTruthy();
    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("저장된 진행의 증권사와 금고의 키가 다르면 연결 완료 제목은 연결 응답의 증권사를 따른다", async () => {
  const cleanupMetas = installVaultMetas();
  writeWizardProgress("user-pub-1", { broker: "kiwoom", ipConfirmedAt: 1, storageChosen: "local" });
  try {
    stubRestorableVault();
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 1, brokers: [], connected: false } });
    await connectToGateway(vault);

    expect(await screen.findByText("한국투자에 연결했습니다")).toBeTruthy();
    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("직결 모드에서 키움을 고른 뒤 한투만 든 동기화 금고를 되살리면 한투로 완료까지 간다", async () => {
  const cleanupMetas = installVaultMetas();
  const cleanupDirect = installDirectMeta();
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubRestorableVault();
    const { client } = renderWithProviders(<PublicSetupWizard />);
    await chooseKiwoomThenRestore(attachFakeVault(document.querySelector("iframe")!));
    receiveKisAppOnlyKey();

    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(screen.getByText("한국투자에 연결했습니다")).toBeTruthy();
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupDirect();
    cleanupMetas();
  }
});

test.each([null, "kiwoom" as const])("직결 모드에서 한투 키만 있으면 저장된 진행의 증권사가 %s여도 재진입이 한투로 완료된다", async (stored) => {
  const cleanupMetas = installVaultMetas();
  const cleanupDirect = installDirectMeta();
  writeWizardProgress("user-pub-1", { broker: stored, ipConfirmedAt: 1, storageChosen: "sync" });
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubRestorableVault();
    const { client } = renderWithProviders(<PublicSetupWizard />);
    attachFakeVault(document.querySelector("iframe")!).deliver({ type: "ready", status: { keys: 1, brokers: [], connected: false } });
    receiveKisAppOnlyKey();

    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(screen.getByText("한국투자에 연결했습니다")).toBeTruthy();
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupDirect();
    cleanupMetas();
  }
});
