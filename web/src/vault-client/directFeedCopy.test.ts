import { expect, test } from "vitest";
import { DIRECT_TEXTS, FORBIDDEN_WORDS, ownerText, seatChipText, seatOverflowText } from "./directFeedCopy";

test("새 문구 어디에도 증권사 이름·코드·점검·장애 표현이 없다", () => {
  expect(DIRECT_TEXTS.length).toBeGreaterThan(30);
  for (const text of DIRECT_TEXTS) expect(text, text).not.toMatch(FORBIDDEN_WORDS);
});

test("키 주인 문구는 같은 계정이면 모든 자리를 중립 이름과 시각으로, 다른 계정이면 자리를 보이지 않는다", () => {
  const sinceMs = Date.parse("2026-12-06T10:05:00+09:00");
  expect(ownerText("elsewhere", { place: "app", sinceMs })).toBe("이 키를 다른 곳에서 쓰고 있습니다(앱, 12월 6일 10:05 부터)");
  expect(ownerText("elsewhere", { place: "web" })).toBe("이 키를 다른 곳에서 쓰고 있습니다(다른 브라우저)");
  expect(ownerText("elsewhere", { place: "gateway", sinceMs })).toBe("이 키를 다른 곳에서 쓰고 있습니다(다른 기기, 12월 6일 10:05 부터)");
  expect(ownerText("elsewhere", { place: "gateway" })).toBe("이 키를 다른 곳에서 쓰고 있습니다(다른 기기)");
  expect(ownerText("elsewhere", null)).toBe("이 키를 다른 곳에서 쓰고 있습니다");
  expect(ownerText("taken_over", { place: "app" })).toBe("다른 곳에서 이 키를 가져가 이 기기에서는 쓰지 않습니다");
});

test("자리 문구는 계좌 수에 198을 곱한다", () => {
  expect(seatChipText(2)).toBe("실시간 · 계좌 2개 · 198×2");
  expect(seatOverflowText(2)).toBe("실시간은 396종목까지입니다. 같은 증권사 키를 더하면 늘어납니다");
});
