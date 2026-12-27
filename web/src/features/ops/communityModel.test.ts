import { describe, expect, test } from "vitest";
import { formatFullDateTime, type OpsBroadcastItem, type SanctionItem } from "../../api/community";
import { broadcastPeriod, broadcastState, reachText, sanctionEndedLabel, sanctionUntil } from "./communityModel";

const NOW = 1_800_000_000_000;

const message = (patch: Partial<OpsBroadcastItem>): OpsBroadcastItem => ({
  id: "b",
  kind: "broadcast",
  severity: "normal",
  title: "점검",
  body: "내용",
  createdAtMs: NOW - 1,
  visibleUntilMs: NOW + 1,
  retractedAtMs: null,
  ...patch,
});

const sanction = (patch: Partial<SanctionItem>): SanctionItem => ({
  id: "s",
  accountId: "acct",
  duration: "7d",
  reason: "도배",
  expiresAtMs: NOW,
  issuedBy: "op",
  createdAtMs: NOW - 1,
  liftedAtMs: null,
  active: false,
  ...patch,
});

describe("보낸 메시지의 상태", () => {
  test.each([
    ["live", message({}), `${formatFullDateTime(NOW + 1)}까지`],
    ["expired", message({ visibleUntilMs: NOW }), `${formatFullDateTime(NOW)} 만료`],
    ["retracted", message({ retractedAtMs: NOW - 5 }), `${formatFullDateTime(NOW - 5)} 거둠`],
  ] as const)("%s", (state, item, period) => {
    expect(broadcastState(item, NOW)).toBe(state);
    expect(broadcastPeriod(item, NOW)).toBe(period);
  });
});

test.each([
  ["broadcast", "normal", "종 알림 목록에만 보입니다"],
  ["notice", "normal", "종 알림 목록과 게시판 공지 글에 보입니다"],
  ["broadcast", "important", "접속한 사용자의 화면 위에 띠로 한 번 뜹니다"],
  ["both", "important", "접속한 사용자의 화면 위에 띠로 한 번 뜨고 게시판 공지 글로도 올라갑니다"],
] as const)("%s %s 메시지가 닿는 곳", (kind, severity, text) => {
  expect(reachText(kind, severity)).toBe(text);
});

test("끝난 제재는 푼 것과 기한이 지난 것을 가르고 영구는 기한이 없다", () => {
  expect(sanctionEndedLabel(sanction({}))).toBe("만료");
  expect(sanctionEndedLabel(sanction({ liftedAtMs: NOW }))).toBe("해제됨");
  expect(sanctionUntil(sanction({ expiresAtMs: null }))).toBe("기한 없음");
  expect(sanctionUntil(sanction({}))).toBe(`${formatFullDateTime(NOW)}까지`);
});
