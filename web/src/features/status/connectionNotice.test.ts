import { expect, test } from "vitest";
import { type ConnectionView, connectionNotice, connectionView } from "./connectionView";

const red = (text: string): ConnectionView => ({ tone: "red", pulse: null, recovered: false, text, brief: "", action: null });

test.each([
  ["콜론에서 나눈다", "키 확인 필요: 시스템 설정에서 확인하세요", "키 확인 필요", "시스템 설정에서 확인하세요"],
  ["첫 문장에서 나눈다", "시세에 연결하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요", "시세에 연결하지 못했습니다", "시스템 설정에서 연결 상태를 확인하세요"],
  ["시각의 콜론은 자르지 않는다", "발급 간격 대기 · 4:12 뒤 저절로 연결", "발급 간격 대기 · 4:12 뒤 저절로 연결", ""],
])("연결 문장을 제목과 설명으로 나눈다: %s", (_name, text, title, detail) => {
  expect(connectionNotice(red(text))).toEqual({ title, detail });
});

test("끊김은 제목을 되풀이하지 않는 설명을 따로 준다", () => {
  const status = { realtime: "live", since: 0, backfilling: false } as const;
  const offline = connectionNotice(connectionView({ socket: "open", status }, 0, null, { offline: true, serverDownSeconds: 0 }));
  expect(offline.title).toBe("인터넷 연결 없음");
  expect(offline.detail).toContain("마지막 값이 보입니다");
  const reconnecting = connectionNotice(connectionView({ socket: "open", status: { ...status, realtime: "reconnecting" } }, 0));
  expect(reconnecting).toEqual({ title: "시세에 다시 연결하는 중", detail: "09:00부터 끊겼습니다. 연결되면 빈 구간을 저절로 채웁니다." });
});
