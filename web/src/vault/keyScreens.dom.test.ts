// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import type { VaultAccountId } from "./config";
import { Vault } from "./main";
import { sealKeys } from "./sync";
import "./syncPassword";
import { ACCOUNT_A, ACCOUNT_B, afterSaveStore, buttonNamed, captureUnhandledRejections, deleteKey, type FakeAccountRecords, failingSaveStore, fakeVaultStore, gatedFailingSaveStore, gatedKeysStore, idOf, keyOf, nextCommandId, openGatedVault, openVault, recordsOf, removalConfirmation, sendToVault, spyOnVaultReplies, stubBroadcastChannel, submitForm, vaultConfig, view } from "./vaultFake.testkit";
import { untilIdle, watchCryptoWork } from "../test/untilIdle";

installDomShims();
resetDomAfterEach();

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
  document.body.replaceChildren();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

const FIRST = keyOf("AAAA-first-1111", "첫째", { accountNo: "12345678-01" });
const SECOND = keyOf("BBBB-second-2222", "둘째");

describe("금고 화면 add", () => {
  it("새 키 폼만 보이고 기존 키 목록·삭제·증권사 선택은 없으며 증권사별 칸과 저장 이름을 맞춘다", async () => {
    const { root, replies } = await openVault(recordsOf([FIRST]));
    for (const [broker, shortName, hasExtra] of [
      ["kiwoom", "키움", false],
      ["kis", "한국투자", true],
      ["toss", "토스", false],
    ] as const) {
      await view(replies, { view: "add", broker });
      expect(root.dataset.view).toBe("add");
      expect((root.querySelector("ul.vault-keys") as HTMLElement).hidden).toBe(true);
      expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(false);
      expect(buttonNamed(root, "삭제")).toBeUndefined();
      expect(buttonNamed(root, "키 하나 더 추가")).toBeUndefined();
      const brokerField = root.querySelector('select[name="broker"]')?.closest("label") as HTMLElement;
      expect(brokerField.hidden).toBe(true);
      expect(buttonNamed(root, `${shortName} 키 저장`)).toBeDefined();
      const accountField = root.querySelector('input[name="accountNo"]')?.closest("label") as HTMLElement;
      const htsField = root.querySelector('input[name="htsId"]')?.closest("label") as HTMLElement;
      expect(accountField.hidden).toBe(!hasExtra);
      expect(htsField.hidden).toBe(!hasExtra);
    }
  });

  it("증권사를 바꾸면 이전 입력값과 안내 문구가 남지 않고 고른 증권사로 저장한다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "add", broker: "kiwoom" });
    (root.querySelector('input[name="label"]') as HTMLInputElement).value = "남으면 안 됨";
    (root.querySelector('input[name="appKey"]') as HTMLInputElement).value = "   stale   ";
    root.querySelector('input[name="appKey"]')!.dispatchEvent(new Event("blur"));
    buttonNamed(root, "보기")!.click();
    expect((root.querySelector('input[name="appSecret"]') as HTMLInputElement).type).toBe("text");
    expect(root.querySelector(".vault-hint-row")?.textContent).not.toBe("");

    await view(replies, { view: "add", broker: "toss" });
    expect((root.querySelector('input[name="label"]') as HTMLInputElement).value).toBe("");
    expect((root.querySelector('input[name="appKey"]') as HTMLInputElement).value).toBe("");
    expect((root.querySelector('input[name="appSecret"]') as HTMLInputElement).type).toBe("password");
    expect(buttonNamed(root, "보기")).toBeDefined();
    expect(root.querySelector(".vault-hint-row")?.textContent).toBe("");
    replies.clear();

    submitForm(root, { label: "토스주", appKey: "TOSS-key-1111", appSecret: "secret-toss" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    await view(replies, { view: "add", broker: "kis" });
    replies.clear();
    submitForm(root, { label: "한투주", appKey: "KISS-key-2222", appSecret: "secret-kis", accountNo: "12345678-01", htsId: "hts01" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)!.keys.map((key) => [key.broker, key.appKey])).toEqual([
      ["kiwoom", FIRST.appKey],
      ["toss", "TOSS-key-1111"],
      ["kis", "KISS-key-2222"],
    ]);
  });

  it("저장하면 키를 더하고 key_saved로 알린다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "add", broker: "kiwoom" });
    replies.clear();

    submitForm(root, { label: "", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)!.keys.map((key) => key.appKey)).toEqual([FIRST.appKey, "CCCC-third-3333"]);
    expect(replies.ofType("changed")[0]).toMatchObject({ reason: "key_saved" });
  });

  it("저장소 쓰기가 실패하면 안내를 보이고 기존 키와 쓰지 않음 상태와 미처리 예외 없음을 지킨다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, failingSaveStore(records));
    await view(replies, { view: "add", broker: "kiwoom" });
    replies.clear();

    const unhandled = await captureUnhandledRejections(async () => {
      submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
      await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("저장하지 못했습니다"));
    });

    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)!.disabled).toEqual([firstId]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
    expect((root.querySelector('input[name="label"]') as HTMLInputElement).value).toBe("셋째");
    expect((root.querySelector('input[name="appKey"]') as HTMLInputElement).value).toBe("");
    expect((root.querySelector('input[name="appSecret"]') as HTMLInputElement).value).toBe("");
  });

  it("저장소 열기가 실패하면 안내를 보이고 기존 키와 쓰지 않음 상태와 미처리 예외 없음을 지킨다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const store = fakeVaultStore(records);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    await view(replies, { view: "add", broker: "kiwoom" });
    replies.clear();
    vi.spyOn(store, "forAccount").mockRejectedValue(new DOMException("storage blocked", "SecurityError"));

    const unhandled = await captureUnhandledRejections(async () => {
      submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
      await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("저장하지 못했습니다"));
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
    expect(root.querySelector<HTMLInputElement>('input[name="label"]')?.value).toBe("셋째");
    expect(root.querySelector<HTMLInputElement>('input[name="appKey"]')?.value).toBe("");
    expect(root.querySelector<HTMLInputElement>('input[name="appSecret"]')?.value).toBe("");
  });

  it("제출 후 계정 조회 대기 중 다른 계정으로 바뀌면 어느 계정의 키도 바꾸지 않고 안내와 함께 중단한다", async () => {
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "add", broker: "kiwoom" });

    const accountGate = arm();
    submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await accountGate.entered;
    accountGate.release(ACCOUNT_B);

    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("계정이 바뀌어"));
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_B)?.keys).toEqual([SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("계정 전환 중단 중 새로고침을 기다리는 사이 다른 화면으로 옮기면 새 화면의 안내를 덮지 않는다", async () => {
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    const keysStore = gatedKeysStore(records);
    const { root, replies, arm } = await openGatedVault(records, keysStore.store, { view: "add", broker: "kiwoom" });

    const accountGate = arm();
    const refreshGate = keysStore.arm(ACCOUNT_B);
    submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await accountGate.entered;
    accountGate.release(ACCOUNT_B);
    await refreshGate.entered;

    await view(replies, { view: "keys", broker: "kiwoom" });
    refreshGate.release();
    await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_B)?.keys).toEqual([SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("제출 후 계정 조회 대기 중 화면이 바뀐 뒤 로그아웃이 확인되면 새 화면의 안내를 덮지 않는다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "add", broker: "kiwoom" });

    const accountGate = arm();
    submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await accountGate.entered;

    await view(replies, { view: "keys", broker: "kiwoom" });
    accountGate.release(null);
    await vi.waitFor(() => expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("제출 후 계정 조회 대기 중 동시 로그아웃으로 세대가 바뀐 뒤 null이 돌아오면 안내를 덮지 않는다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies, arm, setAccount } = await openGatedVault(records, fakeVaultStore(records), { view: "add", broker: "kiwoom" });

    const accountGate = arm();
    submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await accountGate.entered;

    setAccount(null);
    const clearId = nextCommandId();
    sendToVault({ type: "clear_keys", id: clearId });
    await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === clearId && reply.code === "not_signed_in")).toBe(true));

    accountGate.release(null);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("제출 후 화면이나 세대 변경 없이 로그아웃이 확인되면 저장 거부 안내를 보인다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "add", broker: "kiwoom" });

    const accountGate = arm();
    submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await accountGate.entered;

    accountGate.release(null);
    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("로그인 상태를 확인할 수 없어 키를 저장할 수 없습니다."));

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("초기 미로그인 상태에서 로그인한 뒤 제출하면 새 계정에 키를 저장한다", async () => {
    const records = new Map<string, FakeAccountRecords>();
    let current: VaultAccountId | null = null;
    const { root, replies } = await openVault(records, () => current);
    await view(replies, { view: "add", broker: "kiwoom" });
    replies.clear();

    current = ACCOUNT_A;
    submitForm(root, { label: "첫키", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["CCCC-third-3333"]);
    expect(root.querySelector(".vault-note")?.textContent).toContain("저장했습니다");
    expect(root.querySelector<HTMLInputElement>('input[name="label"]')?.value).toBe("");
  });

  it.each([
    { name: "로그인 상태에서", initial: ACCOUNT_A, seed: () => recordsOf([FIRST]), expectedKeys: [FIRST] },
    { name: "초기 미로그인에서 로그인 후", initial: null, seed: () => new Map<string, FakeAccountRecords>(), expectedKeys: [] },
  ])("$name 저장소 쓰기 대기 중 로그아웃으로 키가 비워지면 실패 안내가 화면을 덮지 않는다", async ({ initial, seed, expectedKeys }) => {
    const records = seed();
    const { store, entered, release } = gatedFailingSaveStore(records);
    let current: VaultAccountId | null = initial;
    const { root, replies } = await openVault(records, () => current, store);
    await view(replies, { view: "add", broker: "kiwoom" });
    replies.clear();

    const unhandled = await captureUnhandledRejections(async () => {
      current = ACCOUNT_A;
      submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
      await entered;

      current = null;
      const clearId = nextCommandId();
      sendToVault({ type: "clear_keys", id: clearId });
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === clearId && reply.code === "not_signed_in")).toBe(true));

      release();
    });

    expect(records.get(ACCOUNT_A)?.keys ?? []).toEqual(expectedKeys);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(unhandled).toHaveLength(0);
  });

  it.each([
    { name: "로그인 상태에서", initial: ACCOUNT_A, seed: () => recordsOf([FIRST]), expectedAppKeys: [FIRST.appKey, "CCCC-third-3333"] },
    { name: "초기 미로그인에서 로그인 후", initial: null, seed: () => new Map<string, FakeAccountRecords>(), expectedAppKeys: ["CCCC-third-3333"] },
  ])("$name 저장 직후 새로고침에서 로그아웃되면 완료 안내와 폼 초기화가 화면을 덮지 않는다", async ({ initial, seed, expectedAppKeys }) => {
    const records = seed();
    let current: VaultAccountId | null = initial;
    const store = afterSaveStore(records, () => { current = null; });
    const { root, replies } = await openVault(records, () => current, store);
    await view(replies, { view: "add", broker: "kiwoom" });
    replies.clear();

    current = ACCOUNT_A;
    submitForm(root, { label: "보존할 이름", appKey: "CCCC-third-3333", appSecret: "secret-3" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(expectedAppKeys);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(root.querySelector<HTMLInputElement>('input[name="label"]')?.value).toBe("보존할 이름");
  });

  it("저장소 쓰기 대기 중 다른 탭 방송으로 계정이 A에서 B를 거쳐 A로 돌아오면 이전 실패 안내가 화면을 덮지 않는다", async () => {
    const channel = stubBroadcastChannel();
    try {
      const records = new Map<string, FakeAccountRecords>([
        [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
        [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
      ]);
      const { store, entered, release } = gatedFailingSaveStore(records);
      let current: VaultAccountId = ACCOUNT_A;
      const { root, replies } = await openVault(records, () => current, store);
      await view(replies, { view: "keys", broker: "kiwoom" });
      replies.clear();

      buttonNamed(root, "키 하나 더 추가")?.click();
      const unhandled = await captureUnhandledRejections(async () => {
        submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
        await entered;

        current = ACCOUNT_B;
        channel.deliver({ type: "account", account: ACCOUNT_B });
        await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째"));

        current = ACCOUNT_A;
        channel.deliver({ type: "account", account: ACCOUNT_A });
        await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("첫째"));

        release();
      });

      expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
      expect(records.get(ACCOUNT_B)?.keys).toEqual([SECOND]);
      expect(replies.ofType("changed")).toHaveLength(0);
      expect(root.querySelector(".vault-note")?.textContent).toBe("");
      expect(unhandled).toHaveLength(0);
    } finally {
      channel.restore();
    }
  });

  it("초기 미로그인에서 첫 로그인 저장 직후 방송 refresh가 완료돼도 진행 중인 첫 로그인 저장의 완료 안내와 폼 초기화를 깨지 않는다", async () => {
    const channel = stubBroadcastChannel();
    try {
      const records = new Map<string, FakeAccountRecords>();
      let current: VaultAccountId | null = null;
      const store = afterSaveStore(records, () => {
        channel.deliver({ type: "account", account: ACCOUNT_A });
      });
      const { root, replies } = await openVault(records, () => current, store);
      await view(replies, { view: "add", broker: "kiwoom" });
      replies.clear();

      current = ACCOUNT_A;
      submitForm(root, { label: "첫키", appKey: "CCCC-third-3333", appSecret: "secret-3" });
      await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

      expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["CCCC-third-3333"]);
      expect(root.querySelector(".vault-note")?.textContent).toContain("저장했습니다");
      expect(root.querySelector<HTMLInputElement>('input[name="label"]')?.value).toBe("");
    } finally {
      channel.restore();
    }
  });
});

describe("금고 화면 keys", () => {
  it("꺼 둔 키 하나를 키 교체로 바꾸면 새 키만 꺼짐 목록에 남고 다른 증권사 표시는 유지된다", async () => {
    const kis = keyOf("KISK-other-9999", "한투", { broker: "kis", accountNo: "87654321-01" });
    const firstId = await idOf(FIRST);
    const kisId = await idOf(kis);
    const records = recordsOf([FIRST, kis], [firstId, kisId]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 교체")?.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    const nextId = await idOf({ broker: "kiwoom", appKey: "EEEE-new-5555" });
    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual([kis.appKey, "EEEE-new-5555"]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([kisId, nextId]);
    expect(records.get(ACCOUNT_A)?.disabled).not.toContain(firstId);
  });

  it("켜 둔 키 하나를 키 교체로 바꾸면 새 키도 켜져 있다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 교체")?.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["EEEE-new-5555"]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([]);
  });

  it("꺼 둔 키를 같은 앱키로 시크릿만 바꾸면 꺼짐 표시가 남는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 교체")?.click();
    submitForm(root, { appKey: FIRST.appKey, appSecret: "secret-rotated" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys[0]?.appSecret).toBe("secret-rotated");
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
  });

  it("꺼 둔 키가 있을 때 키 하나 더 추가로 더하면 새 키는 켜져 있다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 하나 더 추가")?.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual([FIRST.appKey, "EEEE-new-5555"]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
  });

  it("키 교체에서 저장소 쓰기가 실패하면 안내를 보이고 기존 키와 꺼짐 상태를 유지한다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, failingSaveStore(records));
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 교체")?.click();
    const unhandled = await captureUnhandledRejections(async () => {
      submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
      await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("저장하지 못했습니다"));
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });

  it("키 교체 제출 후 계정 조회 대기 중 add 화면으로 옮겨도 중복 추가되지 않고 새 화면을 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const { root, replies, arm } = await openGatedVault(records);
    buttonNamed(root, "키 교체")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;
    await view(replies, { view: "add", broker: "kiwoom" });
    const labelInput = root.querySelector<HTMLInputElement>('input[name="label"]');
    expect(labelInput).not.toBeNull();
    labelInput!.value = "새 입력";

    accountGate.release();
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    await Promise.resolve();

    const nextId = await idOf({ broker: "kiwoom", appKey: "EEEE-new-5555" });
    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["EEEE-new-5555"]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([nextId]);
    expect(root.dataset.view).toBe("add");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(labelInput?.value).toBe("새 입력");
  });

  it("키 교체 제출 후 저장소 조회 대기 중 다른 증권사 keys 화면으로 옮겨 폼을 열면 그 formIntent와 안내를 유지한다", async () => {
    const kis = keyOf("KISK-other-9999", "한투", { broker: "kis", accountNo: "87654321-01" });
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST, kis], [firstId]);
    const keysStore = gatedKeysStore(records);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, keysStore.store);
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 교체")?.click();
    const keysGate = keysStore.arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await keysGate.entered;

    await view(replies, { view: "keys", broker: "kis" });
    buttonNamed(root, "키 교체")?.click();
    const labelInput = root.querySelector<HTMLInputElement>('input[name="label"]');
    expect(labelInput).not.toBeNull();
    labelInput!.value = "한투 새 키";

    keysGate.release();
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    await Promise.resolve();

    const nextId = await idOf({ broker: "kiwoom", appKey: "EEEE-new-5555" });
    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual([kis.appKey, "EEEE-new-5555"]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([nextId]);
    expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(false);
    expect(root.querySelector(".vault-broker-note")?.textContent).toContain("바꿉니다");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(labelInput?.value).toBe("한투 새 키");
  });

  it("키 교체 제출 후 다른 화면으로 옮겼다가 같은 증권사에서 폼을 다시 열면 새 formIntent를 지우지 않는다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records);

    buttonNamed(root, "키 교체")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;

    await view(replies, { view: "add", broker: "kiwoom" });
    await view(replies, { view: "keys", broker: "kiwoom" });
    buttonNamed(root, "키 교체")?.click();

    accountGate.release();
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    await Promise.resolve();

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["EEEE-new-5555"]);
    expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(false);
    expect(root.querySelector(".vault-broker-note")?.textContent).toContain("바꿉니다");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });

  it("키 교체 제출 후 다른 화면으로 옮긴 뒤 저장이 실패해도 새 화면의 안내를 덮지 않는다", async () => {
    const records = recordsOf([FIRST]);
    const { store, entered: saveRejected, release } = gatedFailingSaveStore(records);
    release();
    const { root, replies, arm } = await openGatedVault(records, store);

    buttonNamed(root, "키 교체")?.click();
    const accountGate = arm();
    const unhandled = await captureUnhandledRejections(async () => {
      submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
      await accountGate.entered;
      await view(replies, { view: "add", broker: "kiwoom" });
      accountGate.release();
      await saveRejected;
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(unhandled).toHaveLength(0);
  });

  it("키 교체 제출 후 계정 조회 대기 중 다른 계정으로 바뀌면 새 계정의 단일 키를 교체하지 않고 중단한다", async () => {
    const firstId = await idOf(FIRST);
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [firstId] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    const { root, replies, arm } = await openGatedVault(records);

    buttonNamed(root, "키 교체")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;
    accountGate.release(ACCOUNT_B);

    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("계정이 바뀌어"));
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    expect(records.get(ACCOUNT_B)?.keys).toEqual([SECOND]);
    expect(records.get(ACCOUNT_B)?.disabled).toEqual([]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째");
    expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(true);
  });

  it("키 교체를 연 뒤 로그아웃하고 다른 계정으로 로그인해 새로고침 전에 제출해도 새 계정의 기존 키를 덮어쓰지 않는다", async () => {
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    let current: VaultAccountId | null = ACCOUNT_A;
    const { root, replies } = await openVault(records, () => current);
    await view(replies, { view: "keys", broker: "kiwoom" });
    replies.clear();

    buttonNamed(root, "키 교체")?.click();
    expect(root.querySelector(".vault-broker-note")?.textContent).toContain("바꿉니다");

    current = null;
    const clearId = nextCommandId();
    sendToVault({ type: "clear_keys", id: clearId });
    await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === clearId && reply.code === "not_signed_in")).toBe(true));
    const brokerNoteAfterLogout = root.querySelector(".vault-broker-note")?.textContent;

    current = ACCOUNT_B;
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_B)?.keys.map((key) => key.appKey)).toEqual([SECOND.appKey, "EEEE-new-5555"]);
    expect(brokerNoteAfterLogout).not.toContain("바꿉니다");
  });

  it("키 교체 폼을 연 상태에서 다른 탭 방송으로 다른 계정으로 직접 전환되면 폼이 접히고 교체 의도와 안내 문구가 초기화된다", async () => {
    const channel = stubBroadcastChannel();
    try {
      const records = new Map<string, FakeAccountRecords>([
        [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
        [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
      ]);
      let current: VaultAccountId = ACCOUNT_A;
      const { root, replies } = await openVault(records, () => current);
      await view(replies, { view: "keys", broker: "kiwoom" });
      replies.clear();

      buttonNamed(root, "키 교체")?.click();
      expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(false);
      expect(root.querySelector(".vault-broker-note")?.textContent).toContain("바꿉니다");

      current = ACCOUNT_B;
      channel.deliver({ type: "account", account: ACCOUNT_B });
      await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째"));

      expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(true);
      expect(root.querySelector(".vault-broker-note")?.textContent).not.toContain("바꿉니다");

      submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
      await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

      expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
      expect(records.get(ACCOUNT_B)?.keys.map((key) => key.appKey)).toEqual([SECOND.appKey, "EEEE-new-5555"]);
    } finally {
      channel.restore();
    }
  });

  it("삭제 요청 후 계정 조회 대기 중 폼을 새로 열면 삭제 완료 안내가 새 폼을 덮지 않는다", async () => {
    const records = recordsOf([FIRST, SECOND]);
    const { root, replies, arm } = await openGatedVault(records);

    const accountGate = arm();
    deleteKey(root, "삭제");
    await accountGate.entered;

    buttonNamed(root, "키 하나 더 추가")?.click();
    accountGate.release(ACCOUNT_A);
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys).toEqual([SECOND]);
    expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(false);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });
});

describe("금고 화면 key", () => {
  it("같은 증권사 키가 둘이어도 지문이 같은 키 하나만 앱키 앞 4자리와 두 조작으로 보인다", async () => {
    const { root, replies } = await openVault(recordsOf([FIRST, SECOND]));
    await view(replies, { view: "key", key: await idOf(SECOND) });

    expect(root.dataset.view).toBe("key");
    const rows = root.querySelectorAll("ul.vault-keys li");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("BBBB••••");
    expect(root.textContent).not.toContain("AAAA");
    expect(root.textContent).not.toContain("second-2222");
    expect(buttonNamed(root, "새 키로 바꾸기")).toBeDefined();
    expect(buttonNamed(root, "키 삭제")).toBeDefined();
    expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(true);
  });

  it("새 키로 바꾸기는 폼을 펼치고 취소로 접는다. 이름 칸은 지금 이름을 안내하고 계좌번호는 채워 둔다", async () => {
    const { root, replies } = await openVault(recordsOf([FIRST, SECOND]));
    await view(replies, { view: "key", key: await idOf(FIRST) });

    buttonNamed(root, "새 키로 바꾸기")!.click();
    const form = root.querySelector("form.vault-form") as HTMLFormElement;
    expect(form.hidden).toBe(false);
    expect((form.querySelector('[name="label"]') as HTMLInputElement).placeholder).toContain("첫째");
    expect((form.querySelector('[name="accountNo"]') as HTMLInputElement).value).toBe("12345678-01");

    buttonNamed(root, "취소")!.click();
    expect(form.hidden).toBe(true);
  });

  it("교체는 그 자리의 키만 바꾸고 다른 키의 순서와 값은 그대로이며 이름을 비우면 지금 이름을 쓴다", async () => {
    const records = recordsOf([FIRST, SECOND, keyOf("DDDD-fourth-4444", "넷째")]);
    const { root, replies } = await openVault(records);
    const secondId = await idOf(SECOND);
    await view(replies, { view: "key", key: secondId });
    replies.clear();

    buttonNamed(root, "새 키로 바꾸기")!.click();
    submitForm(root, { label: "", appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    const saved = records.get(ACCOUNT_A)!.keys;
    expect(saved).toHaveLength(3);
    expect(saved[0]).toEqual(FIRST);
    expect(saved[1]).toEqual({ broker: "kiwoom", label: "둘째", appKey: "EEEE-new-5555", appSecret: "secret-new" });
    expect(saved[2]!.label).toBe("넷째");
    expect(replies.ofType("changed")[0]).toMatchObject({ reason: "key_saved" });
    await vi.waitFor(() => expect(root.querySelector("ul.vault-keys li")?.textContent).toContain("EEEE••••"));
  });

  it("쓰지 않던 키를 교체하면 새 키도 쓰지 않음으로 남고 다른 키의 표시는 그대로다", async () => {
    const firstId = await idOf(FIRST);
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND], [firstId, secondId]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "key", key: secondId });

    buttonNamed(root, "새 키로 바꾸기")!.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)!.disabled).toEqual([firstId, await idOf({ broker: "kiwoom", appKey: "EEEE-new-5555" })]);
  });

  it("같은 앱키로 시크릿만 바꾸면 쓰지 않음 표시를 지우지 않는다", async () => {
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND], [secondId]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "key", key: secondId });

    buttonNamed(root, "새 키로 바꾸기")!.click();
    submitForm(root, { appKey: SECOND.appKey, appSecret: "secret-rotated" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)!.keys[1]!.appSecret).toBe("secret-rotated");
    expect(records.get(ACCOUNT_A)!.disabled).toEqual([secondId]);
  });

  it("새 앱키가 다른 키와 같으면 저장하지 않고 이유를 보인다", async () => {
    const records = recordsOf([FIRST, SECOND]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "key", key: await idOf(SECOND) });
    replies.clear();

    buttonNamed(root, "새 키로 바꾸기")!.click();
    submitForm(root, { appKey: FIRST.appKey, appSecret: "secret-x" });
    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("같은 앱키"));

    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST, SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("교체에서 저장소 쓰기가 실패하면 안내를 보이고 기존 키와 쓰지 않음 상태를 유지하며 changed와 미처리 예외가 없다", async () => {
    const firstId = await idOf(FIRST);
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND], [firstId, secondId]);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, failingSaveStore(records));
    await view(replies, { view: "key", key: secondId });
    replies.clear();

    buttonNamed(root, "새 키로 바꾸기")!.click();
    const unhandled = await captureUnhandledRejections(async () => {
      submitForm(root, { label: "새 이름", appKey: "EEEE-new-5555", appSecret: "secret-new" });
      await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("저장하지 못했습니다"));
    });

    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST, SECOND]);
    expect(records.get(ACCOUNT_A)!.disabled).toEqual([firstId, secondId]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
    expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(false);
    expect(root.querySelector("ul.vault-keys li")?.textContent).toContain("BBBB••••");
    expect((root.querySelector('input[name="appKey"]') as HTMLInputElement).value).toBe("");
    expect((root.querySelector('input[name="appSecret"]') as HTMLInputElement).value).toBe("");
  });

  it("삭제는 지문이 같은 키만 지우고 그 키의 쓰지 않음 표시만 걷는다", async () => {
    const firstId = await idOf(FIRST);
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND], [firstId, secondId]);
    const { root, replies } = await openVault(records);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    deleteKey(root);
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)!.keys).toEqual([SECOND]);
    expect(records.get(ACCOUNT_A)!.disabled).toEqual([secondId]);
    expect(replies.ofType("changed")[0]).toMatchObject({ reason: "key_removed", status: { keys: 1 } });
  });

  it("키를 지우거나 저장하면 다른 금고 창에 알리기 전에 이 화면에 먼저 알린다", async () => {
    const channel = stubBroadcastChannel();
    try {
      const firstId = await idOf(FIRST);
      const records = recordsOf([FIRST, SECOND], [firstId, await idOf(SECOND)]);
      const { root, replies } = await openVault(records);
      const parentPost = vi.mocked(window.parent.postMessage);
      const order = (reason: string) => {
        const replyAt = parentPost.mock.calls.findIndex((call) => (call[0] as { type: string; reason?: string }).type === "changed" && (call[0] as { reason?: string }).reason === reason);
        const broadcastAt = channel.sent.mock.calls.findIndex((call) => (call[0] as { type: string; reason?: string }).type === "changed" && (call[0] as { reason?: string }).reason === reason);
        return { reply: parentPost.mock.invocationCallOrder[replyAt]!, broadcast: channel.sent.mock.invocationCallOrder[broadcastAt]! };
      };

      await view(replies, { view: "key", key: firstId });
      replies.clear();
      deleteKey(root);
      await vi.waitFor(() => expect(channel.sent).toHaveBeenCalledWith(expect.objectContaining({ type: "changed", reason: "key_removed" })));
      const removed = order("key_removed");
      expect(removed.reply).toBeLessThan(removed.broadcast);

      await view(replies, { view: "add", broker: "kiwoom" });
      replies.clear();
      submitForm(root, { label: "셋째", appKey: "CCCC-third-3333", appSecret: "secret-3" });
      await vi.waitFor(() => expect(channel.sent).toHaveBeenCalledWith(expect.objectContaining({ type: "changed", reason: "key_saved" })));
      const saved = order("key_saved");
      expect(saved.reply).toBeLessThan(saved.broadcast);
    } finally {
      channel.restore();
    }
  });

  it("삭제에서 saveKeys가 실패하면 삭제 실패 안내를 보이고 기존 상태와 미처리 예외 없음을 지킨다", async () => {
    const firstId = await idOf(FIRST);
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND], [firstId, secondId]);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, failingSaveStore(records));
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    const unhandled = await captureUnhandledRejections(async () => {
      deleteKey(root);
      await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("삭제하지 못했습니다"));
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST, SECOND]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId, secondId]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(root.querySelector("ul.vault-keys li")?.textContent).toContain("AAAA••••");
    expect(unhandled).toHaveLength(0);
  });

  it("삭제에서 저장소 열기가 실패하면 삭제 실패 안내를 보이고 기존 상태와 미처리 예외 없음을 지킨다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const store = fakeVaultStore(records);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();
    vi.spyOn(store, "forAccount").mockRejectedValue(new DOMException("storage blocked", "SecurityError"));

    const unhandled = await captureUnhandledRejections(async () => {
      deleteKey(root);
      await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("삭제하지 못했습니다"));
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });

  it("교체를 저장하는 사이 다른 키 화면으로 옮기면 그 화면을 덮지 않는다", async () => {
    const records = recordsOf([FIRST, SECOND]);
    const { root, replies } = await openVault(records);
    const secondId = await idOf(SECOND);
    await view(replies, { view: "key", key: await idOf(FIRST) });
    replies.clear();

    buttonNamed(root, "새 키로 바꾸기")!.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    sendToVault({ type: "view", id: nextCommandId(), view: "key", key: secondId });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)!.keys.map((key) => key.appKey)).toEqual(["EEEE-new-5555", SECOND.appKey]);
    expect(root.querySelector("ul.vault-keys li")?.textContent).toContain("BBBB••••");
    expect(root.textContent).not.toContain("키를 바꿨습니다.");
  });

  it("교체 제출 후 다른 화면을 왕복해 같은 키의 교체 폼을 다시 열어도 새 폼이 접히지 않고 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: FIRST.appKey, appSecret: "secret-rotated" });
    await accountGate.entered;

    await view(replies, { view: "add", broker: "kiwoom" });
    await view(replies, { view: "key", key: firstId });
    buttonNamed(root, "새 키로 바꾸기")?.click();
    const labelInput = root.querySelector<HTMLInputElement>('input[name="label"]');
    expect(labelInput).not.toBeNull();
    labelInput!.value = "다시 연 폼";

    accountGate.release();
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(records.get(ACCOUNT_A)?.keys[0]?.appSecret).toBe("secret-rotated");
    expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(false);
    expect(root.querySelector(".vault-broker-note")?.textContent).toContain("바꿉니다");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(labelInput?.value).toBe("다시 연 폼");
  });

  it.each<{ readonly name: string; readonly badInput: Record<string, string> }>([
    { name: "검증 오류", badInput: { appKey: "", appSecret: "secret-new" } },
    { name: "중복 앱키", badInput: { appKey: FIRST.appKey, appSecret: "secret-dup" } },
  ])("교체 제출 후 폼 세대가 바뀐 뒤 [$name] 발생해도 새 화면의 안내를 덮지 않는다", async ({ badInput }) => {
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND]);
    const keysStore = gatedKeysStore(records);
    const { root, replies, arm } = await openGatedVault(records, keysStore.store, { view: "key", key: secondId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    const keysGate = keysStore.arm(ACCOUNT_A);
    submitForm(root, badInput);
    await accountGate.entered;

    await view(replies, { view: "add", broker: "kiwoom" });
    let digestTail = Promise.resolve();
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementation((algorithm, data) => {
      const pending = digest(algorithm, data);
      digestTail = digestTail.then(() => pending.then(() => {}));
      return pending;
    });
    accountGate.release();
    await keysGate.entered;
    keysGate.release();
    let seen: Promise<void>;
    do {
      seen = digestTail;
      await seen;
      await new Promise((resolve) => setTimeout(resolve, 0));
    } while (digestTail !== seen);

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST, SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(root.dataset.view).toBe("add");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });

  it("교체 저장 뒤 새로고침을 기다리는 사이 다른 화면으로 옮기면 완료 안내가 새 화면을 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const keysStore = gatedKeysStore(records);
    let refreshGate: ReturnType<typeof keysStore.arm> | null = null;
    const store = {
      forAccount: async (account: VaultAccountId) => {
        const scoped = await keysStore.store.forAccount(account);
        const saveKeys = scoped.saveKeys.bind(scoped);
        vi.spyOn(scoped, "saveKeys").mockImplementation(async (next, disabled) => {
          await saveKeys(next, disabled);
          refreshGate = keysStore.arm(ACCOUNT_A);
        });
        return scoped;
      },
    } as typeof keysStore.store;
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    buttonNamed(root, "새 키로 바꾸기")?.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(refreshGate).not.toBeNull());
    await refreshGate!.entered;

    await view(replies, { view: "add", broker: "kiwoom" });
    refreshGate!.release();
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["EEEE-new-5555"]);
    expect(root.dataset.view).toBe("add");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });

  it("교체 저장 직후 새로고침에서 로그아웃되면 완료 안내가 화면을 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    let current: VaultAccountId | null = ACCOUNT_A;
    const store = afterSaveStore(records, () => { current = null; });
    const { root, replies } = await openVault(records, () => current, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    buttonNamed(root, "새 키로 바꾸기")?.click();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(records.get(ACCOUNT_A)?.keys.map((key) => key.appKey)).toEqual(["EEEE-new-5555"]);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });

  it("교체 중 계정 전환 뒤 새로고침을 기다리는 사이 화면이 바뀌면 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    const keysStore = gatedKeysStore(records);
    const { root, replies, arm } = await openGatedVault(records, keysStore.store, { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    const refreshGate = keysStore.arm(ACCOUNT_B);
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;
    accountGate.release(ACCOUNT_B);
    await refreshGate.entered;

    await view(replies, { view: "keys", broker: "kiwoom" });
    refreshGate.release();
    await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("교체 제출 후 계정 조회 대기 중 다른 계정으로 바뀌면 두 계정의 키를 바꾸지 않고 폼을 접으며 계정 전환 안내를 보인다", async () => {
    const firstId = await idOf(FIRST);
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;
    accountGate.release(ACCOUNT_B);

    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("계정이 바뀌어"));
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_B)?.keys).toEqual([SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(root.querySelector<HTMLFormElement>("form.vault-form")?.hidden).toBe(true);
    expect(root.querySelector(".vault-broker-note")?.textContent).not.toContain("바꿉니다");
  });

  it("교체 대상 키가 사라진 뒤 화면이 바뀌면 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;

    records.get(ACCOUNT_A)!.keys = [];
    await view(replies, { view: "keys", broker: "kiwoom" });
    accountGate.release(ACCOUNT_A);
    await vi.waitFor(() => expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("교체 제출 후 계정 조회 대기 중 화면이 바뀐 뒤 로그아웃이 확인되면 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;

    await view(replies, { view: "keys", broker: "kiwoom" });
    accountGate.release(null);
    await vi.waitFor(() => expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("교체 제출 후 계정 조회 대기 중 동시 로그아웃으로 세대가 바뀐 뒤 null이 돌아오면 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm, setAccount } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;

    setAccount(null);
    const clearId = nextCommandId();
    sendToVault({ type: "clear_keys", id: clearId });
    await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === clearId && reply.code === "not_signed_in")).toBe(true));

    accountGate.release(null);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("교체 제출 후 화면이나 세대 변경 없이 로그아웃이 확인되면 저장 거부 안내를 보인다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    buttonNamed(root, "새 키로 바꾸기")?.click();
    const accountGate = arm();
    submitForm(root, { appKey: "EEEE-new-5555", appSecret: "secret-new" });
    await accountGate.entered;

    accountGate.release(null);
    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("로그인 상태를 확인할 수 없어 키를 저장할 수 없습니다."));

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("삭제 요청 후 계정 조회 대기 중 화면이 바뀐 뒤 로그아웃이 확인되면 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    const accountGate = arm();
    deleteKey(root);
    await accountGate.entered;

    await view(replies, { view: "keys", broker: "kiwoom" });
    accountGate.release(null);
    await vi.waitFor(() => expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("삭제 중 계정 전환 뒤 새로고침을 기다리는 사이 화면이 바뀌면 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    const keysStore = gatedKeysStore(records);
    const { root, replies, arm } = await openGatedVault(records, keysStore.store, { view: "key", key: firstId });

    const accountGate = arm();
    const refreshGate = keysStore.arm(ACCOUNT_B);
    deleteKey(root);
    await accountGate.entered;
    accountGate.release(ACCOUNT_B);
    await refreshGate.entered;

    await view(replies, { view: "keys", broker: "kiwoom" });
    refreshGate.release();
    await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_B)?.keys).toEqual([SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("삭제 대상 키가 사라진 뒤 화면이 바뀌면 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { root, replies, arm } = await openGatedVault(records, fakeVaultStore(records), { view: "key", key: firstId });

    const accountGate = arm();
    deleteKey(root);
    await accountGate.entered;

    records.get(ACCOUNT_A)!.keys = [];
    await view(replies, { view: "keys", broker: "kiwoom" });
    accountGate.release(ACCOUNT_A);
    await vi.waitFor(() => expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.dataset.view).toBe("keys");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("삭제 저장소 쓰기 대기 중 다른 화면으로 옮긴 뒤 실패해도 새 화면의 안내를 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { store, entered, release } = gatedFailingSaveStore(records);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    const unhandled = await captureUnhandledRejections(async () => {
      deleteKey(root);
      await entered;
      await view(replies, { view: "add", broker: "kiwoom" });
      release();
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(root.dataset.view).toBe("add");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });

  it("삭제 저장소 쓰기 대기 중 로그아웃으로 키가 비워지면 실패 안내가 화면을 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const { store, entered, release } = gatedFailingSaveStore(records);
    let current: VaultAccountId | null = ACCOUNT_A;
    const { root, replies } = await openVault(records, () => current, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    const unhandled = await captureUnhandledRejections(async () => {
      deleteKey(root);
      await entered;

      current = null;
      const clearId = nextCommandId();
      sendToVault({ type: "clear_keys", id: clearId });
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === clearId && reply.code === "not_signed_in")).toBe(true));

      release();
    });

    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
    expect(replies.ofType("changed")).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });

  it("삭제 저장 뒤 새로고침을 기다리는 사이 다른 화면으로 옮기면 완료 안내가 새 화면을 덮지 않는다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST]);
    const keysStore = gatedKeysStore(records);
    let refreshGate: ReturnType<typeof keysStore.arm> | null = null;
    const store = {
      forAccount: async (account: VaultAccountId) => {
        const scoped = await keysStore.store.forAccount(account);
        const saveKeys = scoped.saveKeys.bind(scoped);
        vi.spyOn(scoped, "saveKeys").mockImplementation(async (next, disabled) => {
          await saveKeys(next, disabled);
          refreshGate = keysStore.arm(ACCOUNT_A);
        });
        return scoped;
      },
    } as typeof keysStore.store;
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    deleteKey(root);
    await vi.waitFor(() => expect(refreshGate).not.toBeNull());
    await refreshGate!.entered;

    await view(replies, { view: "add", broker: "kiwoom" });
    refreshGate!.release();
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys).toEqual([]);
    expect(root.dataset.view).toBe("add");
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });

  it.each<{ readonly name: string; readonly nextAccount: VaultAccountId | null }>([
    { name: "로그아웃", nextAccount: null },
    { name: "다른 계정 전환", nextAccount: ACCOUNT_B },
  ])("삭제 저장 직후 새로고침에서 [$name] 발생 시 완료 안내가 화면을 덮지 않는다", async ({ nextAccount }) => {
    const firstId = await idOf(FIRST);
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);
    let current: VaultAccountId | null = ACCOUNT_A;
    const store = afterSaveStore(records, () => { current = nextAccount; });
    const { root, replies } = await openVault(records, () => current, store);
    await view(replies, { view: "key", key: firstId });
    replies.clear();

    deleteKey(root);
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)?.keys).toEqual([]);
    expect(root.querySelector(".vault-note")?.textContent).toBe("");
  });

  it("칸 안에서 누른 Esc를 앱에 알리고 한글 조합 중이면 알리지 않는다", async () => {
    const { root, replies } = await openVault(recordsOf([FIRST]));
    const input = root.querySelector('input[name="appKey"]')!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(replies.ofType("escape")).toHaveLength(0);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(replies.ofType("escape")).toEqual([{ type: "escape" }]);
  });

  it("없는 지문이면 조작 없이 안내만 보인다", async () => {
    const { root, replies } = await openVault(recordsOf([FIRST]));
    await view(replies, { view: "key", key: await idOf(SECOND) });

    expect(root.querySelector("ul.vault-keys")?.textContent).toBe("키를 찾을 수 없습니다.");
    expect(buttonNamed(root, "새 키로 바꾸기")).toBeUndefined();
    expect(buttonNamed(root, "키 삭제")).toBeUndefined();
    expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(true);
  });

  it("다른 탭이 키를 바꾸면 다시 그려 안내로 바뀌고 펼친 폼은 접힌다", async () => {
    const records = recordsOf([FIRST, SECOND]);
    const { root, vault, replies } = await openVault(records);
    await view(replies, { view: "key", key: await idOf(SECOND) });
    buttonNamed(root, "새 키로 바꾸기")!.click();

    records.get(ACCOUNT_A)!.keys = [FIRST];
    await (vault as unknown as { refresh(broadcast: boolean): Promise<void> }).refresh(false);

    expect(root.querySelector("ul.vault-keys")?.textContent).toBe("키를 찾을 수 없습니다.");
    expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(true);
  });

  it("보는 동안 계정이 바뀌면 교체와 삭제는 하지 않고 새 계정의 목록을 다시 그린다", async () => {
    const records = new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST, SECOND], disabled: [] }],
      [ACCOUNT_B, { keys: [FIRST], disabled: [] }],
    ]);
    let account = ACCOUNT_A;
    const { root, replies } = await openVault(records, () => account);
    await view(replies, { view: "key", key: await idOf(FIRST) });
    replies.clear();

    account = ACCOUNT_B;
    deleteKey(root);
    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("계정이 바뀌어"));

    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST, SECOND]);
    expect(records.get(ACCOUNT_B)!.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("같은 화면을 다시 받아도 펼친 폼을 접지 않고, 다른 키 지문이면 화면을 바꾼다", async () => {
    const { root, replies } = await openVault(recordsOf([FIRST, SECOND]));
    const firstId = await idOf(FIRST);
    await view(replies, { view: "key", key: firstId });
    buttonNamed(root, "새 키로 바꾸기")!.click();

    await view(replies, { view: "key", key: firstId, theme: "light" });
    expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(false);

    await view(replies, { view: "key", key: await idOf(SECOND) });
    expect((root.querySelector("form.vault-form") as HTMLElement).hidden).toBe(true);
    expect(root.querySelector("ul.vault-keys li")?.textContent).toContain("BBBB••••");
  });
});

describe("금고 화면 키 삭제 확인", () => {
  const QUESTION = "이 키를 삭제할까요? 다시 쓰려면 키를 새로 등록해야 합니다.";

  async function openScreen(screen: "key" | "keys", records: Map<string, FakeAccountRecords>, account: () => VaultAccountId | null = () => ACCOUNT_A) {
    const opened = await openVault(records, account);
    await view(opened.replies, screen === "key" ? { view: "key", key: await idOf(FIRST) } : { view: "keys", broker: "kiwoom" });
    opened.replies.clear();
    document.body.append(opened.root);
    return opened;
  }

  let cryptoWorks: () => boolean;
  beforeEach(() => {
    cryptoWorks = watchCryptoWork();
  });
  const pendingRemovalSettled = () => untilIdle(cryptoWorks);

  const twoAccounts = () =>
    new Map<string, FakeAccountRecords>([
      [ACCOUNT_A, { keys: [FIRST], disabled: [] }],
      [ACCOUNT_B, { keys: [SECOND], disabled: [] }],
    ]);

  const screens = [
    { name: "키 상세", screen: "key", opener: "키 삭제" },
    { name: "키 목록", screen: "keys", opener: "삭제" },
  ] as const;

  it.each(screens)("$name 화면의 삭제 단추는 바로 지우지 않고 되묻고 초점을 취소에 둔다", async ({ screen, opener }) => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openScreen(screen, records);

    buttonNamed(root, opener)!.click();

    const group = removalConfirmation(root)!;
    expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).toBe(QUESTION);
    expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["키 삭제", "취소"]);
    expect(document.activeElement).toBe(buttonNamed(group, "취소"));
    await view(replies, { view: screen, ...(screen === "key" ? { key: await idOf(FIRST) } : { broker: "kiwoom" }) });
    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it.each(screens)("$name 화면에서 취소하면 키와 꺼짐 표시가 그대로고 누른 단추로 초점이 돌아온다", async ({ screen, opener }) => {
    const disabled = [await idOf(FIRST)];
    const records = recordsOf([FIRST], [...disabled]);
    const { root, replies } = await openScreen(screen, records);

    buttonNamed(root, opener)!.click();
    buttonNamed(removalConfirmation(root)!, "취소")!.click();

    expect(removalConfirmation(root)).toBeNull();
    expect(document.activeElement).toBe(buttonNamed(root, opener));
    await pendingRemovalSettled();
    expect(records.get(ACCOUNT_A)).toEqual({ keys: [FIRST], disabled });
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("키 목록에서 확인하면 그 키만 지우고 그 키의 꺼짐 표시만 걷는다", async () => {
    const secondId = await idOf(SECOND);
    const records = recordsOf([FIRST, SECOND], [await idOf(FIRST), secondId]);
    const { root, replies } = await openScreen("keys", records);

    deleteKey(root, "삭제");
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));

    expect(records.get(ACCOUNT_A)).toEqual({ keys: [SECOND], disabled: [secondId] });
  });

  it.each(screens)("$name 화면의 확인에서 Esc는 앱에 알리지 않고 취소하며 한글 조합 중에는 그대로 둔다", async ({ screen, opener }) => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openScreen(screen, records);
    buttonNamed(root, opener)!.click();
    const press = (isComposing: boolean) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing }));

    press(true);
    expect(removalConfirmation(root)).not.toBeNull();
    press(false);

    expect(removalConfirmation(root)).toBeNull();
    expect(document.activeElement).toBe(buttonNamed(root, opener));
    await pendingRemovalSettled();
    expect(replies.ofType("escape")).toHaveLength(0);
    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
  });

  it("다른 키 화면으로 옮기면 확인이 취소되고 아무 키도 지우지 않는다", async () => {
    const records = recordsOf([FIRST, SECOND]);
    const { root, replies } = await openScreen("key", records);
    buttonNamed(root, "키 삭제")!.click();

    await view(replies, { view: "key", key: await idOf(SECOND) });

    expect(removalConfirmation(root)).toBeNull();
    expect(buttonNamed(root, "키 삭제")).toBeDefined();
    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST, SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("키 목록에서 다른 증권사 화면으로 옮기면 확인이 취소되고 아무 키도 지우지 않는다", async () => {
    const records = recordsOf([FIRST, SECOND]);
    const { root, replies } = await openScreen("keys", records);
    buttonNamed(root, "삭제")!.click();

    await view(replies, { view: "keys", broker: "toss" });

    expect(removalConfirmation(root)).toBeNull();
    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST, SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("로그인 계정이 바뀌었다는 알림이 오면 확인이 취소되고 두 계정의 키가 그대로다", async () => {
    const channel = stubBroadcastChannel();
    try {
      const records = twoAccounts();
      let account = ACCOUNT_A;
      const { root, replies } = await openScreen("keys", records, () => account);
      buttonNamed(root, "삭제")!.click();

      account = ACCOUNT_B;
      channel.deliver({ type: "account", account: ACCOUNT_B });
      await vi.waitFor(() => expect(root.querySelector("ul.vault-keys")?.textContent).toContain("둘째"));

      expect(removalConfirmation(root)).toBeNull();
      expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
      expect(records.get(ACCOUNT_B)!.keys).toEqual([SECOND]);
      expect(replies.ofType("changed")).toHaveLength(0);
    } finally {
      channel.restore();
    }
  });

  it("금고가 모르는 사이 계정이 바뀐 뒤 확인해도 두 계정의 키가 그대로다", async () => {
    const records = twoAccounts();
    let account = ACCOUNT_A;
    const { root, replies } = await openScreen("keys", records, () => account);

    account = ACCOUNT_B;
    deleteKey(root, "삭제");
    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("계정이 바뀌어"));

    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_B)!.keys).toEqual([SECOND]);
    expect(replies.ofType("changed")).toHaveLength(0);
  });

  it("지우지 못하면 원래 단추로 돌아와 초점을 두고 안내를 보인다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, failingSaveStore(records));
    await view(replies, { view: "keys", broker: "kiwoom" });
    document.body.append(root);

    deleteKey(root, "삭제");
    await vi.waitFor(() => expect(root.querySelector(".vault-note")?.textContent).toContain("삭제하지 못했습니다"));

    expect(removalConfirmation(root)).toBeNull();
    expect(document.activeElement).toBe(buttonNamed(root, "삭제"));
    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
  });
});

describe("금고 문서 색상과 높이", () => {
  it("view의 theme을 받으면 문서의 data-theme을 맞춘다", async () => {
    const { replies } = await openVault(recordsOf([]));
    await view(replies, { view: "list", theme: "light" });
    expect(document.documentElement.dataset.theme).toBe("light");
    await view(replies, { view: "list", theme: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("내용 상자를 잰 올림 정수를 바뀔 때만 알리고 4000을 넘기지 않는다", async () => {
    let observe: () => void = () => {};
    let measured = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observe = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const replies = spyOnVaultReplies();
    const root = document.createElement("div");
    vi.spyOn(root, "getBoundingClientRect").mockImplementation(() => ({ height: measured }) as DOMRect);
    await new Vault(vaultConfig(), fakeVaultStore(recordsOf([])), root, false, async () => ACCOUNT_A).start();
    replies.clear();

    for (const next of [320.2, 320.2, 321, 9000]) {
      measured = next;
      observe();
    }

    expect(replies.ofType("height")).toEqual([
      { type: "height", px: 321 },
      { type: "height", px: 4000 },
    ]);
  });

  it("저장을 알리기 전에 저장한 뒤의 높이를 먼저 알린다", async () => {
    const { root, replies } = await openVault(recordsOf([]));
    await view(replies, { view: "add", broker: "kiwoom" });
    vi.spyOn(root, "getBoundingClientRect").mockImplementation(() => ({ height: root.textContent!.includes("저장했습니다") ? 124 : 300 }) as DOMRect);
    replies.clear();
    submitForm(root, { appKey: "AAAA-first-1111", appSecret: "secret-one" });
    await vi.waitFor(() => expect(replies.ofType("changed")).toHaveLength(1));
    const order = replies.all().map((reply) => (reply.type === "height" ? (reply as unknown as { px: number }).px : reply.type));
    expect(order.slice(order.indexOf("changed") - 1, order.indexOf("changed") + 1)).toEqual([124, "changed"]);
  });
});

describe("금고 동기화 복원", () => {
  const SYNC_PASSWORD = "합성-비밀번호-하늘-바다";

  async function submitSyncPassword(root: HTMLElement, password: string): Promise<void> {
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>("section.vault-sync")?.hidden).toBe(false));
    const input = root.querySelector<HTMLInputElement>('section.vault-sync input[type="password"]');
    expect(input).not.toBeNull();
    input!.value = password;
    root.querySelector("section.vault-sync form")?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  }

  it("sync_open에서 saveKeys가 실패하면 storage_failed로 답하고 기존 상태와 미처리 예외 없음을 지킨다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const blob = await sealKeys([SECOND], SYNC_PASSWORD, ACCOUNT_A, 1);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, failingSaveStore(records));
    replies.clear();
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_open", id, blob });
      await submitSyncPassword(root, SYNC_PASSWORD);
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 10_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({ type: "failed", id, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } });
    expect(replies.ofType("result").some((reply) => reply.id === id)).toBe(false);
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    expect(root.querySelector(".vault-note")?.textContent).toContain("저장하지 못했습니다");
    expect(unhandled).toHaveLength(0);
  }, 30_000);

  it("sync_open으로 합친 키가 한도를 넘으면 이 기기의 키를 남기고 too_many_keys로 답한다", async () => {
    const stored = Array.from({ length: 10 }, (_, index) => keyOf(`APP-${index}`, `키 ${index}`));
    const records = recordsOf([...stored]);
    const blob = await sealKeys([SECOND], SYNC_PASSWORD, ACCOUNT_A, 1);
    const { root, replies } = await openVault(records);
    const id = nextCommandId();
    sendToVault({ type: "sync_open", id, blob });
    await submitSyncPassword(root, SYNC_PASSWORD);
    await vi.waitFor(() => expect(replies.ofType("failed")).toContainEqual(expect.objectContaining({ id, code: "too_many_keys" })), { timeout: 10_000 });
    expect(records.get(ACCOUNT_A)?.keys).toEqual(stored);
    expect(root.querySelector(".vault-note")?.textContent).toContain("쓰지 않는 키를 지운 뒤");
  }, 30_000);

  it("sync_open에서 저장소 열기가 실패하면 storage_failed로 답하고 기존 상태와 미처리 예외 없음을 지킨다", async () => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const blob = await sealKeys([SECOND], SYNC_PASSWORD, ACCOUNT_A, 1);
    const store = fakeVaultStore(records);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    replies.clear();
    vi.spyOn(store, "forAccount").mockRejectedValue(new DOMException("storage blocked", "SecurityError"));
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_open", id, blob });
      await submitSyncPassword(root, SYNC_PASSWORD);
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 10_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({ type: "failed", id, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } });
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    expect(root.querySelector(".vault-note")?.textContent).toContain("저장하지 못했습니다");
    expect(unhandled).toHaveLength(0);
  }, 30_000);

  it.each(["deriveKey", "importKey"] as const)("sync_open에서 %s가 거부되면 open_failed와 실패 안내를 보이고 미처리 예외 없음을 지킨다", async (method) => {
    const firstId = await idOf(FIRST);
    const records = recordsOf([FIRST], [firstId]);
    const blob = await sealKeys([SECOND], SYNC_PASSWORD, ACCOUNT_A, 1);
    const { root, replies } = await openVault(records);
    replies.clear();
    vi.spyOn(crypto.subtle, method).mockRejectedValue(new DOMException(`${method} failed`, "OperationError"));
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_open", id, blob });
      await submitSyncPassword(root, SYNC_PASSWORD);
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 2_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({
      type: "failed",
      id,
      code: "open_failed",
      status: { keys: 1, brokers: [], connected: false },
    });
    expect(replies.ofType("result").some((reply) => reply.id === id)).toBe(false);
    expect(records.get(ACCOUNT_A)?.keys).toEqual([FIRST]);
    expect(records.get(ACCOUNT_A)?.disabled).toEqual([firstId]);
    const note = root.querySelector(".vault-note")?.textContent ?? "";
    expect(note).not.toBe("암호문을 푸는 중입니다.");
    expect(note).toContain("암호문을 풀지 못했습니다");
    expect(unhandled).toHaveLength(0);
  }, 30_000);
});

describe("금고 동기화 암호화", () => {
  const SYNC_PASSWORD = "합성-비밀번호-하늘-바다";

  async function submitSealPassword(root: HTMLElement, password: string): Promise<void> {
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>("section.vault-sync")?.hidden).toBe(false));
    const [passwordInput, confirmInput] = [...root.querySelectorAll<HTMLInputElement>('section.vault-sync input[type="password"]')];
    expect(passwordInput).toBeDefined();
    expect(confirmInput).toBeDefined();
    passwordInput!.value = password;
    confirmInput!.value = password;
    root.querySelector("section.vault-sync form")?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  }

  it("sync_seal에서 저장소 열기가 실패하면 비밀번호를 묻지 않고 storage_failed와 미처리 예외 없음을 지킨다", async () => {
    const records = recordsOf([FIRST]);
    const store = fakeVaultStore(records);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    replies.clear();
    vi.spyOn(store, "forAccount").mockRejectedValue(new DOMException("storage blocked", "SecurityError"));
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_seal", id, version: 1 });
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 2_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({ type: "failed", id, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } });
    expect(replies.ofType("prompt")).toHaveLength(0);
    expect(replies.ofType("sync_sealed")).toHaveLength(0);
    expect(root.querySelector(".vault-note")?.textContent).toContain("불러오지 못했습니다");
    expect(unhandled).toHaveLength(0);
  });

  it("sync_seal에서 비밀번호 입력 전 keys 읽기가 실패하면 storage_failed와 미처리 예외 없음을 지킨다", async () => {
    const records = recordsOf([FIRST]);
    const store = fakeVaultStore(records);
    const forAccount = store.forAccount.bind(store);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    replies.clear();
    vi.spyOn(store, "forAccount").mockImplementation(async (account) => {
      const scoped = await forAccount(account);
      vi.spyOn(scoped, "keys").mockRejectedValue(new DOMException("read failed", "UnknownError"));
      return scoped;
    });
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_seal", id, version: 1 });
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 2_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({ type: "failed", id, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } });
    expect(replies.ofType("prompt")).toHaveLength(0);
    expect(replies.ofType("sync_sealed")).toHaveLength(0);
    expect(root.querySelector(".vault-note")?.textContent).toContain("불러오지 못했습니다");
    expect(unhandled).toHaveLength(0);
  });

  it("sync_seal에서 비밀번호 입력 후 keys 재읽기가 실패하면 storage_failed와 미처리 예외 없음을 지킨다", async () => {
    const records = recordsOf([FIRST]);
    const store = fakeVaultStore(records);
    const forAccount = store.forAccount.bind(store);
    const { root, replies } = await openVault(records, () => ACCOUNT_A, store);
    replies.clear();
    vi.spyOn(store, "forAccount").mockImplementation(async (account) => {
      const scoped = await forAccount(account);
      const readKeys = scoped.keys.bind(scoped);
      let calls = 0;
      vi.spyOn(scoped, "keys").mockImplementation(() => {
        calls += 1;
        return calls === 1 ? readKeys() : Promise.reject(new DOMException("read failed", "UnknownError"));
      });
      return scoped;
    });
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_seal", id, version: 1 });
      await submitSealPassword(root, SYNC_PASSWORD);
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 2_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({ type: "failed", id, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } });
    expect(replies.ofType("sync_sealed")).toHaveLength(0);
    expect(root.querySelector(".vault-note")?.textContent).toContain("불러오지 못했습니다");
    expect(unhandled).toHaveLength(0);
  });

  it("sync_seal에서 sealKeys가 거부되면 seal_failed와 암호화 실패 안내를 보이고 미처리 예외 없음을 지킨다", async () => {
    const records = recordsOf([FIRST]);
    const { root, replies } = await openVault(records);
    replies.clear();
    vi.spyOn(crypto.subtle, "deriveKey").mockRejectedValue(new DOMException("encrypt failed", "OperationError"));
    const id = nextCommandId();

    const unhandled = await captureUnhandledRejections(async () => {
      sendToVault({ type: "sync_seal", id, version: 1 });
      await submitSealPassword(root, SYNC_PASSWORD);
      await vi.waitFor(() => expect(replies.ofType("failed").some((reply) => reply.id === id)).toBe(true), { timeout: 2_000 });
    });

    expect(replies.ofType("failed")).toContainEqual({ type: "failed", id, code: "seal_failed", status: { keys: 1, brokers: [], connected: false } });
    expect(replies.ofType("sync_sealed")).toHaveLength(0);
    expect(root.querySelector(".vault-note")?.textContent).toContain("암호화하지 못했습니다");
    expect(unhandled).toHaveLength(0);
  });
});
