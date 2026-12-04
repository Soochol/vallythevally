// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import { useKiwoomKeys } from "../api/system";
import { writeWizardProgress } from "../features/key-wizard/flow";
import { useWizardStore } from "../features/setup-wizard/wizardOpen";
import * as ticketModule from "../feed/ticket";
import type { LinkView } from "../gateway/client";
import * as gatewayStart from "../gateway/start";
import { useAccountStore } from "../stores/account";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { isKeyGated, KeyGate, keyGateActionState, useIsKeyGated } from "./KeyGate";
import { useServerModeStore } from "./serverMode";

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

function stubGatewayLink(initial: LinkView["link"]) {
  let current: LinkView = { link: initial, session: null };
  const listeners = new Set<(view: LinkView) => void>();
  vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: {
      watchLink(listener: (view: LinkView) => void) {
        listeners.add(listener);
        listener(current);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);
  return (next: LinkView["link"]) => {
    current = { link: next, session: null };
    act(() => {
      for (const listener of listeners) listener(current);
    });
  };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  useServerModeStore.setState({ kind: "public" });
  useWizardStore.getState().hide();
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

test("keyGateActionState와 isKeyGated는 진행·원격 금고·모드에 따라 상태를 결정한다", () => {
  expect(keyGateActionState({ ipConfirmedAt: null, storageChosen: null }, false)).toBe("connect");
  expect(keyGateActionState({ ipConfirmedAt: 100, storageChosen: null }, false)).toBe("resume");
  expect(keyGateActionState({ ipConfirmedAt: null, storageChosen: "local" }, false)).toBe("resume");
  expect(keyGateActionState({ ipConfirmedAt: 100, storageChosen: "local" }, true)).toBe("restore");
  expect(isKeyGated("order", true)).toBe(true);
  expect(isKeyGated("order", true, true)).toBe(false);
  expect(isKeyGated("order", false)).toBe(false);
  expect(isKeyGated("chart", true)).toBe(false);
});

test("useIsKeyGated는 공개 모드 주문 창을 게이트웨이 연결 상태에 따라 잠그거나 푼다", () => {
  const emit = stubGatewayLink("closed");
  function Probe() {
    const gated = useIsKeyGated("order");
    return <span data-testid="probe">{gated ? "locked" : "open"}</span>;
  }
  const { client } = renderWithProviders(<Probe />);
  expect(screen.getByTestId("probe").textContent).toBe("locked");
  emit("open");
  expect(screen.getByTestId("probe").textContent).toBe("open");
  emit("closed");
  expect(screen.getByTestId("probe").textContent).toBe("locked");
  client.clear();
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

test("연결 전에는 카드와 키 연결하기 단추가 보이고 누르면 마법사 스토어가 열린다", () => {
  stubGatewayLink("closed");
  const { client } = renderWithProviders(<KeyGate />);
  const gate = screen.getByTestId("key-gate");
  expect(gate.textContent).toContain("주문하려면 증권사 키를 연결하세요");
  fireEvent.click(screen.getByRole("button", { name: "키 연결하기" }));
  expect(useWizardStore.getState().open).toBe(true);
  client.clear();
});

test("멈춘 단계가 저장돼 있으면 이어서 하기 단추를 보인다", () => {
  stubGatewayLink("closed");
  writeWizardProgress(ACCOUNT_ID, { ipConfirmedAt: 1_762_650_000, storageChosen: null });
  const { client } = renderWithProviders(<KeyGate />);
  expect(screen.getByRole("button", { name: "이어서 하기" })).toBeTruthy();
  client.clear();
});

test("원격 동기화 금고가 있으면 비밀번호로 되살리기로 바뀌고 fetchBlob은 카드 표시 시 한 번만 호출된다", async () => {
  const cleanupMeta = installVaultMeta();
  try {
    stubGatewayLink("closed");
    const api = stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW };
      return { body: {} };
    });

    function Host() {
      const [title, setTitle] = useState<string | undefined>(undefined);
      return (
        <>
          <button type="button" onClick={() => setTitle("체결 이력은 증권사 키를 연결하면 보입니다")}>제목 변경</button>
          <KeyGate title={title} />
        </>
      );
    }

    const { client } = renderWithProviders(<Host />);
    expect(await screen.findByRole("button", { name: "비밀번호로 되살리기" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "제목 변경" }));
    expect(screen.getByText("체결 이력은 증권사 키를 연결하면 보입니다")).toBeTruthy();
    expect(screen.getByRole("button", { name: "비밀번호로 되살리기" })).toBeTruthy();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);
    client.clear();
  } finally {
    cleanupMeta();
  }
});

test("게이트웨이에 연결되면 카드가 사라지고 연결 중에는 fetchBlob을 부르지 않으며 끊기면 다시 보인다", async () => {
  const cleanupMeta = installVaultMeta();
  try {
    const emit = stubGatewayLink("open");
    const api = stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });

    const { client } = renderWithProviders(<KeyGate />);
    expect(screen.queryByTestId("key-gate")).toBeNull();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(0);

    emit("closed");
    expect(screen.getByTestId("key-gate")).toBeTruthy();
    await waitFor(() => expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1));

    emit("open");
    expect(screen.queryByTestId("key-gate")).toBeNull();
    client.clear();
  } finally {
    cleanupMeta();
  }
});
