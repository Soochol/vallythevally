// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { changeKeys, type KeyChange, MAX_KEYS } from "./keyChanges";
import type { StoredKey } from "./store";
import { ACCOUNT_A, ACCOUNT_B, failingSaveStore, fakeVaultStore, idOf, keyOf, recordsOf } from "./vaultFake.testkit";

const FIRST = keyOf("APP-FIRST", "주계좌");
const SECOND = keyOf("APP-SECOND", "둘째");
const KIS = keyOf("APP-KIS", "한투", { broker: "kis", accountNo: "12345678-01" });
const manyKeys = (count: number): StoredKey[] => Array.from({ length: count }, (_, index) => keyOf(`APP-${index}`, `키 ${index}`));

function vaultWith(keys: StoredKey[], disabled: string[] = []) {
  const records = recordsOf(keys, disabled);
  const own = records.get(ACCOUNT_A)!;
  return { own, records, change: (change: KeyChange) => changeKeys(fakeVaultStore(records), ACCOUNT_A, change) };
}

const add = (key: StoredKey, replacesOnlyKey = false): KeyChange => ({ kind: "add", key, replacesOnlyKey });

describe("changeKeys", () => {
  test("이름을 비운 키는 증권사 이름과 번호로 저장한다", async () => {
    const { own, change } = vaultWith([]);
    expect(await change(add({ ...FIRST, label: "" }))).toMatchObject({ kind: "saved" });
    expect(own.keys).toEqual([{ ...FIRST, label: "키움 1" }]);
  });

  test("같은 앱키를 다시 넣으면 앞의 키를 덮고 다른 계정은 건드리지 않는다", async () => {
    const { own, records, change } = vaultWith([FIRST, SECOND]);
    records.set(ACCOUNT_B, { keys: [FIRST], disabled: [] });
    await change(add({ ...FIRST, appSecret: "새 시크릿" }));
    expect(own.keys).toEqual([SECOND, { ...FIRST, appSecret: "새 시크릿" }]);
    expect(records.get(ACCOUNT_B)!.keys).toEqual([FIRST]);
  });

  test("하나뿐인 증권사 키를 바꾸면 끈 상태를 새 키가 이어받는다", async () => {
    const { own, change } = vaultWith([FIRST, KIS], [await idOf(FIRST)]);
    await change(add(SECOND, true));
    expect(own.keys).toEqual([KIS, SECOND]);
    expect(own.disabled).toEqual([await idOf(SECOND)]);
  });

  test("같은 증권사 키가 둘이면 바꾸기로 넣어도 둘 다 남긴다", async () => {
    const { own, change } = vaultWith([FIRST, SECOND]);
    const third = keyOf("APP-THIRD", "셋째");
    await change(add(third, true));
    expect(own.keys).toEqual([FIRST, SECOND, third]);
  });

  test("가득 찬 금고는 새 키를 거절하고 이미 있는 키의 새 값은 받는다", async () => {
    const stored = manyKeys(MAX_KEYS);
    const { own, change } = vaultWith(stored);
    expect(await change(add(FIRST))).toEqual({ kind: "full" });
    expect(own.keys).toEqual(stored);
    expect(await change(add({ ...stored[0]!, appSecret: "새 시크릿" }))).toMatchObject({ kind: "saved" });
    expect(own.keys).toHaveLength(MAX_KEYS);
  });

  test("되살릴 키를 더해 한도를 넘으면 이 기기의 키를 지우지 않고 거절한다", async () => {
    const stored = manyKeys(MAX_KEYS - 1);
    const { own, change } = vaultWith(stored);
    expect(await change({ kind: "restore", keys: [FIRST, SECOND] })).toEqual({ kind: "full" });
    expect(own.keys).toEqual(stored);
    expect(await change({ kind: "restore", keys: [FIRST, stored[0]!] })).toMatchObject({ kind: "saved" });
    expect(own.keys).toEqual([...stored.slice(1), FIRST, stored[0]]);
  });

  test("고른 키만 제자리에서 바꾸고 증권사와 비운 이름을 지킨다", async () => {
    const { own, change } = vaultWith([FIRST, KIS], [await idOf(KIS)]);
    const next = { ...KIS, broker: "kiwoom" as const, label: "", appKey: "APP-KIS-2" };
    const saved = { ...KIS, appKey: "APP-KIS-2" };
    expect(await change({ kind: "replace", id: await idOf(KIS), key: next })).toEqual({ kind: "saved", replacedBy: await idOf(saved) });
    expect(own.keys).toEqual([FIRST, saved]);
    expect(own.disabled).toEqual([await idOf(saved)]);
  });

  test("다른 키와 같은 앱키로는 바꾸지 않는다", async () => {
    const { own, change } = vaultWith([FIRST, SECOND]);
    expect(await change({ kind: "replace", id: await idOf(FIRST), key: SECOND })).toEqual({ kind: "duplicate" });
    expect(own.keys).toEqual([FIRST, SECOND]);
  });

  test("지우면 끈 상태도 함께 지우고, 없는 키는 없다고 답한다", async () => {
    const id = await idOf(FIRST);
    const { own, change } = vaultWith([FIRST, SECOND], [id]);
    expect(await change({ kind: "remove", id })).toMatchObject({ kind: "saved" });
    expect(own).toEqual({ keys: [SECOND], disabled: [] });
    expect(await change({ kind: "remove", id })).toEqual({ kind: "missing" });
    expect(await change({ kind: "replace", id, key: FIRST })).toEqual({ kind: "missing" });
  });

  test.each([
    ["이름이 길다", { ...FIRST, label: "가".repeat(21) }, "20자"],
    ["시크릿이 없다", { ...FIRST, appSecret: "" }, "시크릿"],
    ["계좌번호 모양이 다르다", { ...KIS, accountNo: "123" }, "계좌번호"],
  ])("%s", async (_name, key, problem) => {
    const { own, change } = vaultWith([]);
    expect(await change(add(key))).toMatchObject({ kind: "invalid", problem: expect.stringContaining(problem) });
    expect(own.keys).toEqual([]);
  });

  test("저장소를 열거나 쓰지 못하면 storage_failed로 답한다", async () => {
    const records = recordsOf([FIRST]);
    expect(await changeKeys(failingSaveStore(records), ACCOUNT_A, add(SECOND))).toEqual({ kind: "storage_failed" });
    const closed = fakeVaultStore(records);
    vi.spyOn(closed, "forAccount").mockRejectedValue(new DOMException("storage blocked", "SecurityError"));
    expect(await changeKeys(closed, ACCOUNT_A, add(SECOND))).toEqual({ kind: "storage_failed" });
    expect(records.get(ACCOUNT_A)!.keys).toEqual([FIRST]);
  });
});
