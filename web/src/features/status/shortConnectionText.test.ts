import { expect, test } from "vitest";
import { shortConnectionText } from "./ConnectionIndicator";
import type { ConnectionView } from "./connectionView";

const red = (text: string): ConnectionView => ({ tone: "red", pulse: null, recovered: false, text, brief: "", action: null });

test.each([
  ["콜론 앞 머리말만 남긴다", "키 확인 필요: 시스템 설정에서 확인하세요", "키 확인 필요"],
  ["사유 없는 실패는 첫 문장만 남긴다", "시세에 연결하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요", "시세에 연결하지 못했습니다"],
  ["시각의 콜론은 자르지 않는다", "시세에 다시 연결하는 중 (09:00:00부터)", "시세에 다시 연결하는 중 (09:00:00부터)"],
])("폰 줄임 문구: %s", (_name, text, expected) => {
  expect(shortConnectionText(red(text))).toBe(expected);
});

test("위험색이 아니면 문장을 줄이지 않는다", () => {
  expect(shortConnectionText({ ...red("시세 연결에 닿지 못했습니다: 네트워크를 확인하세요"), tone: "amber" })).toBe("시세 연결에 닿지 못했습니다: 네트워크를 확인하세요");
});
