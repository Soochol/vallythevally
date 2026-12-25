import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchMyLevel } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { ChatAvatar } from "../community/ChatAvatar";
import { levelProgressPercent, levelTier, MAX_LEVEL } from "../community/levelModel";

export interface AccountMenuLevelHeadProps {
  readonly title: string;
  readonly fallback: ReactNode;
}

export default function AccountMenuLevelHead({
  title,
  fallback,
}: AccountMenuLevelHeadProps) {
  const publicMode = usePublicMode();
  const account = useAccountStore((s) => s.status);
  const isOperator = useIsOperator();
  const accountId = account?.state === "signed_in" ? account.accountId : null;
  const signedInPublicly = publicMode && accountId !== null;
  const enabled = signedInPublicly && !isOperator;

  const levelQuery = useQuery({
    queryKey: ["community", "my-level", accountId],
    queryFn: ({ signal }) => fetchMyLevel(signal),
    enabled,
    staleTime: 30_000,
  });

  if (signedInPublicly && isOperator) {
    return (
      <div className="acct-me-lv" data-testid="account-menu-operator">
        <ChatAvatar accountId={accountId} isOperator size="menu" edge="overlay" />
        <div className="acct-me-lv-text">
          <b title={title}>{title}</b>
          <p>운영자</p>
        </div>
      </div>
    );
  }

  const data = levelQuery.data;
  if (!enabled || !data || data.isOperator || data.level === null) {
    return <>{fallback}</>;
  }

  const tier = levelTier(data.level);
  const isMax = data.level >= MAX_LEVEL || data.pointsToNextLevel === null;
  const progress = levelProgressPercent(data);

  return (
    <div className="acct-me-level" data-testid="account-menu-level">
      <div className="acct-me-lv lv-tone" data-level-tier={tier}>
        <ChatAvatar
          accountId={accountId}
          level={data.level}
          showLevelPill
          size="menu"
          edge="overlay"
        />
        <div className="acct-me-lv-text">
          <b title={title}>{title}</b>
          <p>{isMax ? "최고 레벨입니다" : `다음 레벨까지 ${data.pointsToNextLevel}점`}</p>
          <div className="acct-me-bar" aria-hidden="true">
            <span className="acct-me-bar-fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>
      <p className="acct-me-today">
        <span>오늘 받은 점수</span>
        <span className="num">
          출석 <b>{data.todayAttendancePoints}/{data.todayAttendanceMax}</b> · 글과 댓글{" "}
          <b>{data.todayWritingPoints}/{data.todayWritingMax}</b>
        </span>
      </p>
      <details className="acct-me-rule">
        <summary>점수 기준</summary>
        <ul>
          <li>하루 한 번 접속 1점</li>
          <li>글 2점, 댓글 1점 (하루 3점까지)</li>
          <li>채팅은 점수가 없습니다</li>
          <li>지운 글과 가려진 글의 점수는 뺍니다</li>
        </ul>
      </details>
    </div>
  );
}
