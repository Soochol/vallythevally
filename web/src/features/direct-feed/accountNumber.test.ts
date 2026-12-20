import { expect, test } from "vitest";
import { fullAccount, maskedAccount } from "./accountNumber";

test("가린 계좌번호의 두 자리는 사용자가 아는 8자리의 끝이고 상품 구분 두 자리가 아니다", () => {
  expect(maskedAccount("5012345611")).toBe("****-**56");
  expect(maskedAccount("12345678-01")).toBe("****-**78");
});

test("전체 계좌번호는 키움이 4-4, 한투가 8-2, 토스가 원래 숫자를 유지한다", () => {
  expect(fullAccount("kiwoom", "5012345611")).toBe("5012-3456");
  expect(fullAccount("kiwoom", "1234-5678")).toBe("1234-5678");
  expect(fullAccount("kis", "1234567801")).toBe("12345678-01");
  expect(fullAccount("kis", "12345678-01")).toBe("12345678-01");
  expect(fullAccount("toss", "12345678901")).toBe("12345678901");
  expect(fullAccount("toss", "123-45-678901")).toBe("123-45-678901");
});
