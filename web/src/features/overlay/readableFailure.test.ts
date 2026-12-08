import { expect, test } from "vitest";
import { hasInternalAddress, readableFailure } from "./readableFailure";

test.each([
  "error sending request for url (http://127.0.0.1:9100/api/rankings)",
  "Unconfigured API fixture: GET /api/themes",
  "connect ECONNREFUSED 10.0.0.4:8787",
  "localhost 연결이 거부되었습니다",
  "wss://tikk.example.com/ws 닫힘",
  "api.example.com 응답 없음",
])("내부 주소가 든 문장은 대신 읽을 수 있는 문장을 보인다: %s", (message) => {
  expect(hasInternalAddress(message)).toBe(true);
  expect(readableFailure(message)).toBe("자료를 불러오지 못했습니다");
});

test("사람이 읽는 앞머리가 있으면 앞머리만 남긴다", () => {
  expect(readableFailure("저장소 상태를 읽지 못했습니다: GET /api/screener/status")).toBe("저장소 상태를 읽지 못했습니다");
  expect(readableFailure("순위를 받지 못했습니다. error sending request for url (http://127.0.0.1:9100/api/rankings)")).toBe("순위를 받지 못했습니다.");
});

test.each([
  "종목을 찾지 못했습니다. 다시 시도해 보세요.",
  "서버 응답을 읽지 못했습니다 (HTTP 502)",
  "거래대금 1.5억 이상 · 09:00/15:30",
  "주문·계좌 요청이 안 되면 잠시 뒤 다시 시도하세요",
  "버전 0.1.0 파일 data/vally.db를 읽지 못했습니다",
])("주소가 없는 문장은 그대로 보인다: %s", (message) => {
  expect(readableFailure(message)).toBe(message);
});
