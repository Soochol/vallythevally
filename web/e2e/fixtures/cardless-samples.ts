import { CommunityFixture, makeSamplePost } from "./community";
import { RequestsFixture } from "./requests";
import type { Scenario } from "./scenario";

const HOUR = 60 * 60 * 1000;

export function serveBoard(scenario: Scenario): void {
  const posts = Array.from({ length: 14 }, (_, index) =>
    makeSamplePost({
      id: `post-${index + 1}`,
      title: `수급 점검 기록 ${index + 1}`,
      body: "외국인 순매수가 사흘째 이어졌습니다.",
      category: "analysis",
      symbols: ["005930"],
      createdAtMs: scenario.now - (index + 1) * HOUR,
    }),
  );
  const comment = {
    id: "comment-1",
    postId: "post-1",
    body: "거래대금도 같이 봐야 합니다.",
    authorAccount: "acct-2",
    authorName: "수급연구소",
    authorIsOperator: false,
    isMine: false,
    hidden: false,
    hiddenReason: null,
    createdAtMs: scenario.now - HOUR / 2,
  };
  new CommunityFixture(scenario, { posts, comments: { "post-1": [comment] } });
}

export function serveRequests(scenario: Scenario): void {
  const owner = { ownerAccount: "acct-user-1", authorName: "개미투자자" };
  new RequestsFixture(scenario, {
    requests: [
      {
        ...owner,
        id: "request-1",
        kind: "bug",
        status: "answered",
        messages: [
          { id: "message-1", authorRole: "user", authorName: owner.authorName, body: "테마를 접으면 스크롤이 맨 위로 올라갑니다", createdAtMs: scenario.now - 5 * HOUR },
          { id: "message-2", authorRole: "ops", authorName: "리트레이딩 운영", body: "같은 증상을 확인했습니다.", createdAtMs: scenario.now - 2 * HOUR },
        ],
      },
      ...Array.from({ length: 9 }, (_, index) => ({
        ...owner,
        id: `request-${index + 2}`,
        kind: "feature" as const,
        status: "waiting" as const,
        messages: [
          { id: `message-${index + 3}`, authorRole: "user" as const, authorName: owner.authorName, body: `잔량 합계를 숨기고 싶습니다 ${index + 1}`, createdAtMs: scenario.now - (26 + index) * HOUR },
        ],
      })),
    ],
  });
}
