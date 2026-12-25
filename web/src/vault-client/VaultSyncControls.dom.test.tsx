// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { useAccountStore } from "../stores/account";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import type { VaultClient } from "./client";
import { rememberVersion } from "./sync";
import { VaultSyncControls } from "./VaultSyncControls";

resetDomAfterEach();

const signedIn = (accountId: string): AccountStatus => ({ state: "signed_in", provider: "google", accountId, signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } });
const signer = { publicKey: async () => new Uint8Array(65), sign: async () => new Uint8Array(64) };
const client = { request: async () => ({ type: "failed", code: "unsupported" }) } as unknown as VaultClient;
const blob = (version: number) => ({ blob: { format: 1, version, kdf: { kind: "pbkdf2_sha256", iterations: 600000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA", iv: "AAAAAAAAAAAAAAAA", ciphertext: "eA" }, updatedAtMs: 1 });
const otherDownload = { seq: 3, prevHash: "", hash: "", entry: JSON.stringify({ seq: 3, atMs: 1_700_000_000_000, deviceKey: "other-device", event: { type: "vault_sync", action: "downloaded" } }) };

let sessionAccount: string | null = "acct-a";
const session = () => (sessionAccount === null ? { status: 401, body: { code: "unauthorized", message: "로그인이 필요합니다" } } : { body: { provider: "google", createdAt: 1, account: sessionAccount } });

beforeEach(() => {
  localStorage.clear();
  sessionAccount = "acct-a";
  useAccountStore.setState({ status: signedIn("acct-a"), pushes: 0 });
});

test("계정을 바꾸면 그 계정의 판 번호와 다른 기기 알림만 보인다", async () => {
  rememberVersion("acct-a", 3);
  stubFetch((call) => (call.pathname === "/v1/session" ? session() : call.pathname === "/v1/audit" ? { body: { records: [otherDownload], cursor: 3, more: false, headSeq: 3, headHash: "" } } : undefined));
  renderWithProviders(<VaultSyncControls client={client} signer={signer} ready onStatus={() => {}} />);
  await waitFor(() => expect(screen.getByTestId("vault-sync-status").textContent).toBe("저장됨 · v3"));
  expect(screen.getByRole("button", { name: "다시 저장" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "불러오기" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "초기화…" })).toBeTruthy();
  expect((await screen.findByTestId("vault-sync-other-device")).textContent).toContain("암호화된 키를 불러왔습니다.");
  sessionAccount = "acct-b";
  act(() => useAccountStore.setState({ status: signedIn("acct-b") }));
  await waitFor(() => expect(screen.getByRole("button", { name: "서버에 저장" }).hasAttribute("disabled")).toBe(false));
  expect(screen.getByRole("button", { name: "불러오기" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "초기화…" })).toBeNull();
  expect(screen.getByTestId("vault-sync-status").textContent).toBe("미사용");
  expect(screen.queryByTestId("vault-sync-other-device")).toBeNull();
  sessionAccount = null;
  act(() => useAccountStore.setState({ status: { state: "signed_out" } }));
  await waitFor(() => expect(screen.getByRole("button", { name: "서버에 저장" }).hasAttribute("disabled")).toBe(true));
});

test("초기화가 두 번 충돌하면 최신 버전을 기억하고, 초기화한 뒤에는 다른 기기 알림을 지운다", async () => {
  rememberVersion("acct-a", 3);
  const deletes: number[] = [];
  stubFetch((call) => {
    if (call.pathname === "/v1/session") return session();
    if (call.pathname === "/v1/audit") return { body: { records: [otherDownload], cursor: 3, more: false, headSeq: 3, headHash: "" } };
    if (call.pathname === "/v1/vault-blob" && call.method === "DELETE") {
      const { readVersion } = call.json() as { readVersion: number };
      deletes.push(readVersion);
      return readVersion === 9 ? { status: 204, body: null } : { status: 409, body: { code: "version_conflict", latestVersion: readVersion + 4 } };
    }
    return undefined;
  });
  renderWithProviders(<VaultSyncControls client={client} signer={signer} ready onStatus={() => {}} />);
  await screen.findByTestId("vault-sync-other-device");
  fireEvent.click(screen.getByRole("button", { name: "초기화…" }));
  fireEvent.click(within(screen.getByRole("alertdialog", { name: "서버 저장을 초기화할까요?" })).getByRole("button", { name: "초기화" }));
  await within(screen.getByRole("alertdialog")).findByRole("alert");
  expect(deletes).toEqual([3, 7]);
  expect(screen.getByTestId("vault-sync-status").textContent).toBe("저장됨 · v11");
  deletes.length = 0;
  stubFetch((call) => {
    if (call.pathname === "/v1/session") return session();
    if (call.pathname === "/v1/vault-blob" && call.method === "DELETE") {
      deletes.push((call.json() as { readVersion: number }).readVersion);
      return new Response(null, { status: 204 });
    }
    return undefined;
  });
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "초기화" }));
  await waitFor(() => expect(screen.getByTestId("vault-sync-status").textContent).toBe("미사용"));
  expect(await screen.findByText(/서버 저장을 초기화했습니다/)).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(deletes).toEqual([11]);
  expect(screen.queryByTestId("vault-sync-other-device")).toBeNull();
});

test("연결 그림은 저장 기록이 없으면 끊긴 선, 저장돼 있으면 이어진 선과 저장됨을 보이고 서버 저장 초기화 확인창은 사라지는 것과 남는 것을 말한다", async () => {
  stubFetch((call) => (call.pathname === "/v1/session" ? session() : call.pathname === "/v1/audit" ? { body: { records: [], cursor: 0, more: false, headSeq: 0, headHash: "" } } : undefined));
  const { container } = renderWithProviders(<VaultSyncControls client={client} signer={signer} ready onStatus={() => {}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "서버에 저장" }).hasAttribute("disabled")).toBe(false));
  expect([...container.querySelectorAll(".bk-flow-line")].map((line) => line.hasAttribute("data-linked"))).toEqual([false, false]);
  expect(screen.getByText("저장 기록 없음")).toBeTruthy();
  rememberVersion("acct-a", 3);
  const again = renderWithProviders(<VaultSyncControls client={client} signer={signer} ready onStatus={() => {}} />);
  await waitFor(() => expect(within(again.container).getByTestId("vault-sync-status").textContent).toBe("저장됨 · v3"));
  expect([...again.container.querySelectorAll(".bk-flow-line")].map((line) => line.hasAttribute("data-linked"))).toEqual([true, true]);
  fireEvent.click(within(again.container).getByRole("button", { name: "초기화…" }));
  const dialog = screen.getByRole("alertdialog", { name: "서버 저장을 초기화할까요?" });
  expect(within(dialog).getByRole("heading", { name: "사라지는 것" })).toBeTruthy();
  expect(within(dialog).getByRole("heading", { name: "남는 것" })).toBeTruthy();
  expect(within(dialog).getByText("되돌릴 수 없습니다.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("비밀번호 강도를 모르는 저장에는 다시 저장하라고 안내하고, 강한 비밀번호로 확인되면 안내를 거둔다", async () => {
  rememberVersion("acct-a", 3);
  let strongPassword = false;
  const opening = { request: async () => ({ type: "result", id: 1, status: { keys: 1, brokers: [], connected: false }, strongPassword }) } as unknown as VaultClient;
  stubFetch((call) => {
    if (call.pathname === "/v1/session") return session();
    if (call.pathname === "/v1/audit") return { body: { records: [], cursor: 0, more: false, headSeq: 0, headHash: "" } };
    return call.pathname === "/v1/vault-blob" ? { body: blob(3) } : undefined;
  });
  renderWithProviders(<VaultSyncControls client={opening} signer={signer} ready onStatus={() => {}} />);
  await waitFor(() => expect(screen.getByTestId("vault-sync-status").textContent).toBe("저장됨 · v3"));
  expect(screen.getByText(/비밀번호가 약할 수 있습니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
  await screen.findByText("저장된 키를 이 기기로 불러왔습니다.");
  expect(screen.getByText(/비밀번호가 약할 수 있습니다/)).toBeTruthy();
  strongPassword = true;
  fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
  await waitFor(() => expect(screen.queryByText(/비밀번호가 약할 수 있습니다/)).toBeNull());
});
