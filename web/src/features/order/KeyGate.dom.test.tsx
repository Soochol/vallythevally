// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { VaultBlobView } from "../../api/generated/contract/VaultBlobView";
import { useKiwoomKeys } from "../../session/system";
import { writeWizardProgress } from "../../vault-client/keyFlow";
import { useWizardStore } from "../../stores/setupWizardOpen";
import * as ticketModule from "../../feed/ticket";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { connectEngineAccount, disconnectEngine, installDirectMeta, setEngineKeyView } from "../../test/directKeys";
import { resetDomAfterEach } from "../../test/domSetup";
import { KeyGate, keyGateActionState, useOrderKeyMissing } from "./KeyGate";
import { useServerModeStore } from "../../api/serverMode";

const ACCOUNT_ID = "user-gate-1";

const SAMPLE_VIEW: VaultBlobView = {
  blob: {
    format: 1,
    version: 2,
    kdf: { kind: "pbkdf2_sha256", iterations: 600_000 },
    salt: "c2FsdA",
    iv: "aXY",
    ciphertext: "Y2lwaGVy",
  },
  updatedAtMs: 1_762_650_000_000,
};

function installVaultMeta() {
  const meta = document.createElement("meta");
  meta.name = "tikk-vault";
  meta.content = "https://vault.tikk.test/vault.html";
  document.head.append(meta);
  return () => meta.remove();
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  useServerModeStore.setState({ kind: "public" });
  useWizardStore.getState().hide();
  useSelectionStore.getState().closeDialog();
  vi.spyOn(ticketModule, "browserDeviceSigner").mockReturnValue({
    publicKey: async () => new Uint8Array(65).fill(1),
    sign: async () => new Uint8Array(64).fill(2),
  });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: ACCOUNT_ID,
      signedInAt: 1_762_650_000,
      sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("keyGateActionState는 진행과 원격 금고에 따라 상태를 결정한다", () => {
  expect(keyGateActionState({ ipConfirmedAt: null }, false)).toBe("connect");
  expect(keyGateActionState({ ipConfirmedAt: 100 }, false)).toBe("resume");
  expect(keyGateActionState({ ipConfirmedAt: 100 }, true)).toBe("restore");
});

test("useKiwoomKeys는 공개 모드에서 /api/system/kiwoom/keys를 호출하지 않는다", () => {
  const api = stubFetch(() => ({ body: { keys: [], limit: 5, keyFileProblem: null } }));
  function Probe() {
    const keys = useKiwoomKeys(5000);
    return <span data-testid="keys-status">{keys.fetchStatus}</span>;
  }
  const { client } = renderWithProviders(<Probe />);
  expect(screen.getByTestId("keys-status").textContent).toBe("idle");
  expect(api.callsTo("GET", "/api/system/kiwoom/keys")).toHaveLength(0);
  client.clear();
});

test("연결 전에는 안내와 키 연결하기 단추가 보이고 누르면 마법사 대신 시스템 설정의 증권사 · 계좌가 열린다", () => {
  const cleanupMeta = installVaultMeta();
  const cleanupDirect = installDirectMeta();
  stubFetch(() => ({ status: 404, body: { code: "not_found" } }));
  const { client } = renderWithProviders(<KeyGate />);
  const gate = screen.getByTestId("key-gate");
  expect(gate.textContent).toContain("주문하려면 증권사 키를 연결하세요");
  expect(gate.textContent).not.toMatch(/게이트웨이|키움|한투|점검/);
  fireEvent.click(screen.getByRole("button", { name: "키 연결하기" }));
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "kiwoom" } });
  expect(useWizardStore.getState().open).toBe(false);
  client.clear();
  cleanupDirect();
  cleanupMeta();
});

test("설정에 증권사 · 계좌 메뉴가 없으면 키 연결하기는 마법사를 연다", () => {
  const { client } = renderWithProviders(<KeyGate />);
  fireEvent.click(screen.getByRole("button", { name: "키 연결하기" }));
  expect(useWizardStore.getState().open).toBe(true);
  expect(useSelectionStore.getState().dialog).toBeNull();
  client.clear();
});

test("멈춘 단계가 저장돼 있으면 이어서 하기 단추를 보이고 누르면 마법사를 바로 연다", () => {
  const cleanupMeta = installVaultMeta();
  const cleanupDirect = installDirectMeta();
  stubFetch(() => ({ status: 404, body: { code: "not_found" } }));
  writeWizardProgress(ACCOUNT_ID, { ipConfirmedAt: 1_762_650_000 });
  const { client } = renderWithProviders(<KeyGate />);
  fireEvent.click(screen.getByRole("button", { name: "이어서 하기" }));
  expect(useWizardStore.getState().open).toBe(true);
  expect(useSelectionStore.getState().dialog).toBeNull();
  client.clear();
  cleanupDirect();
  cleanupMeta();
});

test("원격 동기화 금고가 있으면 비밀번호로 되살리기로 바뀌고 fetchBlob은 안내가 보이는 동안 한 번만 호출된다", async () => {
  const cleanupMeta = installVaultMeta();
  try {
    const api = stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW };
      return { body: {} };
    });

    function Host() {
      const [nudged, setNudged] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setNudged(true)}>강조</button>
          <KeyGate nudged={nudged} />
        </>
      );
    }

    const { client } = renderWithProviders(<Host />);
    expect(await screen.findByRole("button", { name: "비밀번호로 되살리기" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "강조" }));
    expect(screen.getByTestId("key-gate").hasAttribute("data-nudged")).toBe(true);
    expect(screen.getByRole("button", { name: "비밀번호로 되살리기" })).toBeTruthy();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);
    client.clear();
  } finally {
    cleanupMeta();
  }
});

function KeyProbe() {
  return <span data-testid="key-state">{useOrderKeyMissing() ? "missing" : "connected"}</span>;
}

const keyState = () => screen.getByTestId("key-state").textContent;

test("엔진 계좌가 있으면 키가 토큰을 다시 받는 동안에도 연결로 보고 엔진이 꺼질 때만 키 없음으로 돌아간다", () => {
  const cleanupDirect = installDirectMeta();
  try {
    const { client } = renderWithProviders(<KeyProbe />);
    expect(keyState()).toBe("missing");
    connectEngineAccount();
    expect(keyState()).toBe("connected");
    for (const view of ["waiting", "issuing", "ready"] as const) {
      setEngineKeyView(view);
      expect(keyState()).toBe("connected");
    }
    disconnectEngine();
    expect(keyState()).toBe("missing");
    client.clear();
  } finally {
    cleanupDirect();
  }
});

test("공개 모드가 아니면 엔진 계좌가 없어도 키 없음으로 보지 않는다", () => {
  useServerModeStore.setState({ kind: "local" });
  const { client } = renderWithProviders(<KeyProbe />);
  expect(keyState()).toBe("connected");
  client.clear();
});
