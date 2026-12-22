import type { BacktestCandidates } from "../../api/generated/BacktestCandidates";
import { LIGHT_LABEL, QUADRANTS, SIGNAL_TONE_LABEL, type NeighborCell, type VerdictReport } from "./verdict";
import { TableHead } from "../ui/ColHead";

export type CandidatesState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: BacktestCandidates }
  | { status: "error"; message: string };

function neighborText(value: number | null): string {
  if (value === null) return "·";
  return `${(value * 100).toFixed(1)}%`;
}

export function NeighborGrid({ cells }: { cells: ReadonlyArray<NeighborCell> }) {
  return (
    <div className="bt-neighbor-grid" role="group" aria-label="둘레 검증 구간" data-rows={cells.length > 3 ? "3" : "1"}>
      {cells.map((cell) => (
        <span
          key={`${cell.dx},${cell.dy}`}
          className="bt-neighbor-cell bt-num"
          data-center={cell.isCenter ? "" : undefined}
          data-empty={cell.value === null ? "" : undefined}
          title={cell.isCenter ? "현재 값" : `(${cell.dx >= 0 ? `+${cell.dx}` : cell.dx}, ${cell.dy >= 0 ? `+${cell.dy}` : cell.dy})`}
        >
          {neighborText(cell.value)}
        </span>
      ))}
    </div>
  );
}

export function VerdictStrip({ report, stale, onOpenVerify }: { report: VerdictReport; stale: boolean; onOpenVerify: () => void }) {
  return (
    <section className="bt-verdict" aria-label="판정 띠" data-light={report.light} data-stale={stale ? "" : undefined}>
      <div className="bt-verdict-lamp" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="bt-verdict-main">
        <div className="bt-verdict-head">
          <strong>{LIGHT_LABEL[report.light]}</strong>
          <span className="bt-verdict-summary">{report.headline}</span>
        </div>
        <div className="bt-verdict-sigs">
          {report.signals.map((sig) => (
            <button key={sig.key} type="button" className="bt-verdict-sig" data-signal={sig.key} data-tone={sig.tone} title={sig.detail} onClick={onOpenVerify}>
              <span className="bt-dot" data-tone={sig.tone} aria-hidden="true" />
              <span>{sig.title}</span>
              <b>{sig.value}</b>
              {sig.approximate && <em className="bt-approx">근사</em>}
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="bt-tool" onClick={onOpenVerify}>
        검증 열기
      </button>
    </section>
  );
}

export function VerdictSignalsPanel({ report }: { report: VerdictReport }) {
  return (
    <section className="bt-section bt-verdict-panel" aria-label="판정 신호">
      <div className="bt-verdict-panel-head">
        <h2 className="bt-section-title page-section-title">판정 신호 6개 · {LIGHT_LABEL[report.light]}</h2>
        <span className="bt-muted">{report.summary}</span>
      </div>
      <ul className="bt-signal-grid">
        {report.signals.map((sig) => (
          <li key={sig.key} className="bt-signal-card" data-signal={sig.key} data-tone={sig.tone}>
            <div className="bt-signal-top">
              <span className="bt-dot" data-tone={sig.tone} aria-hidden="true" />
              <b>{sig.title}</b>
              {sig.approximate && <span className="bt-approx">근사</span>}
              <span className="bt-signal-tone">{SIGNAL_TONE_LABEL[sig.tone]}</span>
            </div>
            <div className="bt-signal-val bt-num">{sig.value}</div>
            <div className="bt-signal-meter" aria-hidden="true">
              <span style={{ width: `${Math.round((sig.ratio ?? 0) * 100)}%` }} data-tone={sig.tone} />
            </div>
            <p className="bt-muted">{sig.detail}</p>
            {sig.key === "terrain" && report.neighbors && <NeighborGrid cells={report.neighbors} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function VerdictQuadrantMap({ report }: { report: VerdictReport }) {
  return (
    <section className="bt-section bt-quadrant-section" aria-label="2×2 판정 지도">
      <div className="bt-verdict-panel-head">
        <h2 className="bt-section-title page-section-title">판정 지도 (표본 밖 × 파라미터 지형)</h2>
        <span className="bt-muted">
          {report.quadrant
            ? `현재 위치: ${report.quadrant.title}`
            : "파라미터가 있거나 아래 감도 지도에서 스윕을 실행하면 지형 축이 확정됩니다."}
        </span>
      </div>
      <div className="bt-quadrant-grid">
        {QUADRANTS.map((q) => {
          const active = report.quadrant?.kind === q.kind;
          const axisLabel = `${q.oosGood ? "표본 밖 유지" : "표본 밖 붕괴"} × ${q.terrainGood ? "고원" : "절벽"}`;
          return (
            <div key={q.kind} className="bt-quadrant-card" data-quadrant={q.kind} data-active={active ? "" : undefined}>
              <div className="bt-quadrant-axis">{axisLabel}</div>
              <strong>{q.title}</strong>
              <p className="bt-muted">{q.description}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const NEXT_STEPS: ReadonlyArray<{ id: "candidates" | "alert" | "screener"; title: string; stage: string; detail: string }> = [
  { id: "candidates", title: "오늘의 후보 보기", stage: "읽기 전용", detail: "마지막 봉에서 진입 신호가 참인 종목 최대 50건을 순위 순으로 확인합니다." },
  { id: "alert", title: "신호 알림 켜기", stage: "Phase 3", detail: "장 마감 뒤 새 진입·청산 신호가 뜰 때 알림으로 받습니다." },
  { id: "screener", title: "조건식·관심종목으로 내보내기", stage: "Phase 3", detail: "진입 규칙을 조건식과 관심종목으로 넘겨 재량 매매에 연결합니다." },
];

export function NextStepsPanel({
  report,
  minute,
  current,
  candidates,
  onLoadCandidates,
  onCloseCandidates,
}: {
  report: VerdictReport;
  minute: boolean;
  current: boolean;
  candidates: CandidatesState;
  onLoadCandidates: () => void;
  onCloseCandidates: () => void;
}) {
  const passed = report.light === "ok";
  const canLoadCandidates = !minute && current && candidates.status !== "loading";
  return (
    <section className="bt-section bt-next-steps" aria-label="다음 걸음">
      <div className="bt-verdict-panel-head">
        <h2 className="bt-section-title page-section-title">다음 걸음</h2>
        <span className="bt-muted">
          {passed
            ? "판정을 통과했습니다. 최근 진입 후보를 확인하거나 후속 단계를 준비합니다."
            : "판정이 통과가 될 때까지 위험·주의 신호를 먼저 정리합니다. 최근 진입 후보는 읽기 전용으로 미리 볼 수 있습니다."}
        </span>
      </div>
      <ul className="bt-next-grid">
        {NEXT_STEPS.map((step) => {
          if (step.id === "candidates") {
            return (
              <li key={step.id} className="bt-next-card" data-step={step.id} data-ready={!minute ? "" : undefined}>
                <div className="bt-next-top">
                  <b>{step.title}</b>
                  <span className="bt-stage-badge">{step.stage}</span>
                </div>
                <p className="bt-muted">{step.detail}</p>
                <button type="button" className="bt-tool" disabled={!canLoadCandidates} onClick={onLoadCandidates}>
                  {minute
                    ? "일봉 이상 전략에서 지원"
                    : candidates.status === "loading"
                      ? "후보 조회 중..."
                      : candidates.status === "ready"
                        ? "최근 진입 후보 다시 조회"
                        : "오늘의 후보 보기"}
                </button>
              </li>
            );
          }
          return (
            <li key={step.id} className="bt-next-card" data-step={step.id} data-ready={passed ? "" : undefined}>
              <div className="bt-next-top">
                <b>{step.title}</b>
                <span className="bt-stage-badge">{step.stage}</span>
              </div>
              <p className="bt-muted">{step.detail}</p>
              <button type="button" className="bt-tool" disabled>
                {passed ? `${step.stage} 연결 예정` : "판정 통과 후 열림"}
              </button>
            </li>
          );
        })}
      </ul>
      {candidates.status !== "idle" && <CandidatesPanel state={candidates} onClose={onCloseCandidates} />}
    </section>
  );
}

function CandidatesPanel({ state, onClose }: { state: Exclude<CandidatesState, { status: "idle" }>; onClose: () => void }) {
  return (
    <section className="bt-candidates" aria-label="최근 진입 후보">
      <div className="bt-candidates-head">
        <div className="bt-candidates-title">
          <h3 className="bt-section-title page-section-title">최근 진입 후보</h3>
          <span className="bt-muted">
            {state.status === "ready"
              ? `${state.data.day ?? "기준일 없음"} 기준 · ${state.data.candidates.length.toLocaleString("ko-KR")}종목 · 읽기 전용`
              : "읽기 전용 · 주문을 내지 않습니다"}
          </span>
        </div>
        <button type="button" className="bt-tool" onClick={onClose}>
          닫기
        </button>
      </div>
      {state.status === "loading" && (
        <p className="bt-muted" role="status">
          마지막 봉 진입 후보를 계산하고 있습니다.
        </p>
      )}
      {state.status === "error" && (
        <p className="bt-banner bt-banner-danger" role="alert">
          {state.message}
        </p>
      )}
      {state.status === "ready" &&
        (state.data.candidates.length === 0 ? (
          <p className="bt-muted" role="status">
            {state.data.day ? `${state.data.day} 마지막 봉에서 진입 신호가 뜬 종목이 없습니다.` : "계산할 수 있는 마지막 봉이 없습니다."}
          </p>
        ) : (
          <div className="bt-candidates-scroll">
            <table className="bt-candidates-table" aria-label="최근 진입 후보 목록">
              <TableHead data-surface="page">
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">종목코드</th>
                  <th scope="col">종목명</th>
                  <th scope="col">순위 값</th>
                </tr>
              </TableHead>
              <tbody>
                {state.data.candidates.map((item, index) => (
                  <tr key={item.code} data-code={item.code}>
                    <td className="bt-num">{index + 1}</td>
                    <td className="bt-num">{item.code}</td>
                    <td>{item.name || "—"}</td>
                    <td className="bt-num">{item.rank !== null ? item.rank.toLocaleString("ko-KR", { maximumFractionDigits: 4 }) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
