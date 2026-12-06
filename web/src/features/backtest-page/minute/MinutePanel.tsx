import { PERIOD_LABEL, isMinutePeriod } from "../../../lib/symbol";
import { MAX_STOCKS, type MinutePlan } from "./limits";
import type { StockProgress } from "./fetch";

const STATE_LABEL: Record<StockProgress["state"], string> = { waiting: "기다림", loading: "받는 중", done: "다 받음", failed: "실패" };

function ProgressRow({ p, pagesPerStock }: { p: StockProgress; pagesPerStock: number }) {
  const percent = p.state === "done" ? 100 : Math.min(99, Math.round((p.pages / pagesPerStock) * 100));
  return (
    <li className="bt-minute-row" data-state={p.state}>
      <span className="bt-num">{p.code}</span>
      <progress max={100} value={percent} aria-label={`${p.code} 분봉 받기`} />
      <span className="bt-muted bt-num">
        {STATE_LABEL[p.state]} · {p.pages}쪽 · {p.bars.toLocaleString("ko-KR")}봉{p.viDays !== undefined && p.viDays !== null ? ` · VI 기록 ${p.viDays}일` : ""}{p.message ? ` · ${p.message}` : ""}
      </span>
    </li>
  );
}

export function MinutePanel({
  plan,
  codesText,
  onCodes,
  loading,
  progress,
  fresh,
  onLoad,
  onCancel,
}: {
  plan: MinutePlan;
  codesText: string;
  onCodes: (text: string) => void;
  loading: boolean;
  progress: readonly StockProgress[];
  fresh: boolean;
  onLoad: () => void;
  onCancel: () => void;
}) {
  const label = isMinutePeriod(plan.period) ? PERIOD_LABEL[plan.period] : plan.period;
  const blocked = plan.problems.length > 0;
  return (
    <section className="bt-minute" aria-label="분봉 받기">
      <p className="bt-muted">
        분봉 전략은 서버가 아니라 이 브라우저에서 돕니다. 고른 종목의 {label}을 받아 실행합니다. 분봉 조회 범위가 1년이므로 최대 {MAX_STOCKS}종목·1년입니다.
      </p>
      <p className="bt-muted" aria-label="분봉 체결 규칙">
        정규장(09:00~15:20)과 15:30 종가 단일가에서만 체결합니다. 장 전·장 후 봉과 마감 동시호가(15:20~15:30) 봉, VI 단일가 구간 봉에서는 체결하지 않고 그 뒤 첫 봉 시가로 넘깁니다. VI 구간은 수집 저장소에 기록이 있는 날만 압니다.
      </p>
      <label className="bt-minute-codes">
        <span>종목코드(쉼표나 빈칸으로 구분)</span>
        <input type="text" value={codesText} onChange={(e) => onCodes(e.target.value)} placeholder="005930, 000660" spellCheck={false} />
      </label>
      <p className="bt-num" aria-label="분봉 받기 범위">
        {plan.range.from} ~ {plan.range.to} · {plan.codes.length}종목 · 예상 조회 약 {plan.pages.toLocaleString("ko-KR")}번(종목당 {plan.pagesPerStock}번)
      </p>
      {blocked && (
        <ul className="bt-banner bt-banner-danger" role="alert" aria-label="분봉 받기를 막은 이유">
          {plan.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="bt-toolbar">
        <button type="button" className="bt-tool" disabled={blocked || loading} onClick={onLoad}>
          {fresh ? "분봉 다시 받기" : "분봉 받기"}
        </button>
        {loading && (
          <button type="button" className="bt-tool" onClick={onCancel}>
            멈추기
          </button>
        )}
      </div>
      {progress.length > 0 && (
        <ul className="bt-minute-progress" aria-label="종목별 진행률">
          {progress.map((p) => (
            <ProgressRow key={p.code} p={p} pagesPerStock={plan.pagesPerStock} />
          ))}
        </ul>
      )}
    </section>
  );
}
