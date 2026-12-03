import { describe, expect, test } from "vitest";
import { checkKeyPairShape, checkSingleKeyShape, defaultVaultKeyLabel, stripKeyPrefix, trimKeyInput } from "./keyShape";

const VALID_KEY = "FAKEAPPKEY0123456789";
const VALID_SECRET = "FAKESECRET0123456789";

describe("키 형식 검사", () => {
  test("앞뒤 공백과 줄바꿈을 잘라내고 잘랐는지 알린다", () => {
    expect(trimKeyInput(`  ${VALID_KEY}\n `)).toEqual({ value: VALID_KEY, trimmed: true });
    expect(trimKeyInput(VALID_KEY)).toEqual({ value: VALID_KEY, trimmed: false });
  });

  test("정상 길이의 영숫자 키는 경고가 없다", () => {
    expect(checkSingleKeyShape(VALID_KEY)).toBeNull();
    expect(checkSingleKeyShape("")).toBeNull();
    expect(checkSingleKeyShape("   ")).toBeNull();
    expect(checkKeyPairShape(VALID_KEY, VALID_SECRET)).toEqual({ appKey: null, appSecret: null });
  });

  test("appkey:·secretkey= 같은 이름표가 붙으면 떼기를 제안한다", () => {
    expect(stripKeyPrefix(`appkey: ${VALID_KEY}`)).toBe(VALID_KEY);
    expect(stripKeyPrefix(`Secret Key=${VALID_SECRET}`)).toBe(VALID_SECRET);
    expect(stripKeyPrefix(VALID_KEY)).toBeNull();
    expect(checkSingleKeyShape(`appkey: ${VALID_KEY}`)).toEqual({
      severity: "warning",
      code: "prefix_label",
      message: "이름표(appkey: 등)가 함께 붙었습니다. 값만 남기세요",
      suggestedValue: VALID_KEY,
    });
    expect(checkSingleKeyShape("secretkey:")).toEqual({
      severity: "warning",
      code: "prefix_label",
      message: "이름표(appkey: 등)가 함께 붙었습니다. 값만 남기세요",
    });
  });

  test("한글·가운데 공백·따옴표는 오류로 알린다", () => {
    expect(checkSingleKeyShape("앱키1234567890123456")).toMatchObject({ severity: "error", code: "korean" });
    expect(checkSingleKeyShape("FAKEAPPKEY 01234567")).toMatchObject({ severity: "error", code: "whitespace_or_quote" });
    expect(checkSingleKeyShape('"FAKEAPPKEY01234567"')).toMatchObject({ severity: "error", code: "whitespace_or_quote" });
    expect(checkSingleKeyShape("'FAKEAPPKEY01234567'")).toMatchObject({ severity: "error", code: "whitespace_or_quote" });
    expect(checkSingleKeyShape("`FAKEAPPKEY01234567`")).toMatchObject({ severity: "error", code: "whitespace_or_quote" });
  });

  test("16자 미만은 일부만 복사됐을 수 있다고 경고한다", () => {
    expect(checkSingleKeyShape("SHORTKEY12345")).toEqual({
      severity: "warning",
      code: "too_short",
      message: "일부만 복사됐을 수 있습니다",
    });
    expect(checkSingleKeyShape("0123456789abcdef")).toBeNull();
  });

  test("앱키와 시크릿이 같으면 시크릿에 오류를 알린다", () => {
    expect(checkKeyPairShape(VALID_KEY, ` ${VALID_KEY} `)).toEqual({
      appKey: null,
      appSecret: {
        severity: "error",
        code: "same_as_app_key",
        message: "앱키와 시크릿을 같은 값으로 넣었습니다",
      },
    });
  });

  test("비어 있는 별칭의 기본값은 겹치지 않게 번호를 붙인다", () => {
    expect(defaultVaultKeyLabel([], "kiwoom")).toBe("키움 1");
    expect(defaultVaultKeyLabel(["키움 1", "키움 3"], "kiwoom")).toBe("키움 2");
    expect(defaultVaultKeyLabel(["한투 1"], "kis")).toBe("한투 2");
  });
});
