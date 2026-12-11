import { expect, test } from "vitest";
import { hasInternalAddress, readableFailure } from "./readableFailure";

const FALLBACK = "자료를 불러오지 못했습니다";

test.each([
  "error sending request for url (http://127.0.0.1:9100/api/rankings)",
  "Unconfigured API fixture: GET /api/themes",
  "connect ECONNREFUSED 10.0.0.4:8787",
  "connect ECONNREFUSED [::1]:9100",
  "connect ECONNREFUSED server-pc:8787",
  "failed to open /run/user/1000/vally/screener-query.sock",
  "failed to open C:\\Users\\dev\\vally\\data.db",
  "file:///var/lib/vally/data.db 읽기 실패",
  "닫힘 wss://tikk.example.com/ws",
  "request to svc.internal failed",
  "request to svc.dev failed",
  "request to svc.org failed",
  "request to svc.app failed",
  "localhost 연결이 거부되었습니다 닫힘",
  "api.example.com 닫힘",
])("내부 주소가 든 문장은 주소를 알아본다: %s", (message) => {
  expect(hasInternalAddress(message)).toBe(true);
  expect(readableFailure(message)).not.toMatch(/https?:|file:|::1|8787|9100|\/run\/|C:|\.internal|\.dev|\.org|\.app|\/api\/|localhost/);
});

test.each([
  "error sending request for url (http://127.0.0.1:9100/api/rankings)",
  "Unconfigured API fixture: GET /api/themes",
  "connect ECONNREFUSED 10.0.0.4:8787",
  "connect ECONNREFUSED [::1]:9100",
  "connect ECONNREFUSED server-pc:8787",
  "failed to open C:\\Users\\dev\\vally\\data.db",
  "request to svc.internal failed",
  "wss://tikk.example.com/ws 닫힘",
])("살릴 문장이 없으면 대체 문구를 보인다: %s", (message) => {
  expect(readableFailure(message)).toBe(FALLBACK);
});

test("실제 서버 문장에서 소켓 경로를 빼고 설명을 살린다", () => {
  expect(readableFailure("조회 풀 소켓(/run/user/1000/vally/screener-query.sock)에 연결하지 못했습니다: No such file or directory (os error 2)")).toBe("조회 풀 소켓에 연결하지 못했습니다");
});

test("주소가 앞에 와도 한국어 설명을 살린다", () => {
  expect(readableFailure("GET /api/x: 서버가 응답하지 않습니다")).toBe("서버가 응답하지 않습니다");
  expect(readableFailure("localhost 연결이 거부되었습니다")).toBe("연결이 거부되었습니다");
  expect(readableFailure("api.example.com 응답 없음")).toBe("응답 없음");
  expect(readableFailure("[::1]:9100 서버가 응답하지 않습니다")).toBe("서버가 응답하지 않습니다");
  expect(readableFailure("server-pc:8787 에 연결하지 못했습니다")).toBe("에 연결하지 못했습니다");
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
  "마감 10:30 비율 3:1 가격 71,500원",
  "2026/12/09 및/또는 매수/매도 3/4",
  "오전 10:30:15 기준",
])("주소가 없는 문장은 그대로 보인다: %s", (message) => {
  expect(hasInternalAddress(message)).toBe(false);
  expect(readableFailure(message)).toBe(message);
});

test.each([
  ["저장소를 열지 못했습니다: C:\\Users\\홍길동\\AppData\\Roaming\\vally\\data.db", "저장소를 열지 못했습니다"],
  ["저장소를 열지 못했습니다: C:/Users/홍길동/AppData/Roaming/vally/data.db", "저장소를 열지 못했습니다"],
  ["저장소를 열지 못했습니다 (/home/홍길동/.local/share/vally/data.db)", "저장소를 열지 못했습니다"],
  ["저장소를 열지 못했습니다: file:///home/홍길동/vally/data.db", "저장소를 열지 못했습니다"],
  ["저장소를 열지 못했습니다: C:\\Users\\홍길동", "저장소를 열지 못했습니다"],
  ["저장소를 열지 못했습니다: \\\\서버\\공유\\보고서_최종", "저장소를 열지 못했습니다"],
  ["/var/lib/vally/data.db를 읽지 못했습니다", "를 읽지 못했습니다"],
])("한글이 든 경로도 통째로 지우고 뒤 조사는 남긴다: %s", (message, shown) => {
  expect(readableFailure(message)).toBe(shown);
});

test.each([
  ["조회 실패(http://[::1]:9100/api/rankings)했습니다", "조회 실패했습니다"],
  ["tikk.trading/api/rankings 응답이 없습니다", "응답이 없습니다"],
  ["10.0.0.4/api/rankings 응답이 없습니다", "응답이 없습니다"],
])("주소에 이어 붙은 경로도 남기지 않는다: %s", (message, shown) => {
  expect(readableFailure(message)).toBe(shown);
  expect(hasInternalAddress(readableFailure(message))).toBe(false);
});

test.each([
  "조건 PER:150 이하 종목이 없습니다",
  "스크립트 strategy.main.py 를 찾지 못했습니다",
  "스크립트 my.app.py 를 찾지 못했습니다",
])("주소가 아닌 조각은 지우지 않는다: %s", (message) => {
  expect(hasInternalAddress(message)).toBe(false);
  expect(readableFailure(message)).toBe(message);
});

test.each([
  "::ffff:10.0.0.4",
  "unix:/run/user/1000/vally/screener-query.sock",
  "C:/Users/dev/vally/data.db",
  "server-pc:80",
  "my_host:8787",
  "redis:6379",
  "api.example.co.uk",
])("놓치던 주소를 잔해 없이 지운다: %s", (address) => {
  expect(readableFailure(`연결하지 못했습니다: ${address}`)).toBe("연결하지 못했습니다");
});
