// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { useAccountStore } from "../stores/account";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import type { VaultClient } from "./client";
import { hasStrongPassword, rememberedVersion } from "./sync";
import { VaultRestore } from "./VaultRestore";

resetDomAfterEach();

const signedIn: AccountStatus = { state: "signed_in", provider: "google", accountId: "acct-a", signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };
const signer = { publicKey: async () => new Uint8Array(65), sign: async () => new Uint8Array(64) };
const STATUS = { keys: 0, brokers: [], connected: false };
const SAVED = { blob: { format: 1, version: 4, kdf: { kind: "pbkdf2_sha256", iterations: 600000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA", iv: "AAAAAAAAAAAAAAAA", ciphertext: "eA" }, updatedAtMs: 1 };

const onRestored = vi.fn();
const onReset = vi.fn();

beforeEach(() => {
  localStorage.clear();
  onRestored.mockClear();
  onReset.mockClear();
  useAccountStore.setState({ status: signedIn, pushes: 0 });
});

function stubServer(saved: boolean) {
  return stubFetch((call) => {
    if (call.pathname === "/v1/session") return { body: { provider: "google", createdAt: 1, account: "acct-a" } };
    if (call.pathname === "/v1/vault-blob" && call.method === "DELETE") return new Response(null, { status: 204 });
    if (call.pathname === "/v1/vault-blob") return saved ? { body: SAVED } : { status: 404, body: { code: "not_found" } };
    return undefined;
  });
}

function renderRestore(...replies: readonly object[]) {
  const request = vi.fn();
  for (const reply of replies) request.mockResolvedValueOnce(reply);
  const client = { request } as unknown as VaultClient;
  renderWithProviders(
    <StrictMode>
      <VaultRestore client={client} signer={signer} ready prompting={false} onStatus={() => {}} onRestored={onRestored} onReset={onReset} />
    </StrictMode>,
  );
  return request;
}

test("열리면 저장한 묶음을 한 번 받아 바로 비밀번호를 묻고, 풀리면 판 번호를 기억하고 끝낸다", async () => {
  const api = stubServer(true);
  const request = renderRestore({ type: "result", id: 1, status: STATUS });
  await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
  expect(request.mock.calls).toEqual([[{ type: "sync_open", blob: SAVED.blob }]]);
  expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);
  expect(rememberedVersion("acct-a")).toBe(4);
});

test.each([true, false])("불러온 비밀번호가 강한지(%s) 이 기기에 기억한다", async (strongPassword) => {
  stubServer(true);
  renderRestore({ type: "result", id: 1, status: STATUS, strongPassword });
  await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
  expect(hasStrongPassword("acct-a", 4)).toBe(strongPassword);
});

test("비밀번호가 틀리면 이유를 알리고 받아 둔 묶음으로 다시 넣게 한다", async () => {
  const api = stubServer(true);
  const request = renderRestore({ type: "failed", id: 1, code: "wrong_password", status: STATUS }, { type: "result", id: 2, status: STATUS });
  expect((await screen.findByRole("alert")).textContent).toContain("비밀번호가 맞지 않습니다");
  expect(onRestored).not.toHaveBeenCalled();
  expect(rememberedVersion("acct-a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "비밀번호 다시 넣기" }));
  await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledTimes(2);
  expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);
});

test("다른 기기가 저장을 이미 지웠으면 초기화를 끝낸 것으로 본다", async () => {
  stubFetch((call) => {
    if (call.pathname === "/v1/session") return { body: { provider: "google", createdAt: 1, account: "acct-a" } };
    if (call.pathname !== "/v1/vault-blob") return undefined;
    return call.method === "DELETE" ? { status: 409, body: { code: "version_conflict", latestVersion: null } } : { body: SAVED };
  });
  renderRestore({ type: "failed", id: 1, code: "reset_requested", status: STATUS });
  const dialog = await screen.findByRole("alertdialog", { name: "서버 저장을 초기화할까요?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "초기화" }));
  await waitFor(() => expect(onReset).toHaveBeenCalledTimes(1));
});

test("금고에서 초기화를 부탁하면 확인창을 거쳐 서버 저장을 지운다", async () => {
  const api = stubServer(true);
  renderRestore({ type: "failed", id: 1, code: "reset_requested", status: STATUS });
  const dialog = await screen.findByRole("alertdialog", { name: "서버 저장을 초기화할까요?" });
  expect(api.callsTo("DELETE", "/v1/vault-blob")).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "초기화" }));
  await waitFor(() => expect(onReset).toHaveBeenCalledTimes(1));
  expect(api.callsTo("DELETE", "/v1/vault-blob")).toHaveLength(1);
});

test("서버에 저장한 키가 없으면 금고에 묻지 않고 알린다", async () => {
  stubServer(false);
  const request = renderRestore();
  expect((await screen.findByRole("alert")).textContent).toBe("서버에 저장된 키가 없습니다");
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "비밀번호 다시 넣기" })).toBeNull();
});
