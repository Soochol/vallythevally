// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { Vault } from "./main";
import { DIRECT_VAULT_COMMANDS, ENGINE_VERSION } from "./protocol";
import { engineKeySet } from "./engine/keys";
import "./syncPassword";
import { ACCOUNT_A, buttonNamed, type FakeAccountRecords, fakeVaultStore, idOf, keyOf, sendToVault, spyOnVaultReplies, submitForm, vaultConfig } from "./vaultFake.testkit";

installDomShims();
resetDomAfterEach();

const APP_KEY = "AK$$-synthetic-egress-key-0001";
const APP_SECRET = "SK$$-synthetic-egress-secret-0001";
const ACCOUNT_NO = "12345678-01";
const HTS_ID = "HTSsynthetic1";
const FORBIDDEN = [APP_KEY, APP_SECRET, APP_KEY.slice(0, 4), APP_SECRET.slice(0, 4), "synthetic-egress", ACCOUNT_NO, HTS_ID];

const SEEDED = keyOf(APP_KEY, "합성키", { appSecret: APP_SECRET, accountNo: ACCOUNT_NO, htsId: HTS_ID });
const PASSWORD = "합성-동기화-비밀번호-하늘";

const listeners: Parameters<typeof window.addEventListener>[] = [];

beforeEach(() => {
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((...listener: Parameters<typeof window.addEventListener>) => {
    listeners.push(listener);
    add(...listener);
  });
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
});

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function expectNoKeyMaterial(messages: readonly unknown[]): void {
  const text = JSON.stringify(messages);
  for (const secret of FORBIDDEN) expect(text, `송신 메시지에 ${secret}이 있다`).not.toContain(secret);
}

async function seededVault() {
  const records = new Map<string, FakeAccountRecords>([[ACCOUNT_A, { keys: [SEEDED], disabled: [] }]]);
  const replies = spyOnVaultReplies();
  const root = document.createElement("div");
  const vault = new Vault(vaultConfig(), fakeVaultStore(records), root, false, async () => ACCOUNT_A);
  await vault.start();
  return { root, vault, replies, records };
}

describe("금고가 앱으로 보내는 메시지에는 키 값이 없다", () => {
  it("시작·화면 전환·저장·교체·삭제·암호화·IP 확인·엔진 요청이 낳는 모든 응답을 직렬화해도 앱키·시크릿·앞 4자리가 없다", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, text: async () => "203.0.113.9" }));
    const { root, replies } = await seededVault();
    const seededId = await idOf(SEEDED);
    let id = 1;

    for (const command of [{ type: "view", view: "list" }, { type: "view", view: "keys", broker: "kiwoom" }, { type: "view", view: "add", broker: "kiwoom" }, { type: "view", view: "key", key: seededId, theme: "light" }, { type: "status" }, { type: "disconnect" }, { type: "lock" }, { type: "export" }]) {
      sendToVault({ ...command, id: id++ });
    }
    await settle();

    sendToVault({ type: "public_ip", id: id++ });
    sendToVault({ type: "engine_hello", id: id++, version: ENGINE_VERSION + 1 });
    sendToVault({ type: "engine_hello", id: id++, version: ENGINE_VERSION });
    await settle();

    sendToVault({ type: "view", view: "key", key: seededId, id: id++ });
    await settle();
    buttonNamed(root, "새 키로 바꾸기")!.click();
    submitForm(root, { appKey: "AK$$-replacement-key-0002", appSecret: "SK$$-replacement-secret-0002" });
    await settle();
    sendToVault({ type: "view", view: "add", broker: "kiwoom", id: id++ });
    submitForm(root, { appKey: "AK$$-added-key-0003", appSecret: "SK$$-added-secret-0003" });
    await settle();
    sendToVault({ type: "view", view: "keys", broker: "kiwoom", id: id++ });
    await settle();

    sendToVault({ type: "sync_seal", id: id++, version: 1 });
    await vi.waitFor(() => expect(root.querySelector(".vault-sync form")).not.toBeNull());
    const [password, confirm] = [...root.querySelectorAll<HTMLInputElement>(".vault-sync input")];
    password!.value = PASSWORD;
    confirm!.value = PASSWORD;
    root.querySelector(".vault-sync form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    await vi.waitFor(() => expect(replies.ofType("sync_sealed")).toHaveLength(1), { timeout: 20_000 });

    sendToVault({ type: "clear_keys", id: id++ });
    await settle();

    const messages = replies.all();
    const types = new Set(messages.map((message) => message.type));
    for (const expected of ["ready", "result", "changed", "prompt", "sync_sealed", "public_ip", "failed", "engine_unavailable"]) expect(types, expected).toContain(expected);
    expectNoKeyMaterial(messages);
  }, 60_000);

  it("앱이 보낼 수 있는 모든 명령과 모양이 틀린 명령으로도 키 값을 돌려받지 못한다", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, text: async () => "" }));
    const { replies } = await seededVault();
    const seededId = await idOf(SEEDED);
    const wellFormed = [
      { type: "disconnect" },
      { type: "lock" },
      { type: "status" },
      { type: "view", view: "list" },
      { type: "view", view: "keys", broker: "kiwoom" },
      { type: "view", view: "sync" },
      { type: "view", view: "add", broker: "kiwoom" },
      { type: "view", view: "key", key: seededId },
      { type: "sync_seal", version: 1 },
      { type: "sync_open", blob: { format: 1, version: 1, kdf: { kind: "pbkdf2_sha256", iterations: 600000 }, salt: "AAAA", iv: "AAAA", ciphertext: "AAAA" } },
      { type: "engine_hello", version: ENGINE_VERSION + 9 },
      { type: "shell_bridge", port: 1, ticket: "x" },
      { type: "public_ip" },
    ];
    const malformed = [
      { type: "view", view: "key" },
      { type: "view", view: "key", key: "short" },
      { type: "view", view: "key", key: seededId, broker: "kiwoom" },
      { type: "view", view: "add" },
      { type: "view", view: "add", broker: "other" },
      { type: "view", view: "add", key: seededId },
      { type: "view", view: "add", reveal: true },
      { type: "view", view: "keys", broker: "__proto__" },
      { type: "view", view: "list", theme: "<script>" },
      { type: "view", view: "reveal" },
      { type: "export" },
      { type: "keys" },
      { type: "get_keys" },
      { type: "list_keys" },
      { type: "reveal", key: seededId },
      { type: "tokens" },
      { type: "connect" },
      { type: "lease" },
      { type: "dump" },
      { type: "sync_seal", version: "1" },
      { type: "sync_open", blob: { ciphertext: "x".repeat(20_000) } },
      { type: "engine_hello", version: "5" },
      { type: "want_symbols", symbols: ["005930"] },
      { type: "set_key_disabled", id: seededId, disabled: true },
      { type: ["status"] },
      { type: "status", __proto__: { type: "keys" } },
    ];
    const everyType = DIRECT_VAULT_COMMANDS.map((type) => ({ type }));
    let id = 500;
    for (const command of [...wellFormed, ...malformed, ...everyType]) sendToVault({ ...command, id: id++ });
    for (const odd of [null, "keys", 7, [], { id: "7", type: "status" }, { type: "status" }]) sendToVault(odd);
    await settle();

    const answers = replies.all().filter((reply) => typeof reply.id === "number" && reply.id >= 500);
    expect(answers.length).toBeGreaterThan(wellFormed.length);
    expectNoKeyMaterial(replies.all());
    for (const reply of answers.filter((answer) => answer.type === "failed")) expect(Object.keys(reply).sort()).toEqual(["code", "id", "status", "type"]);
  });

  it("엔진에 건네는 키 목록과 앱 전용 계좌 목록에는 앱키·시크릿이 없다", async () => {
    const records = { keys: async () => [SEEDED, keyOf("AK$$-kis-key-0004", "한투", { broker: "kis", appSecret: "SK$$-kis-secret-0004", accountNo: "87654321-01" })], engineDisabledKeys: async () => [] as string[] };
    const { listing, appOnlyAccounts } = await engineKeySet(records);
    const text = JSON.stringify({ listing, appOnlyAccounts });
    for (const secret of [APP_KEY, APP_SECRET, APP_KEY.slice(0, 4), "SK$$", "AK$$"]) expect(text).not.toContain(secret);
  });
});
