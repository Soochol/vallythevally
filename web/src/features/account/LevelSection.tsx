import { useMyStanding, pointsToNextLevel } from "../account-menu/useMyLevel";
import { levelProgressPercent, levelTier } from "../community/levelModel";
import { SettingsGroup } from "../system-settings/SettingsGroup";
import "../community/levelBadge.css";

export function LevelSection() {
  const standing = useMyStanding();
  if (standing.kind !== "member") return null;
  const { level, summary } = standing;
  const points = pointsToNextLevel(summary);
  return (
    <SettingsGroup title="레벨">
      <div className="acct-level lv-tone" data-testid="settings-level" data-level-tier={levelTier(level)}>
        <p className="acct-level-now"><b className="num">레벨 {level}</b><span>{points === null ? "최고 레벨입니다" : `다음 레벨까지 ${points}점`}</span></p>
        <div className="acct-level-bar" aria-hidden="true"><span style={{ width: `${levelProgressPercent(summary)}%` }} /></div>
        <p className="num">오늘 출석 {summary.todayAttendancePoints}/{summary.todayAttendanceMax}, 글과 댓글 {summary.todayWritingPoints}/{summary.todayWritingMax}</p>
        <details>
          <summary>점수 기준</summary>
          <ul>
            <li>하루 한 번 접속 1점</li>
            <li>글 2점, 댓글 1점 (하루 3점까지)</li>
            <li>채팅은 점수가 없습니다</li>
            <li>지운 글과 가려진 글의 점수는 뺍니다</li>
          </ul>
        </details>
      </div>
    </SettingsGroup>
  );
}
