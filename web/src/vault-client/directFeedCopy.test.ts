import { expect, test } from "vitest";
import { FORBIDDEN_PUBLIC_COPY_TERMS } from "../lib/publicCopy";
import {
  DIRECT_TEXTS,
  FORBIDDEN_WORDS,
  KIWOOM_SEAT_TEXTS,
  laneSeatsText,
  ownerText,
  seatOverflowText,
  seatUsageText,
} from "./directFeedCopy";

const NON_KIWOOM_FORBIDDEN = new RegExp(FORBIDDEN_PUBLIC_COPY_TERMS.filter((term) => term !== "키움").join("|"));

test("새 문구 어디에도 증권사 이름·코드·점검·장애 표현이 없다", () => {
  expect(DIRECT_TEXTS.length).toBeGreaterThan(30);
  for (const text of DIRECT_TEXTS) expect(text, text).not.toMatch(FORBIDDEN_WORDS);
  for (const text of KIWOOM_SEAT_TEXTS) expect(text, text).not.toMatch(NON_KIWOOM_FORBIDDEN);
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

test("실시간 종목 수 문구는 계좌 수에 198을 곱한다", () => {
  expect(laneSeatsText(198)).toBe("실시간 198종목");
  expect(seatUsageText(12, 1)).toBe("12 / 198종목 사용 중");
  expect(seatOverflowText(2)).toBe("실시간은 396종목까지입니다. 키움 계좌를 더 연결하면 늘어납니다");
});
