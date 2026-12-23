import { CandidatesPanel, type CandidatesState } from "../VerdictPanel";

interface Props {
  minute: boolean;
  current: boolean;
  candidates: CandidatesState;
  onLoad: () => void;
  onClose: () => void;
}

function titleOf(candidates: CandidatesState): string {
  if (candidates.status !== "ready") return "지금 살 조건이 맞은 종목";
  const count = candidates.data.candidates.length;
  return count === 0 ? "마지막 봉에서 고른 종목이 없습니다" : `마지막 봉에서 ${count.toLocaleString("ko-KR")}종목을 골랐습니다`;
}

export function CandidatesColumn({ minute, current, candidates, onLoad, onClose }: Props) {
  return (
    <section className="bt-section" aria-label="다음 걸음">
      <h2 className="page-part-title">{titleOf(candidates)}</h2>
      <p className="bt-muted">{minute ? "일봉 이상 전략에서 볼 수 있습니다." : "마지막 봉에서 살 조건이 맞은 종목 최대 50건입니다. 주문은 내지 않습니다."}</p>
      <button type="button" className="btn bt-start" disabled={minute || !current || candidates.status === "loading"} onClick={onLoad}>
        {candidates.status === "loading" ? "후보를 불러오는 중" : candidates.status === "ready" ? "최근 진입 후보 다시 보기" : "최근 진입 후보 보기"}
      </button>
      {candidates.status !== "idle" && <CandidatesPanel state={candidates} onClose={onClose} />}
    </section>
  );
}
