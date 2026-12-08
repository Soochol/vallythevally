import { expect, test } from "vitest";
import { FORBIDDEN_PUBLIC_COPY, findPublicCopyViolations } from "../../lib/publicCopy";
import { ORDER_LOCK_TEXT } from "../order/orderAccount";
import { UNRESOLVED_TEXTS } from "../order/unresolvedText";
import { PORTFOLIO_TEXTS } from "../portfolio/connection";
import { BACK_TO_TODAY_TEXT, PAST_UNAVAILABLE_DETAIL_TEXT, PAST_UNAVAILABLE_TEXT, pastLimitText, TODAY_ONLY_TEXT } from "../journal-page/TodayOnlyNotice";
import { DIRECT_TEXTS, FORBIDDEN_WORDS } from "./copy";

const ALL_DIRECT_TEXTS: readonly (readonly [string, readonly string[]])[] = [
  ["직결 키·자리·IP", DIRECT_TEXTS],
  ["결과 모름", UNRESOLVED_TEXTS],
  ["계좌 모아보기", PORTFOLIO_TEXTS],
  ["오늘만 안내", [TODAY_ONLY_TEXT, BACK_TO_TODAY_TEXT, PAST_UNAVAILABLE_TEXT, PAST_UNAVAILABLE_DETAIL_TEXT, pastLimitText("2026-08-21")]],
  ["주문 잠금", [ORDER_LOCK_TEXT]],
];

test("직결 화면의 모든 문구에는 증권사 이름·코드·원문·점검·장애·게이트웨이 표현이 없다", () => {
  for (const [group, texts] of ALL_DIRECT_TEXTS) {
    expect(texts.length, group).toBeGreaterThan(0);
  }
  expect(findPublicCopyViolations(ALL_DIRECT_TEXTS)).toEqual([]);
});

test("직결 문구의 금지 낱말 목록은 공용 정의를 그대로 쓴다", () => {
  expect(FORBIDDEN_WORDS).toBe(FORBIDDEN_PUBLIC_COPY);
});

test("기간 체결 안내는 정해진 문구 그대로다", () => {
  expect(TODAY_ONLY_TEXT).toBe("이 계좌의 체결 내역은 오늘 것만 볼 수 있습니다");
});
