import { LIGHT_LABEL, QUADRANTS, SIGNAL_TONE_LABEL, type VerdictReport } from "./verdict";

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
        <h2 className="bt-section-title">판정 신호 6개 · {LIGHT_LABEL[report.light]}</h2>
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
        <h2 className="bt-section-title">판정 지도 (표본 밖 × 파라미터 지형)</h2>
        <span className="bt-muted">
          {report.quadrant
            ? `현재 위치: ${report.quadrant.title}`
            : "아래 감도 지도에서 스윕을 실행하면 지형 축이 확정됩니다."}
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

const NEXT_STEPS: ReadonlyArray<{ id: string; title: string; stage: string; detail: string }> = [
  { id: "candidates", title: "오늘의 후보 보기", stage: "합류 PR", detail: "통과한 전략의 마지막 봉 진입 후보 최대 50건을 확인합니다." },
  { id: "alert", title: "신호 알림 켜기", stage: "Phase 3", detail: "장 마감 뒤 새 진입·청산 신호가 뜰 때 알림으로 받습니다." },
  { id: "screener", title: "조건식·관심종목으로 내보내기", stage: "Phase 3", detail: "진입 규칙을 조건식과 관심종목으로 넘겨 재량 매매에 연결합니다." },
];

export function NextStepsPanel({ report }: { report: VerdictReport }) {
  const passed = report.light === "ok";
  return (
    <section className="bt-section bt-next-steps" aria-label="다음 걸음">
      <div className="bt-verdict-panel-head">
        <h2 className="bt-section-title">다음 걸음</h2>
        <span className="bt-muted">
          {passed
            ? "판정을 통과했습니다. 아래 실전 연결 단계는 합류 PR·Phase 3에서 순차적으로 열립니다."
            : "판정이 통과가 될 때까지 위험·주의 신호를 먼저 정리합니다."}
        </span>
      </div>
      <ul className="bt-next-grid">
        {NEXT_STEPS.map((step) => (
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
        ))}
      </ul>
    </section>
  );
}
