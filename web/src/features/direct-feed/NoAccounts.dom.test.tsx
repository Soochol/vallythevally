// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
import * as ticketModule from "../../feed/ticket";
import { useAccountStore } from "../../stores/account";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NoAccounts } from "./NoAccounts";

vi.mock("../../vault-client/config", async (original) => ({ ...(await original<typeof import("../../vault-client/config")>()), brokerMenuAvailable: () => true }));

resetDomAfterEach();

const signedIn: AccountStatus = { state: "signed_in", provider: "google", accountId: "acct-a", signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };
const SAVED = { body: { blob: { format: 1, version: 4, kdf: { kind: "pbkdf2_sha256", iterations: 600000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA", iv: "AAAAAAAAAAAAAAAA", ciphertext: "eA" }, updatedAtMs: 1 } };
const NOTHING_SAVED = { status: 404, body: { code: "not_found" } };
const READS_EXHAUSTED = { status: 429, body: { code: "vault_reads_exhausted" } };
const HINT = /저장하면 여기서 불러올 수 있습니다/;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(ticketModule, "browserDeviceSigner").mockReturnValue({ publicKey: async () => new Uint8Array(65), sign: async () => new Uint8Array(64) });
  useAccountStore.setState({ status: signedIn, pushes: 0 });
  useKeyPresenceStore.getState().setVault({ type: "keys", count: 0 });
});

function serveBlob(first: object) {
  const answer = { current: first };
  const api = stubFetch((call) => (call.pathname === "/v1/vault-blob" ? answer.current : undefined));
  return { answer, asked: () => api.callsTo("GET", "/v1/vault-blob").length };
}

test("저장한 키를 확인하지 못하면 없다고 안내하지 않고, 다시 열어도 저절로 묻지 않으며, 다시 확인을 누르면 묻는다", async () => {
  const { answer, asked } = serveBlob(READS_EXHAUSTED);
  const client = createTestQueryClient();
  renderWithProviders(<NoAccounts />, { client });
  expect(await screen.findByTestId("saved-keys-unchecked")).toBeTruthy();
  expect(screen.queryByText(HINT)).toBeNull();
  cleanup();
  renderWithProviders(<NoAccounts />, { client });
  expect(screen.getByTestId("saved-keys-unchecked")).toBeTruthy();
  expect(asked()).toBe(1);
  answer.current = SAVED;
  fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
  expect(await screen.findByTestId("saved-keys")).toBeTruthy();
  expect(screen.queryByTestId("saved-keys-unchecked")).toBeNull();
  expect(asked()).toBe(2);
});

test("저장한 키가 없던 기기는 화면을 다시 열면 새로 확인해 다른 기기에서 저장한 키를 보여 준다", async () => {
  const { answer, asked } = serveBlob(NOTHING_SAVED);
  const client = createTestQueryClient();
  renderWithProviders(<NoAccounts />, { client });
  expect(await screen.findByText(HINT)).toBeTruthy();
  cleanup();
  answer.current = SAVED;
  renderWithProviders(<NoAccounts />, { client });
  expect(await screen.findByTestId("saved-keys")).toBeTruthy();
  cleanup();
  renderWithProviders(<NoAccounts />, { client });
  await waitFor(() => expect(screen.getByTestId("saved-keys")).toBeTruthy());
  expect(asked()).toBe(2);
});
